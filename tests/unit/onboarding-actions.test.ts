import { beforeEach, expect, it, vi } from 'vitest';
import { startStudio } from '@/actions/onboarding';
import { parseStarterNiche, starterIdeaKey, starterNicheLabel, starterNiches } from '@/lib/onboarding';
import { dictionaries } from '@/lib/i18n/messages';

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), revalidatePath: vi.fn(), redirect: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient }));
vi.mock('@/lib/i18n/server', () => ({ getServerTranslator: async () => ({ locale: 'ru', t: (key: keyof typeof dictionaries.ru) => dictionaries.ru[key] }) }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));

type Rows = Array<Record<string, string>>;
function setup(options: { user?: boolean; projects?: Rows; organizations?: Rows[]; orgInsertError?: unknown; projectInsertError?: unknown; lookupError?: unknown } = {}) {
  const organizationLookups = [...(options.organizations ?? [[]])];
  const orgInsert = vi.fn().mockResolvedValue({ error: options.orgInsertError ?? null });
  const projectInsert = vi.fn().mockResolvedValue({ error: options.projectInsertError ?? null });
  const chain = (result: () => { data: Rows; error: unknown }) => {
    const query: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const name of ['select', 'eq', 'in', 'order']) query[name] = vi.fn(() => query);
    query.limit = vi.fn(async () => result());
    return query;
  };
  const from = vi.fn((table: string) => {
    if (table === 'project_members') return chain(() => ({ data: options.projects ?? [], error: options.lookupError ?? null }));
    if (table === 'organization_members') return chain(() => ({ data: organizationLookups.shift() ?? [], error: null }));
    if (table === 'organizations') return { insert: orgInsert };
    if (table === 'projects') return { insert: projectInsert };
    throw new Error(`unexpected table ${table}`);
  });
  const getUser = vi.fn().mockResolvedValue({ data: { user: options.user === false ? null : { id: 'user-id' } }, error: null });
  mocks.createClient.mockResolvedValue({ auth: { getUser }, from });
  return { orgInsert, projectInsert };
}
const form = (niche?: string) => { const data = new FormData(); if (niche) data.set('niche', niche); return data; };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation((path: string) => { throw new Error(`Redirect ${path}`); });
});

it('creates the organization and the project "Моя студия" for a new user, then opens /create with the answer', async () => {
  const client = setup({ organizations: [[], [{ organization_id: 'org-1' }]] });
  await expect(startStudio({}, form('salon'))).rejects.toThrow('Redirect /create?start=salon');
  expect(client.orgInsert).toHaveBeenCalledWith(expect.objectContaining({ name: 'Моя студия', created_by: 'user-id' }));
  expect(client.orgInsert.mock.calls[0][0].slug).toMatch(/^studio-[0-9a-f-]{36}$/);
  expect(client.projectInsert).toHaveBeenCalledWith({ name: 'Моя студия', description: '', type: 'ai', status: 'active', organization_id: 'org-1', created_by: 'user-id' });
});

it('reuses an organization the user already manages', async () => {
  const client = setup({ organizations: [[{ organization_id: 'org-old' }]] });
  await expect(startStudio({}, form('barber'))).rejects.toThrow('Redirect /create?start=barber');
  expect(client.orgInsert).not.toHaveBeenCalled();
  expect(client.projectInsert).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'org-old' }));
});

it('creates nothing when the user can already generate in a project', async () => {
  const client = setup({ projects: [{ project_id: 'p-1' }] });
  await expect(startStudio({}, form('self'))).rejects.toThrow('Redirect /create?start=self');
  expect(client.orgInsert).not.toHaveBeenCalled();
  expect(client.projectInsert).not.toHaveBeenCalled();
});

it('treats a skipped or unknown answer as the general idea', async () => {
  setup({ projects: [{ project_id: 'p-1' }] });
  await expect(startStudio({}, form('skip'))).rejects.toThrow('Redirect /create?start=other');
  setup({ projects: [{ project_id: 'p-1' }] });
  await expect(startStudio({}, form())).rejects.toThrow('Redirect /create?start=other');
});

it('returns an error and does not redirect when a step fails', async () => {
  setup({ user: false });
  expect(await startStudio({}, form('salon'))).toEqual({ error: 'msg.auth.sessionExpired' });
  setup({ orgInsertError: new Error('denied') });
  expect(await startStudio({}, form('salon'))).toEqual({ error: 'msg.onboarding.failed' });
  setup({ organizations: [[{ organization_id: 'org-1' }]], projectInsertError: new Error('denied') });
  expect(await startStudio({}, form('salon'))).toEqual({ error: 'msg.onboarding.failed' });
  setup({ lookupError: new Error('down') });
  expect(await startStudio({}, form('salon'))).toEqual({ error: 'msg.onboarding.failed' });
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('has a label and an idea in every language for every answer', () => {
  expect(parseStarterNiche('nails')).toBe('nails');
  expect(parseStarterNiche('../x')).toBeNull();
  for (const locale of ['ru', 'en', 'kk'] as const) for (const niche of starterNiches) {
    expect(dictionaries[locale][starterNicheLabel(niche)]).toBeTruthy();
    expect(dictionaries[locale][starterIdeaKey(niche)].length).toBeGreaterThanOrEqual(10);
  }
});
