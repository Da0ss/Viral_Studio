import { describe, expect, it, vi } from 'vitest';
import { accountTitle, buildAccountDirectory, filterOrganizations, filterPeople, normalizeSearch, parseDeal, type AgencyDeal } from '@/lib/agency';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));
import { loadAccountDirectory } from '@/lib/agency-accounts';

const salon = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const studio = '0b8f5a4e-2c1d-4e8a-9f3b-6a7c8d9e0f11';
const owner = '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const helper = '4a3b2c1d-6e5f-4b7a-9c8d-1e0f3a2b5c4d';
const loner = '5b4c3d2e-7f6a-4c8b-8d9e-2f1a4b3c6d5e';
const orgs = [{ id: salon, name: 'Beauty Lab Almaty' }, { id: studio, name: 'Моя студия' }];
const members = [
  { organization_id: salon, user_id: helper, role: 'member' },
  { organization_id: salon, user_id: owner, role: 'owner' },
];
const profiles = [
  { id: owner, name: 'Пользователь', email: 'owner@salon.example' },
  { id: helper, name: 'Адина', email: 'helper@salon.example' },
  { id: loner, name: 'Пользователь', email: 'adina.client@mail.example' },
];
const projects = [{ organization_id: salon, name: 'ИП Адина' }, { organization_id: salon, name: ' ' }];
const deal = parseDeal({ id: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a', status: 'done', client_name: 'ИП «Ёлка»', organization_id: studio }) as AgencyDeal;

describe('account directory', () => {
  it('adds members owner first, hides the default profile name and keeps users without a studio apart', () => {
    const directory = buildAccountDirectory(orgs, members, profiles, [deal], projects);
    expect(directory.organizations[0].projectNames).toEqual(['ИП Адина']);
    expect(accountTitle(directory.organizations[0])).toBe('ИП Адина');
    expect(accountTitle(directory.organizations[1])).toBe('Моя студия');
    expect(directory.organizations[0].people).toEqual([
      { name: null, email: 'owner@salon.example' },
      { name: 'Адина', email: 'helper@salon.example' },
    ]);
    expect(directory.organizations[1]).toEqual({ id: studio, name: 'Моя студия', projectNames: [], people: [], clientNames: ['ИП «Ёлка»'] });
    expect(directory.withoutStudio).toEqual([{ name: null, email: 'adina.client@mail.example' }]);
  });

  it('finds a studio by its name, a project name, a member email or name, or a client name from a linked deal', () => {
    const { organizations, withoutStudio } = buildAccountDirectory(orgs, members, profiles, [deal], projects);
    const names = (q: string) => filterOrganizations(organizations, q).map(o => o.name);
    expect(names('beauty lab')).toEqual(['Beauty Lab Almaty']);
    expect(names('owner@salon')).toEqual(['Beauty Lab Almaty']);
    expect(names('адина')).toEqual(['Beauty Lab Almaty']);
    expect(names('ИП Адина')).toEqual(['Beauty Lab Almaty']);
    expect(names('ип елка')).toEqual(['Моя студия']);
    expect(names('')).toHaveLength(2);
    expect(names('ИП Адина ООО')).toEqual([]);
    expect(names('ип')).toEqual(['Beauty Lab Almaty', 'Моя студия']);
    expect(filterPeople(withoutStudio, 'adina')).toEqual([{ name: null, email: 'adina.client@mail.example' }]);
    expect(filterPeople(withoutStudio, '')).toEqual([]);
  });

  it('normalizes case, ё, quotes and spaces', () => {
    expect(normalizeSearch('  ИП  «Ёлка» ')).toBe('ип елка');
  });

  it('keeps the studio names alone when profiles cannot be read', async () => {
    const query = (result: unknown) => { const q = { order: () => q, limit: async () => result }; return q; };
    const failing = { from: () => ({ select: () => query({ data: null, error: { code: '42501' } }) }) };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await loadAccountDirectory(failing as never, orgs, [])).toEqual({ organizations: orgs, withoutStudio: [] });
    const rows: Record<string, unknown[]> = { profiles, organization_members: members, projects };
    const working = { from: (table: string) => ({ select: () => query({ data: rows[table], error: null }) }) };
    const directory = await loadAccountDirectory(working as never, orgs, []);
    expect(directory.organizations[0].people).toHaveLength(2);
    expect(directory.withoutStudio).toHaveLength(1);
    expect(directory.organizations[0].projectNames).toEqual(['ИП Адина']);
  });
});
