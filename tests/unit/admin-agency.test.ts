import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  averageCheck, debtOf, isDealStatus, isDeliverableStatus, parseAgencyNotice, parseDealDetail, parseDealForm,
  parseDeliverableForm, parseOverview, parsePaymentForm, winRate,
} from '@/lib/agency';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  access: vi.fn(),
  revalidatePath: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/billing-admin-auth', () => ({ getBillingAdminAccess: mocks.access }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'ru', t: (key: string) => key }) }));

import AgencyClientsPage from '@/app/admin/clients/page';
import AgencyDealPage from '@/app/admin/clients/[id]/page';
import { addAgencyPayment, deleteAgencyItem, saveAgencyDeal, setAgencyDeliverableStatus } from '@/actions/agency';

const dealId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const videoId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';

const dealRow = {
  id: dealId, client_name: 'Салон Лаванда', contact: '@lavanda', package_name: 'Старт', budget_kzt: '150000', videos_agreed: 5,
  status: 'active', starts_on: '2026-12-01', deadline: '2026-12-20', organization_id: orgId, organization_name: 'Lavanda',
  notes: null, paid_kzt: 75000, videos_total: 2, videos_delivered: 1, videos_revisions: 2, spend_micro_usd: '40000', overdue: false,
};

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const dealForm = (extra: Record<string, string> = {}) => form({
  clientName: ' Салон Лаванда ', contact: '', packageName: 'Старт', budgetKzt: '150 000', videosAgreed: '5', status: 'active',
  startsOn: '2026-12-01', deadline: '2026-12-20', organizationId: '', notes: '', ...extra,
});
const redirectedTo = async (run: Promise<unknown>) => {
  try { await run; } catch (error) { return String((error as Error).message).replace('REDIRECT ', ''); }
  return null;
};

describe('agency parsing', () => {
  it('reads a deal and drops rows without a valid id or status', () => {
    const overview = parseOverview({
      deals: [dealRow, { ...dealRow, id: 'nope' }, { ...dealRow, status: 'won' }],
      summary: { active: 1, budget_won: '250000', avg_revisions: null, repeat_clients: 1 },
      organizations: [{ id: orgId, name: 'Lavanda' }, { id: 'x', name: 'bad' }],
    });
    expect(overview.deals).toHaveLength(1);
    expect(overview.deals[0].budgetKzt).toBe(150_000);
    expect(overview.deals[0].spendMicroUsd).toBe(40_000);
    expect(overview.deals[0].contact).toBe('@lavanda');
    expect(overview.summary.budgetWon).toBe(250_000);
    expect(overview.summary.avgRevisions).toBeNull();
    expect(overview.summary.debtKzt).toBe(0);
    expect(overview.organizations).toEqual([{ id: orgId, name: 'Lavanda' }]);
    expect(parseOverview(null).deals).toEqual([]);
  });

  it('reads a deal card with payments and videos', () => {
    const detail = parseDealDetail({
      ...dealRow,
      payments: [{ id: videoId, amount_kzt: '75000', paid_on: '2026-12-02', note: '', created_by: 'admin@example.test' }, { id: 'bad' }],
      deliverables: [{ id: videoId, title: 'Ролик 1', status: 'revisions', revisions: 2, deadline: null, delivered_at: null }, { id: videoId, status: 'lost' }],
    });
    expect(detail?.payments).toEqual([{ id: videoId, amountKzt: 75_000, paidOn: '2026-12-02', note: null, createdBy: 'admin@example.test' }]);
    expect(detail?.deliverables).toHaveLength(1);
    expect(detail?.deliverables[0].status).toBe('revisions');
    expect(parseDealDetail(null)).toBeNull();
  });

  it('computes win rate, average check and debt', () => {
    expect(winRate({ active: 1, done: 1, cancelled: 2 })).toBe(50);
    expect(winRate({ active: 0, done: 0, cancelled: 0 })).toBeNull();
    expect(averageCheck({ active: 1, done: 1, budgetWon: 250_000 })).toBe(125_000);
    expect(averageCheck({ active: 0, done: 0, budgetWon: 0 })).toBeNull();
    expect(debtOf({ budgetKzt: 150_000, paidKzt: 75_000 })).toBe(75_000);
    expect(debtOf({ budgetKzt: 100, paidKzt: 500 })).toBe(0);
  });

  it('checks statuses and notices', () => {
    expect(isDealStatus('active')).toBe(true);
    expect(isDealStatus('won')).toBe(false);
    expect(isDeliverableStatus('delivered')).toBe(true);
    expect(isDeliverableStatus('done')).toBe(false);
    expect(parseAgencyNotice('saved')).toBe('saved');
    expect(parseAgencyNotice(['saved'])).toBeNull();
    expect(parseAgencyNotice('<script>')).toBeNull();
  });
});

describe('agency forms', () => {
  it('reads a valid deal form', () => {
    expect(parseDealForm(dealForm())).toEqual({
      target: null, client_name: 'Салон Лаванда', contact: null, package_name: 'Старт', budget_kzt: 150_000, videos_agreed: 5,
      status: 'active', starts_on: '2026-12-01', deadline: '2026-12-20', organization: null, notes: null,
    });
    expect(parseDealForm(dealForm({ dealId, organizationId: orgId }))?.target).toBe(dealId);
  });

  it('refuses a deal form with a bad field', () => {
    expect(parseDealForm(dealForm({ clientName: '  ' }))).toBeNull();
    expect(parseDealForm(dealForm({ budgetKzt: '-5' }))).toBeNull();
    expect(parseDealForm(dealForm({ budgetKzt: '' }))).toBeNull();
    expect(parseDealForm(dealForm({ budgetKzt: '1.5' }))).toBeNull();
    expect(parseDealForm(dealForm({ videosAgreed: '1001' }))).toBeNull();
    expect(parseDealForm(dealForm({ status: 'won' }))).toBeNull();
    expect(parseDealForm(dealForm({ deadline: '2026-11-01' }))).toBeNull();
    expect(parseDealForm(dealForm({ startsOn: '2026-13-45' }))).toBeNull();
    expect(parseDealForm(dealForm({ organizationId: 'nope' }))).toBeNull();
    expect(parseDealForm(dealForm({ dealId: 'nope' }))).toBeNull();
  });

  it('reads payment and video forms', () => {
    expect(parsePaymentForm(form({ dealId, amountKzt: '75 000 ₸', paidOn: '', note: ' предоплата ' })))
      .toEqual({ target_deal: dealId, amount_kzt: 75_000, paid_on: null, note: 'предоплата' });
    expect(parsePaymentForm(form({ dealId, amountKzt: '0' }))).toBeNull();
    expect(parsePaymentForm(form({ dealId: 'x', amountKzt: '100' }))).toBeNull();
    expect(parseDeliverableForm(form({ dealId, title: 'Ролик 1', deadline: '2026-12-15' })))
      .toEqual({ target_deal: dealId, title: 'Ролик 1', deadline: '2026-12-15' });
    expect(parseDeliverableForm(form({ dealId, title: '' }))).toBeNull();
  });

  it('carries the one-time form key so a repeated send saves one row', () => {
    const requestKey = '9b2f6c1e-4d3a-4b7e-8f10-2a3b4c5d6e7f';
    expect(parseDealForm(dealForm({ requestKey }))?.idempotency_key).toBe(requestKey);
    // An edit names its deal, so the key is not needed there.
    expect(parseDealForm(dealForm({ requestKey, dealId }))).not.toHaveProperty('idempotency_key');
    expect(parseDealForm(dealForm({ requestKey: 'nope' }))).toBeNull();
    expect(parsePaymentForm(form({ dealId, amountKzt: '100', requestKey }))?.idempotency_key).toBe(requestKey);
    expect(parsePaymentForm(form({ dealId, amountKzt: '100', requestKey: '1' }))).toBeNull();
    expect(parseDeliverableForm(form({ dealId, title: 'Ролик', requestKey }))?.idempotency_key).toBe(requestKey);
    expect(parseDeliverableForm(form({ dealId, title: 'Ролик', requestKey: 'x' }))).toBeNull();
  });
});

describe('/admin/clients pages', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin-1' }, operator: 'admin@example.test' });
  });
  const list = (query: Record<string, string> = {}) => AgencyClientsPage({ searchParams: Promise.resolve(query) }) as Promise<{ props: Record<string, unknown> }>;
  const card = (id: string) => AgencyDealPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<{ props: Record<string, unknown> }>;

  it('shows 404 to a non-admin and sends an admin without aal2 to /admin/mfa, without loading data', async () => {
    mocks.access.mockResolvedValue({ status: 'denied' });
    await expect(list()).rejects.toThrow('NOT_FOUND');
    await expect(card(dealId)).rejects.toThrow('NOT_FOUND');
    mocks.access.mockResolvedValue({ status: 'needs_mfa', user: { id: 'admin-1' } });
    await expect(list()).rejects.toThrow('REDIRECT /admin/mfa');
    await expect(card(dealId)).rejects.toThrow('REDIRECT /admin/mfa');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('loads the deal list with the filter and notice', async () => {
    mocks.rpc.mockResolvedValue({ data: { deals: [dealRow], summary: { active: 1 }, organizations: [] }, error: null });
    const element = await list({ status: 'active', msg: 'saved' });
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_overview');
    expect(element.props.state).toBe('ok');
    expect(element.props.deals).toHaveLength(1);
    expect(element.props.filter).toBe('active');
    expect(element.props.notice).toBe('saved');
    expect((await list({ status: 'won' })).props.filter).toBeNull();
  });

  it('says the migration is missing, or reports a failure', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
    expect((await list()).props.state).toBe('notReady');
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST500' } });
    expect((await list()).props.state).toBe('failed');
    mocks.rpc.mockRejectedValue(new Error('timeout'));
    expect((await list()).props.state).toBe('failed');
  });

  it('opens a deal card and shows 404 for a bad or unknown id', async () => {
    mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'admin_agency_deal' ? { ...dealRow, payments: [], deliverables: [] } : { organizations: [{ id: orgId, name: 'Lavanda' }] }, error: null }));
    const element = await card(dealId);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_deal', { target: dealId });
    expect((element.props.deal as { clientName: string }).clientName).toBe('Салон Лаванда');
    expect(element.props.organizations).toEqual([{ id: orgId, name: 'Lavanda' }]);
    await expect(card('nope')).rejects.toThrow('NOT_FOUND');
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    await expect(card(dealId)).rejects.toThrow('NOT_FOUND');
  });
});

describe('agency actions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.access.mockResolvedValue({ status: 'ok', user: { id: 'admin-1' }, operator: 'admin@example.test' });
  });

  it('sends a session without aal2 to /admin/mfa before any write', async () => {
    mocks.access.mockResolvedValue({ status: 'needs_mfa', user: { id: 'admin-1' } });
    expect(await redirectedTo(saveAgencyDeal(dealForm()))).toBe('/admin/mfa');
    expect(await redirectedTo(deleteAgencyItem(form({ kind: 'deal', itemId: dealId, dealId, confirm: 'yes' })))).toBe('/admin/mfa');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('creates a deal with the operator and opens its card', async () => {
    mocks.rpc.mockResolvedValue({ data: dealId, error: null });
    expect(await redirectedTo(saveAgencyDeal(dealForm()))).toBe(`/admin/clients/${dealId}?msg=saved`);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_save_deal', expect.objectContaining({ client_name: 'Салон Лаванда', budget_kzt: 150_000, operator: 'admin@example.test' }));
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/metrics');
  });

  it('refuses an invalid deal form without a write and maps database refusals', async () => {
    expect(await redirectedTo(saveAgencyDeal(dealForm({ budgetKzt: 'abc' })))).toBe('/admin/clients?msg=invalid');
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '23514' } });
    expect(await redirectedTo(saveAgencyDeal(dealForm({ dealId })))).toBe(`/admin/clients/${dealId}?msg=invalid`);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST500' } });
    expect(await redirectedTo(saveAgencyDeal(dealForm()))).toBe('/admin/clients?msg=failed');
  });

  it('records a payment and changes a video status', async () => {
    mocks.rpc.mockResolvedValue({ data: videoId, error: null });
    expect(await redirectedTo(addAgencyPayment(form({ dealId, amountKzt: '75000' })))).toBe(`/admin/clients/${dealId}?msg=saved`);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_add_payment', { target_deal: dealId, amount_kzt: 75_000, paid_on: null, note: null, operator: 'admin@example.test' });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await redirectedTo(setAgencyDeliverableStatus(form({ dealId, deliverableId: videoId, status: 'revisions' })))).toBe(`/admin/clients/${dealId}?msg=saved`);
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_set_deliverable_status', { target: videoId, new_status: 'revisions' });
    expect(await redirectedTo(setAgencyDeliverableStatus(form({ dealId, deliverableId: videoId, status: 'lost' })))).toBe(`/admin/clients/${dealId}?msg=invalid`);
  });

  it('deletes a whole deal only with the confirmation box', async () => {
    expect(await redirectedTo(deleteAgencyItem(form({ kind: 'deal', itemId: dealId, dealId })))).toBe(`/admin/clients/${dealId}?msg=invalid`);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await redirectedTo(deleteAgencyItem(form({ kind: 'deal', itemId: dealId, dealId, confirm: 'yes' })))).toBe('/admin/clients?msg=deleted');
    expect(mocks.rpc).toHaveBeenCalledWith('admin_agency_delete', { kind: 'deal', target: dealId });
    expect(await redirectedTo(deleteAgencyItem(form({ kind: 'payment', itemId: videoId, dealId })))).toBe(`/admin/clients/${dealId}?msg=deleted`);
    expect(await redirectedTo(deleteAgencyItem(form({ kind: 'user', itemId: videoId, dealId })))).toBe('/admin/clients?msg=invalid');
  });
});
