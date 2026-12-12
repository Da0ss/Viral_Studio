import { isUuid } from '@/lib/uuid';
import { isDealStatus, parseDeliverable, type AgencyDeliverable, type DealSource, type DealStatus } from '@/lib/agency';

/** The package a client can request on the site. The database accepts the same list. */
export const requestablePackages = ['Старт'] as const;
export type RequestablePackage = typeof requestablePackages[number];

/** What a client sees of a deal: no internal notes, costs or operator emails. */
export type ClientDeal = {
  id: string; packageName: string; status: DealStatus; source: DealSource; budgetKzt: number; videosAgreed: number;
  startsOn: string | null; deadline: string | null; organizationName: string | null; createdAt: string; confirmedAt: string | null;
  withdrawnAt: string | null; paidKzt: number; videosTotal: number; videosDelivered: number; videosRevisions: number;
};
export type ClientPayment = { id: string; amountKzt: number; paidOn: string };
export type ClientDealDetail = ClientDeal & { payments: ClientPayment[]; deliverables: AgencyDeliverable[] };

type Row = Record<string, unknown>;
const obj = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const optStr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

export function parseClientDeal(value: unknown): ClientDeal | null {
  const r = obj(value);
  if (!isUuid(str(r.id)) || !isDealStatus(r.status)) return null;
  return {
    id: str(r.id), packageName: str(r.package_name), status: r.status, source: r.source === 'site' ? 'site' : 'admin',
    budgetKzt: num(r.budget_kzt), videosAgreed: num(r.videos_agreed), startsOn: optStr(r.starts_on), deadline: optStr(r.deadline),
    organizationName: optStr(r.organization_name), createdAt: str(r.created_at), confirmedAt: optStr(r.confirmed_at),
    withdrawnAt: optStr(r.withdrawn_at),
    paidKzt: num(r.paid_kzt), videosTotal: num(r.videos_total), videosDelivered: num(r.videos_delivered), videosRevisions: num(r.videos_revisions),
  };
}

export const parseClientDeals = (value: unknown): ClientDeal[] =>
  arr(value).map(parseClientDeal).filter((deal): deal is ClientDeal => deal !== null);

export function parseClientDealDetail(value: unknown): ClientDealDetail | null {
  const deal = parseClientDeal(value);
  if (!deal) return null;
  const r = obj(value);
  return {
    ...deal,
    payments: arr(r.payments).map(obj).filter(p => isUuid(str(p.id))).map(p => ({ id: str(p.id), amountKzt: num(p.amount_kzt), paidOn: str(p.paid_on) })),
    deliverables: arr(r.deliverables).map(parseDeliverable).filter((v): v is AgencyDeliverable => v !== null),
  };
}

/**
 * What the site shows a signed-in user. hasCabinet: one of their studios has a deal the team confirmed
 * in the admin panel, so the cabinet page exists for them. request: their open request from the site, if any.
 */
export type ClientStatus = { hasCabinet: boolean; request: { id: string; packageName: string; createdAt: string } | null };
export const noClientStatus: ClientStatus = { hasCabinet: false, request: null };

export function parseClientStatus(value: unknown): ClientStatus {
  const r = obj(value);
  const request = obj(r.request);
  return {
    hasCabinet: r.has_cabinet === true,
    request: isUuid(str(request.id)) ? { id: str(request.id), packageName: str(request.package_name), createdAt: str(request.created_at) } : null,
  };
}

/** A client may ask for revisions on a video once it has a link or is delivered, while the deal is in work or done. */
export function canRequestRevision(deal: Pick<ClientDeal, 'status'>, video: Pick<AgencyDeliverable, 'status' | 'videoUrl'>): boolean {
  return (deal.status === 'active' || deal.status === 'done') && (video.status !== 'in_progress' || video.videoUrl !== null);
}

/** Reads the request form on the site: the package, a contact (3 to 200 characters) and an optional comment. */
export function parseRequestForm(form: FormData): { package_name: RequestablePackage; contact: string; comment: string | null } | null {
  const packageName = String(form.get('packageName') ?? '').trim();
  const contact = String(form.get('contact') ?? '').trim();
  const comment = String(form.get('comment') ?? '').trim();
  if (!(requestablePackages as readonly string[]).includes(packageName) || contact.length < 3 || contact.length > 200 || comment.length > 1000) return null;
  return { package_name: packageName as RequestablePackage, contact, comment: comment || null };
}

/** Reads a revision request: the video and a comment of 1 to 2000 characters. */
export function parseRevisionForm(form: FormData): { target: string; comment: string } | null {
  const target = String(form.get('deliverableId') ?? '').trim();
  const comment = String(form.get('comment') ?? '').trim();
  if (!isUuid(target) || comment.length < 1 || comment.length > 2000) return null;
  return { target, comment };
}

export type CabinetNotice = 'requested' | 'withdrawn' | 'revision' | 'invalid' | 'failed' | 'missing' | 'noStudio' | 'notReady' | 'tooMany';
const cabinetNotices: readonly CabinetNotice[] = ['requested', 'withdrawn', 'revision', 'invalid', 'failed', 'missing', 'noStudio', 'notReady', 'tooMany'];
export const parseCabinetNotice = (value: unknown): CabinetNotice | null =>
  typeof value === 'string' && (cabinetNotices as readonly string[]).includes(value) ? value as CabinetNotice : null;

/** Maps a database refusal to the notice the client sees. */
export function cabinetNoticeFor(error: { code?: string } | null): CabinetNotice {
  if (error?.code === '42501') return 'noStudio';
  if (error?.code === '22023' || error?.code === '23514') return 'invalid';
  if (error?.code === '54000') return 'tooMany';
  return 'failed';
}
