'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { cabinetNoticeFor, parseOrderResult, parseRequestForm, parseRevisionForm, type CabinetNotice } from '@/lib/agency-client';
import { isUuid } from '@/lib/uuid';

// The client actions run with the signed-in user's own session. The database functions check that the
// user belongs to the deal's organization, so a client can never reach another client's deal.

// The request form and its withdrawal live in the cabinet, under the list of contracts.
const requestFormPath = (notice: CabinetNotice) => `/cabinet?msg=${notice}#start-request` as Route;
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

type Client = Awaited<ReturnType<typeof createClient>>;

const isNoStudio = (error: { code?: string; message?: string } | null) =>
  error?.code === '42501' && String(error.message ?? '').includes('No studio');

/**
 * Makes a studio owned by the signed-in user. A database trigger adds the creator as its owner.
 * The studio takes the user's name from the profile, so the team sees who the order is from.
 */
async function createOwnStudio(supabase: Client, userId: string): Promise<boolean> {
  try {
    const { data: profile } = await supabase.from('profiles').select('display_name').eq('id', userId).maybeSingle();
    const profileName = typeof profile?.display_name === 'string' ? profile.display_name.trim() : '';
    const name = profileName.length >= 2 ? profileName.slice(0, 120) : (await getServerTranslator()).t('onboarding.studioName');
    const { error } = await supabase.from('organizations').insert({ name, slug: `studio-${crypto.randomUUID()}`, created_by: userId });
    if (error) { console.error('[cabinet] studio create failed', { code: error.code }); return false; }
    return true;
  } catch {
    return false;
  }
}

/**
 * «Заказать видео» in the cabinet. When the client's contract in work has videos left, the order joins it as a new
 * video and the client lands on that contract. Otherwise it becomes a deal in negotiation that the team confirms
 * in the admin panel.
 */
export async function requestAgencyPackage(form: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Fcabinet%23start-request' as Route);
  const args = parseRequestForm(form);
  if (!args) redirect(requestFormPath('invalid'));
  let saved: ReturnType<typeof parseOrderResult> = null;
  let notice: CabinetNotice = 'failed';
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    let { data, error } = await supabase.rpc('agency_request_package', args);
    // A client who signed up from the cabinet has no studio yet, and an order needs one. Make the client's own
    // studio, as onboarding does, and send the order once more. The form's one-time key keeps it to one request.
    if (isNoStudio(error) && await createOwnStudio(supabase, user.id)) {
      ({ data, error } = await supabase.rpc('agency_request_package', args));
    }
    if (error) {
      console.error('[cabinet] request failed', { code: error.code });
      notice = cabinetNoticeFor(error);
    } else {
      saved = parseOrderResult(data);
    }
  } catch {
    notice = 'failed';
  }
  refresh(saved?.id);
  if (saved?.kind === 'video') redirect(dealPath(saved.id, 'ordered'));
  redirect(requestFormPath(saved ? 'requested' : notice));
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
