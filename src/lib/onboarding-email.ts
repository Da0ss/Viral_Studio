import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { escapeHtml } from '@/lib/billing-email';
import { createDeadlineFetch } from '@/lib/deadline-fetch';
import type { createAdminClient } from '@/lib/supabase/admin';

// One reminder to people who registered but never made a video. Sent only by an operator from
// /admin/onboarding-email, and only while ONBOARDING_EMAIL_ENABLED=true. Each address gets it once
// (app_metadata.onboarding_reminder_sent_at); app_metadata.onboarding_email_opt_out stops it for good.

export type OnboardingEmailLocale = 'ru' | 'en' | 'kk';

const copy = {
  ru: {
    subject: 'Ваш первый ролик в PopLab',
    hello: 'Здравствуйте!',
    intro: 'Вы зарегистрировались в PopLab, но ещё не создали ни одного ролика.',
    how: 'Откройте ссылку, выберите, для чего нужен ролик, и мы подставим готовую идею. На бесплатном тарифе 3 ролика каждый месяц, ролик обычно готов примерно за минуту.',
    cta: 'Создать ролик',
    why: 'Вы получили это письмо, потому что зарегистрировались на poplab.website. Мы отправляем его один раз.',
    unsubscribe: 'Отписаться от подсказок',
  },
  en: {
    subject: 'Your first video in PopLab',
    hello: 'Hello!',
    intro: 'You signed up for PopLab but have not made a video yet.',
    how: 'Open the link, choose what the video is for, and we will fill in a ready idea. The free plan includes 3 videos every month, and a video is usually ready in about a minute.',
    cta: 'Create a video',
    why: 'You received this email because you signed up at poplab.website. We send it only once.',
    unsubscribe: 'Unsubscribe from tips',
  },
  kk: {
    subject: 'PopLab-тағы алғашқы роликіңіз',
    hello: 'Сәлеметсіз бе!',
    intro: 'Сіз PopLab-қа тіркелдіңіз, бірақ әлі бірде-бір ролик жасаған жоқсыз.',
    how: 'Сілтемені ашып, ролик не үшін керек екенін таңдаңыз, біз дайын идея ұсынамыз. Тегін тарифте ай сайын 3 ролик бар, ролик әдетте шамамен бір минутта дайын болады.',
    cta: 'Ролик жасау',
    why: 'Бұл хатты poplab.website сайтына тіркелгеніңіз үшін алдыңыз. Біз оны бір рет қана жібереміз.',
    unsubscribe: 'Кеңестерден бас тарту',
  },
} as const;

export function onboardingEmailLocale(value: unknown): OnboardingEmailLocale {
  return value === 'en' || value === 'kk' ? value : 'ru';
}

/** Subject, HTML and plain text. The links are built here from the app origin; nothing user-written goes into the email. */
export function renderOnboardingEmail(locale: OnboardingEmailLocale, appUrl: string, unsubscribeUrl: string) {
  const text = copy[locale];
  const createUrl = `${appUrl.replace(/\/+$/, '')}/create`;
  const html = `<!doctype html><html lang="${locale}"><body style="font-family:Arial,sans-serif;line-height:1.5;color:#111">`
    + `<p>${escapeHtml(text.hello)}</p><p>${escapeHtml(text.intro)}</p><p>${escapeHtml(text.how)}</p>`
    + `<p><a href="${escapeHtml(createUrl)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none">${escapeHtml(text.cta)}</a></p>`
    + `<p style="color:#666;font-size:13px">${escapeHtml(text.why)} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">${escapeHtml(text.unsubscribe)}</a></p>`
    + `</body></html>`;
  const plain = [text.hello, '', text.intro, text.how, '', `${text.cta}: ${createUrl}`, '', text.why, `${text.unsubscribe}: ${unsubscribeUrl}`].join('\n');
  return { subject: text.subject, html, text: plain };
}

function signingKey(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;
  return createHmac('sha256', secret).update('onboarding-email-unsubscribe').digest();
}

/** Token for the unsubscribe link: an HMAC of the user id. It never expires, so an old email still works. */
export function unsubscribeToken(userId: string): string | null {
  const key = signingKey();
  return key ? createHmac('sha256', key).update(userId).digest('hex') : null;
}

export function verifyUnsubscribeToken(userId: string, token: string | null | undefined): boolean {
  const expected = unsubscribeToken(userId);
  if (!expected || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token, 'hex'));
}

export function unsubscribeUrl(appUrl: string, userId: string): string | null {
  const token = unsubscribeToken(userId);
  if (!token) return null;
  const url = new URL('/unsubscribe', appUrl);
  url.searchParams.set('u', userId);
  url.searchParams.set('t', token);
  return url.toString();
}

export interface OnboardingCandidate {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  created_at: string;
  banned_until?: string | null;
  app_metadata?: Record<string, unknown> | null;
}

/**
 * Who gets the reminder: a confirmed address, registered more than a day ago, never started a video,
 * did not turn off email notifications in the profile, did not unsubscribe, and has not had this email yet.
 */
export function selectOnboardingRecipients(users: OnboardingCandidate[], context: {
  withVideos: ReadonlySet<string>; emailOff: ReadonlySet<string>; now?: number;
}): OnboardingCandidate[] {
  const cutoff = (context.now ?? Date.now()) - 24 * 60 * 60 * 1000;
  return users.filter(user => {
    const meta = user.app_metadata ?? {};
    const created = Date.parse(user.created_at);
    return Boolean(user.email && user.email_confirmed_at) && Number.isFinite(created) && created < cutoff
      && !(user.banned_until && Date.parse(user.banned_until) > (context.now ?? Date.now()))
      && !context.withVideos.has(user.id) && !context.emailOff.has(user.id)
      && meta.onboarding_email_opt_out !== true && !meta.onboarding_reminder_sent_at;
  });
}

export function isOnboardingEmailEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.ONBOARDING_EMAIL_ENABLED === 'true' && Boolean(env.RESEND_API_KEY) && Boolean(env.BILLING_EMAIL_FROM);
}

const resendUrl = 'https://api.resend.com/emails';

/** Sends one reminder through Resend. The idempotency key (per user) makes a repeated press safe for 24 hours. */
export async function sendOnboardingEmail(recipient: { id: string; email: string; locale: OnboardingEmailLocale }, options: { appUrl: string; timeoutMs?: number; transport?: typeof fetch }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.BILLING_EMAIL_FROM;
  const unsubscribe = unsubscribeUrl(options.appUrl, recipient.id);
  if (!key || !from || !unsubscribe) return { ok: false as const, error: 'not_configured' };
  const { subject, html, text } = renderOnboardingEmail(recipient.locale, options.appUrl, unsubscribe);
  try {
    const doFetch = createDeadlineFetch(options.timeoutMs ?? 10_000, options.transport ?? globalThis.fetch);
    const response = await doFetch(resendUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `onboarding-reminder-${recipient.id}` },
      body: JSON.stringify({ from, to: [recipient.email], subject, html, text, headers: { 'List-Unsubscribe': `<${unsubscribe}>` } }),
    });
    await response.text().catch(() => '');
    return response.ok ? { ok: true as const } : { ok: false as const, error: `http_${response.status}` };
  } catch {
    return { ok: false as const, error: 'network' };
  }
}

type AdminClient = ReturnType<typeof createAdminClient>;
export interface OnboardingRecipient { id: string; email: string; locale: OnboardingEmailLocale }

const pageSize = 1000; // PostgREST returns at most this many rows per request.
const idChunk = 100;

/** All rows of one table for these user ids, read page by page so the server row cap never hides a row. */
async function rowsForUsers<T>(admin: AdminClient, table: 'generation_jobs' | 'profiles', columns: string, idColumn: string, ids: string[]): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += idChunk) {
    const chunk = ids.slice(i, i + idChunk);
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await admin.from(table).select(columns).in(idColumn, chunk).order(idColumn).range(from, from + pageSize - 1);
      if (error) throw error;
      rows.push(...((data ?? []) as T[]));
      if (!data || data.length < pageSize) break;
    }
  }
  return rows;
}

/** Reads every auth user (pages of 1000), then who of them started a video and their profile settings; returns the recipients. */
export async function loadOnboardingRecipients(admin: AdminClient, now = Date.now()): Promise<OnboardingRecipient[]> {
  const users: OnboardingCandidate[] = [];
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: pageSize });
    if (error) throw error;
    users.push(...data.users.map(user => ({ id: user.id, email: user.email, email_confirmed_at: user.email_confirmed_at, created_at: user.created_at, banned_until: (user as { banned_until?: string | null }).banned_until ?? null, app_metadata: user.app_metadata })));
    if (data.users.length < pageSize) break;
  }
  // Narrow first without the table checks, then read jobs and profiles only for those people.
  const ids = selectOnboardingRecipients(users, { withVideos: new Set(), emailOff: new Set(), now }).map(user => user.id);
  if (!ids.length) return [];
  const [jobs, profiles] = await Promise.all([
    rowsForUsers<{ requested_by: string }>(admin, 'generation_jobs', 'requested_by', 'requested_by', ids),
    rowsForUsers<{ id: string; language: string | null; notification_email: boolean | null }>(admin, 'profiles', 'id, language, notification_email', 'id', ids),
  ]);
  const withVideos = new Set(jobs.map(row => String(row.requested_by)));
  const emailOff = new Set(profiles.filter(row => row.notification_email === false).map(row => String(row.id)));
  const languages = new Map(profiles.map(row => [String(row.id), row.language]));
  return selectOnboardingRecipients(users, { withVideos, emailOff, now })
    .map(user => ({ id: user.id, email: user.email!, locale: onboardingEmailLocale(languages.get(user.id)) }));
}
