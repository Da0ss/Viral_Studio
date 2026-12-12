'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { cabinetNoticeFor, parseRequestForm, parseRevisionForm, type CabinetNotice } from '@/lib/agency-client';
import { isUuid } from '@/lib/uuid';

// The client actions run with the signed-in user's own session. The database functions check that the
// user belongs to the deal's organization, so a client can never reach another client's deal.

// The cabinet opens only after the team confirms the deal, so the request and its withdrawal stay on /pricing.
const requestFormPath = (notice: CabinetNotice) => `/pricing?request=${notice}#start-request` as Route;
const cabinetPath = (notice: CabinetNotice) => `/cabinet?msg=${notice}` as Route;
const dealPath = (id: string, notice: CabinetNotice) => `/cabinet/${id}?msg=${notice}` as Route;

function refresh(dealId?: string) {
  revalidatePath('/pricing');
  revalidatePath('/cabinet');
  revalidatePath('/admin/clients');
  revalidatePath('/admin/metrics');
  if (dealId) {
    revalidatePath(`/cabinet/${dealId}`);
    revalidatePath(`/admin/clients/${dealId}`);
  }
}

/** A request for the «Старт» package from the site. It becomes a deal in negotiation that the team confirms in the admin panel. */
export async function requestAgencyPackage(form: FormData): Promise<void> {
  if (!await getCurrentUser()) redirect('/login?next=%2Fpricing%23start-request' as Route);
  const args = parseRequestForm(form);
  if (!args) redirect(requestFormPath('invalid'));
  let savedId: string | null = null;
  let notice: CabinetNotice = 'requested';
  try {
    const { data, error } = await (await createClient({ requestTimeoutMs: 8_000 })).rpc('agency_request_package', args);
    if (error) {
      console.error('[cabinet] request failed', { code: error.code });
      notice = cabinetNoticeFor(error);
    } else if (typeof data === 'string' && isUuid(data)) {
      savedId = data;
    } else {
      notice = 'failed';
    }
  } catch {
    notice = 'failed';
  }
  refresh(savedId ?? undefined);
  redirect(requestFormPath(savedId ? 'requested' : notice));
}

/** Withdraws a request that the team has not confirmed yet. */
export async function withdrawAgencyRequest(form: FormData): Promise<void> {
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(requestFormPath('invalid'));
  let notice: CabinetNotice = 'withdrawn';
  try {
    const { data, error } = await (await createClient({ requestTimeoutMs: 8_000 })).rpc('agency_withdraw_request', { target: dealId });
    if (error) { console.error('[cabinet] withdraw failed', { code: error.code }); notice = cabinetNoticeFor(error); }
    else if (data !== true) notice = 'missing';
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(requestFormPath(notice));
}

/** A revision request on a video: the comment is saved and the video moves to «На правках». */
export async function requestVideoRevision(form: FormData): Promise<void> {
  const dealId = String(form.get('dealId') ?? '');
  if (!isUuid(dealId)) redirect(cabinetPath('invalid'));
  const args = parseRevisionForm(form);
  if (!args) redirect(dealPath(dealId, 'invalid'));
  let notice: CabinetNotice = 'revision';
  try {
    const { data, error } = await (await createClient({ requestTimeoutMs: 8_000 })).rpc('agency_request_revision', args);
    if (error) {
      console.error('[cabinet] revision failed', { code: error.code });
      // The comment was checked above, so a refusal here means the video has nothing to review yet.
      notice = error.code === '22023' ? 'notReady' : cabinetNoticeFor(error);
    } else if (data !== true) {
      notice = 'missing';
    }
  } catch {
    notice = 'failed';
  }
  refresh(dealId);
  redirect(dealPath(dealId, notice));
}
