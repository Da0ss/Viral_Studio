import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cabinetNoticeFor, canRequestRevision, parseCabinetNotice, parseClientDealDetail, parseClientDeals, parseClientStatus,
  parseRequestForm, parseRevisionForm,
} from '@/lib/agency-client';
import { parseDeliverable, parseVideoNoteForm, parseVideoUrlForm } from '@/lib/agency';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  user: vi.fn(),
  revalidatePath: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc, from: mocks.from }), getCurrentUser: mocks.user }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'ru', t: (key: string) => key }) }));

import { requestAgencyPackage, requestVideoRevision, withdrawAgencyRequest } from '@/actions/agency-client';
import { getClientStatus } from '@/lib/agency-status';
import CabinetPage from '@/app/cabinet/page';
import CabinetDealPage from '@/app/cabinet/[id]/page';

const dealId = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const videoId = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed';
const noteId = '6a1f0c2e-3b4d-4e5f-8a6b-7c8d9e0f1a2b';

const clientRow = {
  id: dealId, package_name: 'Старт', status: 'active', source: 'site', budget_kzt: '49990', videos_agreed: 3,
  starts_on: null, deadline: '2026-12-30', organization_name: 'Lavanda', created_at: '2026-12-12T10:00:00Z',
  confirmed_at: '2026-12-12T12:00:00Z', withdrawn_at: null, paid_kzt: 20000, videos_total: 2, videos_delivered: 1, videos_revisions: 1,
};
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const redirectedTo = async (run: Promise<unknown>) => {
  try { await run; } catch (error) { return String((error as Error).message).replace('REDIRECT ', ''); }
  return null;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: 'u1', email: 'owner@example.test' });
});

describe('client cabinet parsing', () => {
  it('reads client deals and drops broken rows', () => {
    const deals = parseClientDeals([clientRow, { ...clientRow, id: 'nope' }, { ...clientRow, status: 'won' }, null]);
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ budgetKzt: 49_990, source: 'site', confirmedAt: '2026-12-12T12:00:00Z', withdrawnAt: null, paidKzt: 20_000 });
    expect(parseClientDeals(null)).toEqual([]);
  });

  it('reads a deal card with safe video links and comments only', () => {
    const detail = parseClientDealDetail({
      ...clientRow,
      payments: [{ id: noteId, amount_kzt: '20000', paid_on: '2026-12-12' }, { id: 'bad' }],
      deliverables: [
        { id: videoId, title: 'Ролик 1', status: 'delivered', revisions: 0, video_url: 'https://example.test/v1',
          notes: [{ id: noteId, author_kind: 'operator', body: 'Готово', created_at: '2026-12-12T13:00:00Z' }, { id: noteId, author_kind: 'bot', body: 'x' }] },
        { id: noteId, title: 'Ролик 2', status: 'in_progress', revisions: 0, video_url: 'javascript:alert(1)', notes: null },
      ],
    });
    expect(detail?.payments).toEqual([{ id: noteId, amountKzt: 20_000, paidOn: '2026-12-12' }]);
    expect(detail?.deliverables[0].videoUrl).toBe('https://example.test/v1');
    expect(detail?.deliverables[0].notes).toHaveLength(1);
    expect(detail?.deliverables[1].videoUrl).toBeNull();
    expect(detail?.deliverables[1].notes).toEqual([]);
    expect(parseClientDealDetail({ id: 'x' })).toBeNull();
  });

  it('reads the site status', () => {
    expect(parseClientStatus({ has_cabinet: true, request: null })).toEqual({ hasCabinet: true, request: null, orderDeal: null });
    expect(parseClientStatus({ has_cabinet: 'yes', request: { id: dealId, package_name: 'Старт', created_at: '2026-12-12T10:00:00Z' } }))
      .toEqual({ hasCabinet: false, request: { id: dealId, packageName: 'Старт', createdAt: '2026-12-12T10:00:00Z' }, orderDeal: null });
    expect(parseClientStatus({ request: { id: 'bad' } }).request).toBeNull();
    expect(parseClientStatus(null)).toEqual({ hasCabinet: false, request: null, orderDeal: null });
    expect(parseClientStatus({ has_cabinet: true, order_deal: { id: dealId, package_name: 'Старт', videos_left: 4 } }).orderDeal)
      .toEqual({ id: dealId, packageName: 'Старт', videosLeft: 4 });
    expect(parseClientStatus({ order_deal: { id: dealId, videos_left: 0 } }).orderDeal).toBeNull();
    expect(parseClientStatus({ order_deal: { id: 'bad', videos_left: 2 } }).orderDeal).toBeNull();
  });

  it('allows revisions only on a video there is something to review, in a confirmed deal', () => {
    const delivered = { status: 'delivered' as const, videoUrl: null };
    const draft = { status: 'in_progress' as const, videoUrl: null };
    const linked = { status: 'in_progress' as const, videoUrl: 'https://example.test/v' };
    expect(canRequestRevision({ status: 'active' }, delivered)).toBe(true);
    expect(canRequestRevision({ status: 'done' }, linked)).toBe(true);
    expect(canRequestRevision({ status: 'active' }, draft)).toBe(false);
    expect(canRequestRevision({ status: 'negotiation' }, delivered)).toBe(false);
    expect(canRequestRevision({ status: 'cancelled' }, delivered)).toBe(false);
  });

  it('checks forms and notices', () => {
    expect(parseRequestForm(form({ packageName: 'Старт', contact: ' @salon ', comment: ' ' })))
      .toEqual({ package_name: 'Старт', contact: '@salon', comment: null, idempotency_key: null });
    // An order into a contract in work asks only for the comment.
    expect(parseRequestForm(form({ packageName: 'Старт', comment: ' Ролик к Новому году ', requestKey: videoId })))
      .toEqual({ package_name: 'Старт', contact: null, comment: 'Ролик к Новому году', idempotency_key: videoId });
    expect(parseRequestForm(form({ packageName: 'Старт', comment: ' ' }))).toBeNull();
    expect(parseRequestForm(form({ packageName: 'Старт', contact: '@salon', requestKey: 'bad' }))).toBeNull();
    expect(parseRequestForm(form({ packageName: 'Премиум', contact: '@salon' }))).toBeNull();
    expect(parseRequestForm(form({ packageName: 'Старт', contact: 'ab' }))).toBeNull();
    expect(parseRequestForm(form({ packageName: 'Старт', contact: '@salon', comment: 'x'.repeat(1001) }))).toBeNull();
    expect(parseRevisionForm(form({ deliverableId: videoId, comment: ' Тише музыку ' }))).toEqual({ target: videoId, comment: 'Тише музыку' });
    expect(parseRevisionForm(form({ deliverableId: 'bad', comment: 'x' }))).toBeNull();
    expect(parseRevisionForm(form({ deliverableId: videoId, comment: '  ' }))).toBeNull();
    expect(parseVideoUrlForm(form({ deliverableId: videoId, videoUrl: ' https://example.test/v ' }))).toEqual({ target: videoId, url: 'https://example.test/v' });
    expect(parseVideoUrlForm(form({ deliverableId: videoId, videoUrl: '' }))).toEqual({ target: videoId, url: null });
    expect(parseVideoUrlForm(form({ deliverableId: videoId, videoUrl: 'http://example.test/v' }))).toBeNull();
    expect(parseVideoNoteForm(form({ deliverableId: videoId, body: ' Исправим ' }))).toEqual({ target: videoId, body: 'Исправим' });
    expect(parseVideoNoteForm(form({ deliverableId: videoId, body: '' }))).toBeNull();
    expect(parseDeliverable({ id: videoId, title: 'x', status: 'lost' })).toBeNull();
    expect(parseCabinetNotice('requested')).toBe('requested');
    expect(parseCabinetNotice('<b>')).toBeNull();
    expect(cabinetNoticeFor({ code: '42501' })).toBe('noStudio');
    expect(cabinetNoticeFor({ code: '22023' })).toBe('invalid');
    expect(cabinetNoticeFor({ code: '54000' })).toBe('tooMany');
    expect(cabinetNoticeFor(null)).toBe('failed');
  });
});

describe('client actions', () => {
  it('sends a guest to sign in before a request', async () => {
    mocks.user.mockResolvedValue(null);
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon' })))).toBe('/login?next=%2Fcabinet%23start-request');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('saves a request and returns to the request form in the cabinet', async () => {
    mocks.rpc.mockResolvedValue({ data: { id: dealId, kind: 'request' }, error: null });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon', comment: 'К Новому году' }))))
      .toBe('/cabinet?msg=requested#start-request');
    expect(mocks.rpc).toHaveBeenCalledWith('agency_request_package',
      { package_name: 'Старт', contact: '@salon', comment: 'К Новому году', idempotency_key: null });
  });

  it('opens the contract when the order joined it as a video', async () => {
    mocks.rpc.mockResolvedValue({ data: { id: dealId, kind: 'video' }, error: null });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', comment: 'Ролик к Новому году', requestKey: videoId }))))
      .toBe(`/cabinet/${dealId}?msg=ordered`);
    expect(mocks.rpc).toHaveBeenCalledWith('agency_request_package',
      { package_name: 'Старт', contact: null, comment: 'Ролик к Новому году', idempotency_key: videoId });
    mocks.rpc.mockResolvedValue({ data: 'not an order', error: null });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', comment: 'x' })))).toBe('/cabinet?msg=failed#start-request');
  });

  it('makes a studio for a client who has none and sends the order again', async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { display_name: 'Lavanda' }, error: null });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: () => ({ maybeSingle }) }) }
      : { insert });
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'No studio' } })
      .mockResolvedValueOnce({ data: { id: dealId, kind: 'request' }, error: null });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon', requestKey: videoId }))))
      .toBe('/cabinet?msg=requested#start-request');
    expect(mocks.from).toHaveBeenCalledWith('organizations');
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ name: 'Lavanda', created_by: 'u1' }));
    expect(insert.mock.calls[0][0].slug).toMatch(/^studio-[0-9a-f-]{36}$/);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenLastCalledWith('agency_request_package',
      { package_name: 'Старт', contact: '@salon', comment: null, idempotency_key: videoId });
  });

  it('names the new studio from the onboarding text when the profile has no name', async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }
      : { insert });
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'No studio' } })
      .mockResolvedValueOnce({ data: { id: dealId, kind: 'request' }, error: null });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon' })))).toBe('/cabinet?msg=requested#start-request');
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ name: 'onboarding.studioName' }));
  });

  it('keeps the no-studio notice when the studio cannot be made', async () => {
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }
      : { insert: async () => ({ error: { code: '42501' } }) });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'No studio' } });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon' })))).toBe('/cabinet?msg=noStudio#start-request');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('explains a refused request', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501' } });
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: '@salon' })))).toBe('/cabinet?msg=noStudio#start-request');
    expect(mocks.from).not.toHaveBeenCalled();
    expect(await redirectedTo(requestAgencyPackage(form({ packageName: 'Старт', contact: 'a' })))).toBe('/cabinet?msg=invalid#start-request');
  });

  it('withdraws an open request', async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await redirectedTo(withdrawAgencyRequest(form({ dealId })))).toBe('/cabinet?msg=withdrawn#start-request');
    expect(mocks.rpc).toHaveBeenCalledWith('agency_withdraw_request', { target: dealId });
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await redirectedTo(withdrawAgencyRequest(form({ dealId })))).toBe('/cabinet?msg=missing#start-request');
    expect(await redirectedTo(withdrawAgencyRequest(form({ dealId: 'bad' })))).toBe('/cabinet?msg=invalid#start-request');
  });

  it('sends a revision request', async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await redirectedTo(requestVideoRevision(form({ dealId, deliverableId: videoId, comment: 'Тише музыку' })))).toBe(`/cabinet/${dealId}?msg=revision`);
    expect(mocks.rpc).toHaveBeenCalledWith('agency_request_revision', { target: videoId, comment: 'Тише музыку' });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '22023' } });
    expect(await redirectedTo(requestVideoRevision(form({ dealId, deliverableId: videoId, comment: 'x' })))).toBe(`/cabinet/${dealId}?msg=notReady`);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '54000' } });
    expect(await redirectedTo(requestVideoRevision(form({ dealId, deliverableId: videoId, comment: 'x' })))).toBe(`/cabinet/${dealId}?msg=tooMany`);
  });
});

describe('client status and pages', () => {
  it('reads no cabinet when the status call fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
    expect(await getClientStatus()).toEqual({ hasCabinet: false, request: null, orderDeal: null });
    mocks.rpc.mockRejectedValue(new Error('timeout'));
    expect(await getClientStatus()).toEqual({ hasCabinet: false, request: null, orderDeal: null });
    mocks.rpc.mockResolvedValue({ data: { has_cabinet: true, request: null }, error: null });
    expect(await getClientStatus()).toEqual({ hasCabinet: true, request: null, orderDeal: null });
  });

  it('sends a guest to sign in from the cabinet', async () => {
    mocks.user.mockResolvedValue(null);
    expect(await redirectedTo(CabinetPage({ searchParams: Promise.resolve({}) }))).toBe('/login?next=%2Fcabinet');
    expect(await redirectedTo(CabinetDealPage({ params: Promise.resolve({ id: dealId }), searchParams: Promise.resolve({}) })))
      .toBe(`/login?next=${encodeURIComponent(`/cabinet/${dealId}`)}`);
  });

  it('shows another client\'s or an unconfirmed deal as not found', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    await expect(CabinetDealPage({ params: Promise.resolve({ id: dealId }), searchParams: Promise.resolve({}) })).rejects.toThrow('NOT_FOUND');
    await expect(CabinetDealPage({ params: Promise.resolve({ id: 'bad' }), searchParams: Promise.resolve({}) })).rejects.toThrow('NOT_FOUND');
  });

  it('renders the list of confirmed deals', async () => {
    mocks.rpc.mockResolvedValue({ data: [clientRow], error: null });
    const page = await CabinetPage({ searchParams: Promise.resolve({ msg: 'revision' }) });
    expect(mocks.rpc).toHaveBeenCalledWith('agency_my_deals');
    expect(JSON.stringify(page)).toContain(dealId);
  });

  it('gives the cabinet the request status, so the form shows there', async () => {
    const request = { id: dealId, created_at: '2026-12-13T05:00:00Z' };
    mocks.rpc.mockImplementation(async (name: string) => name === 'agency_my_status'
      ? { data: { has_cabinet: false, request }, error: null }
      : { data: [], error: null });
    const page = await CabinetPage({ searchParams: Promise.resolve({ msg: 'requested' }) }) as { props: Record<string, unknown> };
    expect(mocks.rpc).toHaveBeenCalledWith('agency_my_status');
    expect(page.props.status).toEqual(parseClientStatus({ has_cabinet: false, request }));
    expect(page.props.notice).toBe('requested');
  });
});
