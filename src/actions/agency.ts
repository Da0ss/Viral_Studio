'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBillingAdminAccess } from '@/lib/billing-admin-auth';
import { isDeliverableStatus, parseDealForm, parseDeliverableForm, parsePaymentForm, parseVideoNoteForm, parseVideoUrlForm, type AgencyNotice } from '@/lib/agency';
import { isUuid } from '@/lib/uuid';

const listPath = (notice: AgencyNotice) => `/admin/clients?msg=${notice}` as Route;
const dealPath = (id: string, notice: AgencyNotice) => `/admin/clients/${id}?msg=${notice}` as Route;

/** The operator email, only for a billing admin whose session passed TOTP (aal2). */
async function requireOperator(): Promise<string> {
  const access = await getBillingAdminAccess();
  if (access.status !== 'ok') redirect('/admin/mfa');
  return access.operator;
}

/** Postgres check violations and our own 22023 errors mean the input was refused, not that the database failed. */
const isRefused = (error: { code?: string } | null) => error?.code === '23514' || error?.code === '22023' || error?.code === '22007' || error?.code === '22008';

function refresh(dealId?: string) {
  revalidatePath('/admin/clients');
  revalidatePath('/admin/metrics');
  revalidatePath('/cabinet');
  if (dealId) {
    revalidatePath(`/admin/clients/${dealId}`);
    revalidatePath(`/cabinet/${dealId}`);
  }
}

/** Creates or updates a deal, then opens its card. */
export async function saveAgencyDeal(form: FormData): Promise<void> {
  const operator = await requireOperator();
  const args = parseDealForm(form);
  const rawId = String(form.get('dealId') ?? '');
  if (!args) redirect(isUuid(rawId) ? dealPath(rawId, 'invalid') : listPath('invalid'));
  let savedId: string | null = null;
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_save_deal', { ...args, operator });
    if (error) {
      console.error('[agency] save deal failed', { code: error.code });
      notice = isRefused(error) ? 'invalid' : 'failed';
    } else if (typeof data === 'string' && isUuid(data)) {
      savedId = data;
    } else {
      notice = 'missing';
    }
  } catch {
    notice = 'failed';
  }
  refresh(savedId ?? args.target ?? undefined);
  if (savedId) redirect(dealPath(savedId, notice));
  redirect(args.target && notice !== 'missing' ? dealPath(args.target, notice) : listPath(notice));
}

/** Records a payment on a deal. */
export async function addAgencyPayment(form: FormData): Promise<void> {
  const operator = await requireOperator();
  const args = parsePaymentForm(form);
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(listPath('invalid'));
  if (!args) redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_add_payment', { ...args, operator });
    if (error) { console.error('[agency] add payment failed', { code: error.code }); notice = isRefused(error) ? 'invalid' : 'failed'; }
    else if (!data) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(notice === 'missing' ? listPath('missing') : dealPath(dealId, notice));
}

/** Adds a video to a deal. */
export async function addAgencyDeliverable(form: FormData): Promise<void> {
  const operator = await requireOperator();
  const args = parseDeliverableForm(form);
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(listPath('invalid'));
  if (!args) redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_add_deliverable', { ...args, operator });
    if (error) { console.error('[agency] add video failed', { code: error.code }); notice = isRefused(error) ? 'invalid' : 'failed'; }
    else if (!data) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(notice === 'missing' ? listPath('missing') : dealPath(dealId, notice));
}

/** Moves a video to another status. */
export async function setAgencyDeliverableStatus(form: FormData): Promise<void> {
  await requireOperator();
  const dealId = String(form.get('dealId') ?? '');
  const id = String(form.get('deliverableId') ?? '');
  const status = String(form.get('status') ?? '');
  if (!isUuid(dealId)) redirect(listPath('invalid'));
  if (!isUuid(id) || !isDeliverableStatus(status)) redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_set_deliverable_status', { target: id, new_status: status });
    if (error) { console.error('[agency] video status failed', { code: error.code }); notice = isRefused(error) ? 'invalid' : 'failed'; }
    else if (data === false) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(dealPath(dealId, notice));
}

/** Deletes a payment or a video (back to the deal card) or a whole deal (back to the list). */
export async function deleteAgencyItem(form: FormData): Promise<void> {
  await requireOperator();
  const kind = String(form.get('kind') ?? '');
  const id = String(form.get('itemId') ?? '');
  const dealId = String(form.get('dealId') ?? '');
  if (!['deal', 'payment', 'deliverable'].includes(kind) || !isUuid(id) || !isUuid(dealId)) redirect(listPath('invalid'));
  // A whole deal goes only with the confirmation box ticked.
  if (kind === 'deal' && form.get('confirm') !== 'yes') redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'deleted';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_delete', { kind, target: id });
    if (error) { console.error('[agency] delete failed', { kind, code: error.code }); notice = 'failed'; }
    else if (data === false) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  if (kind === 'deal' && notice !== 'failed') redirect(listPath(notice));
  redirect(dealPath(dealId, notice));
}

/** Sets or clears the link to a video. The client sees the link in the cabinet. */
export async function setAgencyVideoUrl(form: FormData): Promise<void> {
  await requireOperator();
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(listPath('invalid'));
  const args = parseVideoUrlForm(form);
  if (!args) redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_set_video_url', args);
    if (error) { console.error('[agency] video link failed', { code: error.code }); notice = isRefused(error) ? 'invalid' : 'failed'; }
    else if (data === false) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(dealPath(dealId, notice));
}

/** The team's reply under a video. The client sees it in the cabinet. */
export async function addAgencyVideoNote(form: FormData): Promise<void> {
  const operator = await requireOperator();
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(listPath('invalid'));
  const args = parseVideoNoteForm(form);
  if (!args) redirect(dealPath(dealId, 'invalid'));
  let notice: AgencyNotice = 'saved';
  try {
    const { data, error } = await createAdminClient({ requestTimeoutMs: 8_000 }).rpc('admin_agency_add_video_note', { ...args, operator });
    if (error) { console.error('[agency] video reply failed', { code: error.code }); notice = isRefused(error) ? 'invalid' : 'failed'; }
    else if (!data) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(dealPath(dealId, notice));
}
