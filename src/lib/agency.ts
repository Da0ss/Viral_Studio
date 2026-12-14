import { isUuid } from '@/lib/uuid';

export const dealStatuses = ['negotiation', 'active', 'done', 'cancelled'] as const;
export type DealStatus = typeof dealStatuses[number];
export const deliverableStatuses = ['in_progress', 'revisions', 'delivered'] as const;
export type DeliverableStatus = typeof deliverableStatuses[number];

/** Packages offered on the site; a deal may also carry any other name. */
export const packagePresets = ['Старт', 'Месяц', 'Сезон'] as const;

export const isDealStatus = (value: unknown): value is DealStatus => typeof value === 'string' && (dealStatuses as readonly string[]).includes(value);
export const isDeliverableStatus = (value: unknown): value is DeliverableStatus => typeof value === 'string' && (deliverableStatuses as readonly string[]).includes(value);

export type AgencyDeal = {
  id: string; clientName: string; contact: string | null; packageName: string; budgetKzt: number; videosAgreed: number; status: DealStatus;
  startsOn: string | null; deadline: string | null; organizationId: string | null; organizationName: string | null; notes: string | null;
  paidKzt: number; videosTotal: number; videosDelivered: number; videosRevisions: number; spendMicroUsd: number; overdue: boolean;
  /** 'site' for a request the client left on the site, 'admin' for a deal the team entered. */
  source: DealSource; withdrawnAt: string | null;
};
export type DealSource = 'admin' | 'site';
/** A comment under a video: a revision request from the client or a reply from the team. */
export type VideoNote = { id: string; authorKind: 'client' | 'operator'; body: string; createdAt: string };
export type AgencyPayment = { id: string; amountKzt: number; paidOn: string; note: string | null; createdBy: string };
export type AgencyDeliverable = {
  id: string; title: string; status: DeliverableStatus; revisions: number; deadline: string | null; deliveredAt: string | null;
  videoUrl: string | null; notes: VideoNote[];
};
export type AgencyDealDetail = AgencyDeal & { payments: AgencyPayment[]; deliverables: AgencyDeliverable[] };
/** A PopLab user as the account picker shows them. `name` is left out when the profile keeps the default placeholder. */
export type AgencyPerson = { name: string | null; email: string };
/**
 * A studio a deal can be linked to. `projectNames` are its projects, which the team names after the client, `people` its
 * members, `clientNames` the client names of deals already linked to it. All three are filled only on the admin deal pages.
 */
export type AgencyOrganization = { id: string; name: string; projectNames?: string[]; people?: AgencyPerson[]; clientNames?: string[] };
/** What the account picker searches: the studios, and users who have no studio yet and so cannot be linked. */
export type AgencyAccountDirectory = { organizations: AgencyOrganization[]; withoutStudio: AgencyPerson[] };
export type AgencySummary = {
  negotiation: number; active: number; done: number; cancelled: number;
  budgetActive: number; budgetWon: number; budgetPipeline: number; debtKzt: number; paidTotal: number; paidMonth: number;
  videosAgreedActive: number; videosDeliveredActive: number; overdue: number; spendWonMicroUsd: number;
  avgRevisions: number | null; repeatClients: number; clientsWon: number;
};
export type AgencyOverview = { deals: AgencyDeal[]; summary: AgencySummary; organizations: AgencyOrganization[] };

type Row = Record<string, unknown>;
const obj = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const optStr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

export function parseDeal(value: unknown): AgencyDeal | null {
  const r = obj(value);
  if (!isUuid(str(r.id)) || !isDealStatus(r.status)) return null;
  return {
    id: str(r.id), clientName: str(r.client_name), contact: optStr(r.contact), packageName: str(r.package_name),
    budgetKzt: num(r.budget_kzt), videosAgreed: num(r.videos_agreed), status: r.status,
    startsOn: optStr(r.starts_on), deadline: optStr(r.deadline), organizationId: optStr(r.organization_id), organizationName: optStr(r.organization_name),
    notes: optStr(r.notes), paidKzt: num(r.paid_kzt), videosTotal: num(r.videos_total), videosDelivered: num(r.videos_delivered),
    videosRevisions: num(r.videos_revisions), spendMicroUsd: num(r.spend_micro_usd), overdue: r.overdue === true,
    source: r.source === 'site' ? 'site' : 'admin', withdrawnAt: optStr(r.withdrawn_at),
  };
}

/** Comments of one video; anything malformed is dropped. */
export function parseVideoNotes(value: unknown): VideoNote[] {
  return arr(value).map(obj).filter(n => isUuid(str(n.id)) && (n.author_kind === 'client' || n.author_kind === 'operator') && str(n.body) !== '')
    .map(n => ({ id: str(n.id), authorKind: n.author_kind as VideoNote['authorKind'], body: str(n.body), createdAt: str(n.created_at) }));
}

/** A video link is shown only when it is https; anything else is treated as no link. */
export const safeVideoUrl = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length > 500) return null;
  try { return new URL(value).protocol === 'https:' ? value : null; } catch { return null; }
};

/** One video as both the admin card and the client cabinet read it. */
export function parseDeliverable(value: unknown): AgencyDeliverable | null {
  const v = obj(value);
  if (!isUuid(str(v.id)) || !isDeliverableStatus(v.status)) return null;
  return {
    id: str(v.id), title: str(v.title), status: v.status, revisions: num(v.revisions),
    deadline: optStr(v.deadline), deliveredAt: optStr(v.delivered_at), videoUrl: safeVideoUrl(v.video_url), notes: parseVideoNotes(v.notes),
  };
}

export function parseDealDetail(value: unknown): AgencyDealDetail | null {
  const deal = parseDeal(value);
  if (!deal) return null;
  const r = obj(value);
  const payments = arr(r.payments).map(obj).filter(p => isUuid(str(p.id))).map(p => ({
    id: str(p.id), amountKzt: num(p.amount_kzt), paidOn: str(p.paid_on), note: optStr(p.note), createdBy: str(p.created_by),
  }));
  const deliverables = arr(r.deliverables).map(parseDeliverable).filter((v): v is AgencyDeliverable => v !== null);
  return { ...deal, payments, deliverables };
}

export function parseOverview(value: unknown): AgencyOverview {
  const r = obj(value);
  const s = obj(r.summary);
  return {
    deals: arr(r.deals).map(parseDeal).filter((d): d is AgencyDeal => d !== null),
    organizations: arr(r.organizations).map(obj).filter(o => isUuid(str(o.id))).map(o => ({ id: str(o.id), name: str(o.name) })),
    summary: {
      negotiation: num(s.negotiation), active: num(s.active), done: num(s.done), cancelled: num(s.cancelled),
      budgetActive: num(s.budget_active), budgetWon: num(s.budget_won), budgetPipeline: num(s.budget_pipeline), debtKzt: num(s.debt_kzt),
      paidTotal: num(s.paid_total), paidMonth: num(s.paid_month), videosAgreedActive: num(s.videos_agreed_active),
      videosDeliveredActive: num(s.videos_delivered_active), overdue: num(s.overdue), spendWonMicroUsd: num(s.spend_won_micro_usd),
      avgRevisions: s.avg_revisions === null || s.avg_revisions === undefined ? null : num(s.avg_revisions),
      repeatClients: num(s.repeat_clients), clientsWon: num(s.clients_won),
    },
  };
}

/** Share of decided deals that were won (active or done against cancelled); null while nothing is decided. */
export function winRate(summary: Pick<AgencySummary, 'active' | 'done' | 'cancelled'>): number | null {
  const decided = summary.active + summary.done + summary.cancelled;
  return decided === 0 ? null : Math.round(((summary.active + summary.done) / decided) * 100);
}

/** Average budget of won deals, rounded to tenge; null without won deals. */
export function averageCheck(summary: Pick<AgencySummary, 'active' | 'done' | 'budgetWon'>): number | null {
  const won = summary.active + summary.done;
  return won === 0 ? null : Math.round(summary.budgetWon / won);
}

export const debtOf = (deal: Pick<AgencyDeal, 'budgetKzt' | 'paidKzt'>) => Math.max(deal.budgetKzt - deal.paidKzt, 0);

const maxMoney = 10_000_000_000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function moneyField(raw: FormDataEntryValue | null, { required, min }: { required: boolean; min: number }): number | null | 'invalid' {
  const text = String(raw ?? '').replace(/[\s ₸]/g, '');
  if (text === '') return required ? 'invalid' : null;
  if (!/^\d+$/.test(text)) return 'invalid';
  const n = Number(text);
  return n >= min && n <= maxMoney ? n : 'invalid';
}

function dateField(raw: FormDataEntryValue | null): string | null | 'invalid' {
  const text = String(raw ?? '').trim();
  if (text === '') return null;
  if (!datePattern.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) return 'invalid';
  return text;
}

const textField = (raw: FormDataEntryValue | null) => String(raw ?? '').trim();

/**
 * The form's one-time key (requestKey): a uuid the page put into the form. Sent twice, the same key makes the
 * database return the row it already saved instead of adding a second one. Returns {} without a key,
 * the key as an RPC argument, or null when the field holds something else.
 */
function requestKeyField(form: FormData): { idempotency_key?: string } | null {
  const key = textField(form.get('requestKey'));
  if (key === '') return {};
  return isUuid(key) ? { idempotency_key: key } : null;
}

export type DealArgs = {
  target: string | null; client_name: string; contact: string | null; package_name: string; budget_kzt: number; videos_agreed: number;
  status: DealStatus; starts_on: string | null; deadline: string | null; organization: string | null; notes: string | null;
  idempotency_key?: string;
};

/** Reads the deal form. Returns the RPC arguments (without the operator) or null when a field is invalid. */
export function parseDealForm(form: FormData): DealArgs | null {
  const target = textField(form.get('dealId'));
  const clientName = textField(form.get('clientName'));
  const contact = textField(form.get('contact'));
  const packageName = textField(form.get('packageName'));
  const notes = textField(form.get('notes'));
  const status = textField(form.get('status'));
  const organization = textField(form.get('organizationId'));
  const budget = moneyField(form.get('budgetKzt'), { required: true, min: 0 });
  const videosText = textField(form.get('videosAgreed'));
  const videos = /^\d{1,4}$/.test(videosText) ? Number(videosText) : NaN;
  const startsOn = dateField(form.get('startsOn'));
  const deadline = dateField(form.get('deadline'));
  const key = requestKeyField(form);
  if (key === null) return null;
  if ((target !== '' && !isUuid(target)) || clientName.length < 1 || clientName.length > 120 || contact.length > 200
    || packageName.length < 1 || packageName.length > 60 || notes.length > 2000 || !isDealStatus(status)
    || (organization !== '' && !isUuid(organization)) || budget === 'invalid' || budget === null
    || !Number.isInteger(videos) || videos > 1000 || startsOn === 'invalid' || deadline === 'invalid'
    || (startsOn && deadline && deadline < startsOn)) return null;
  return {
    target: target || null, client_name: clientName, contact: contact || null, package_name: packageName, budget_kzt: budget,
    videos_agreed: videos, status, starts_on: startsOn, deadline, organization: organization || null, notes: notes || null,
    // An edit already names its deal, so only a new deal carries the key.
    ...(target ? {} : key),
  };
}

/** Reads the payment form: amount in whole tenge, an optional date and note. */
export function parsePaymentForm(form: FormData): { target_deal: string; amount_kzt: number; paid_on: string | null; note: string | null; idempotency_key?: string } | null {
  const deal = textField(form.get('dealId'));
  const amount = moneyField(form.get('amountKzt'), { required: true, min: 1 });
  const paidOn = dateField(form.get('paidOn'));
  const note = textField(form.get('note'));
  const key = requestKeyField(form);
  if (!isUuid(deal) || amount === 'invalid' || amount === null || paidOn === 'invalid' || note.length > 200 || key === null) return null;
  return { target_deal: deal, amount_kzt: amount, paid_on: paidOn, note: note || null, ...key };
}

/** Reads the video form: a title and an optional deadline. */
export function parseDeliverableForm(form: FormData): { target_deal: string; title: string; deadline: string | null; idempotency_key?: string } | null {
  const deal = textField(form.get('dealId'));
  const title = textField(form.get('title'));
  const deadline = dateField(form.get('deadline'));
  const key = requestKeyField(form);
  if (!isUuid(deal) || title.length < 1 || title.length > 120 || deadline === 'invalid' || key === null) return null;
  return { target_deal: deal, title, deadline, ...key };
}

/** Reads the video link form: an https address up to 500 characters, or empty to clear the link. */
export function parseVideoUrlForm(form: FormData): { target: string; url: string | null } | null {
  const target = textField(form.get('deliverableId'));
  const url = textField(form.get('videoUrl'));
  if (!isUuid(target) || (url !== '' && safeVideoUrl(url) === null) || /\s/.test(url)) return null;
  return { target, url: url || null };
}

/** Reads a comment under a video: 1 to 2000 characters. */
export function parseVideoNoteForm(form: FormData): { target: string; body: string } | null {
  const target = textField(form.get('deliverableId'));
  const body = textField(form.get('body'));
  if (!isUuid(target) || body.length < 1 || body.length > 2000) return null;
  return { target, body };
}

export type AgencyNotice = 'saved' | 'deleted' | 'invalid' | 'failed' | 'missing';
const notices: readonly AgencyNotice[] = ['saved', 'deleted', 'invalid', 'failed', 'missing'];
export const parseAgencyNotice = (value: unknown): AgencyNotice | null =>
  typeof value === 'string' && (notices as readonly string[]).includes(value) ? value as AgencyNotice : null;

/** The name a profile gets at sign-up; it tells nothing about the person, so the picker hides it. */
const defaultProfileName = 'Пользователь';
const personOf = (row: Row): AgencyPerson | null => {
  const email = str(row.email).trim();
  if (!email) return null;
  const name = str(row.name).trim();
  return { name: name && name !== defaultProfileName ? name : null, email };
};

/**
 * Joins the studios with their members' profiles and with the client names of the deals linked to them.
 * Members are listed owner first. Users who belong to no studio come back apart, because a deal links to a studio.
 */
export function buildAccountDirectory(organizations: AgencyOrganization[], members: unknown[], profiles: unknown[], deals: AgencyDeal[], projects: unknown[] = []): AgencyAccountDirectory {
  const people = new Map<string, AgencyPerson>();
  for (const row of profiles.map(obj)) { const person = personOf(row); if (isUuid(str(row.id)) && person) people.set(str(row.id), person); }
  const rank = (role: unknown) => (role === 'owner' ? 0 : role === 'admin' ? 1 : 2);
  const byOrg = new Map<string, { person: AgencyPerson; rank: number }[]>();
  const inStudio = new Set<string>();
  for (const row of members.map(obj)) {
    const person = people.get(str(row.user_id));
    if (!person) continue;
    inStudio.add(str(row.user_id));
    const list = byOrg.get(str(row.organization_id)) ?? [];
    list.push({ person, rank: rank(row.role) });
    byOrg.set(str(row.organization_id), list);
  }
  const projectNames = new Map<string, Set<string>>();
  for (const row of projects.map(obj)) {
    const name = str(row.name).trim();
    if (!name) continue;
    const names = projectNames.get(str(row.organization_id)) ?? new Set<string>();
    names.add(name);
    projectNames.set(str(row.organization_id), names);
  }
  const clientNames = new Map<string, Set<string>>();
  for (const deal of deals) {
    if (!deal.organizationId || !deal.clientName.trim()) continue;
    const names = clientNames.get(deal.organizationId) ?? new Set<string>();
    names.add(deal.clientName.trim());
    clientNames.set(deal.organizationId, names);
  }
  return {
    organizations: organizations.map(org => ({
      ...org,
      projectNames: [...(projectNames.get(org.id) ?? [])],
      people: (byOrg.get(org.id) ?? []).sort((a, b) => a.rank - b.rank || a.person.email.localeCompare(b.person.email)).map(m => m.person),
      clientNames: [...(clientNames.get(org.id) ?? [])],
    })),
    withoutStudio: [...people.entries()].filter(([id]) => !inStudio.has(id)).map(([, person]) => person)
      .sort((a, b) => a.email.localeCompare(b.email)),
  };
}

/** Lower case, ё as е, quotes and extra spaces dropped, so «ИП Адина» and "ип адина" match. */
export const normalizeSearch = (value: string) => value.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/[«»"'`]/g, '').replace(/\s+/g, ' ').trim();

const searchTextOf = (org: AgencyOrganization) => normalizeSearch([org.name, ...(org.projectNames ?? []), ...(org.clientNames ?? []), ...(org.people ?? []).flatMap(p => [p.name ?? '', p.email])].join(' '));

/** Studios whose name, project name, member name or email, or linked client name holds every word of the query. */
export function filterOrganizations(organizations: AgencyOrganization[], query: string): AgencyOrganization[] {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  if (!words.length) return organizations;
  return organizations.filter(org => { const text = searchTextOf(org); return words.every(word => text.includes(word)); });
}

/** Users with no studio whose name or email holds every word of the query; none when the query is empty. */
export function filterPeople(people: AgencyPerson[], query: string): AgencyPerson[] {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  return people.filter(p => { const text = normalizeSearch(`${p.name ?? ''} ${p.email}`); return words.every(word => text.includes(word)); });
}

/** What the picker shows first for a studio: its project names, or the studio name when it has no projects. */
export const accountTitle = (org: AgencyOrganization) => (org.projectNames?.length ? org.projectNames.join(', ') : org.name);
