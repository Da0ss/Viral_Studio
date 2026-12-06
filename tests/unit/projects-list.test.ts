import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ client: vi.fn(), currentUser: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client, getCurrentUser: mocks.currentUser }));

import { getProjects, parseProjectFilters } from '@/lib/projects';

type QueryResult = { data: unknown[] | null; count?: number | null; error: { code?: string } | null };

function query(result: QueryResult) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'or', 'eq', 'order', 'range', 'in']) chain[method] = vi.fn(() => chain);
  chain.then = (resolve: (value: QueryResult) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}

function setup(options: { projects: QueryResult; memberships: QueryResult }) {
  const results = {
    projects: query(options.projects),
    memberships: query(options.memberships),
  };
  const client = {
    from: vi.fn((table: string) => {
      if (table === 'projects') return results.projects;
      if (table === 'project_members') return results.memberships;
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
  mocks.client.mockResolvedValue(client);
  return { client };
}

const projectRow = { id: 'project-1', name: 'Campaign', description: null, type: 'video', status: 'draft', organization_id: null, updated_at: '2026-12-01T00:00:00Z', organizations: null };
const filters = parseProjectFilters({});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentUser.mockResolvedValue({ id: 'user-1' });
});

it('reports a load failure when the project_members query fails instead of listing projects without roles', async () => {
  setup({
    projects: { data: [projectRow], count: 1, error: null },
    memberships: { data: null, error: { code: 'PGRST500' } },
  });
  await expect(getProjects(filters)).resolves.toEqual({ projects: [], total: 0, error: 'msg.projects.loadFailed' });
});

it('still lists projects with roles when the project_members query succeeds', async () => {
  setup({
    projects: { data: [projectRow], count: 1, error: null },
    memberships: { data: [{ project_id: 'project-1', role: 'editor' }], error: null },
  });
  const result = await getProjects(filters);
  expect(result.error).toBeNull();
  expect(result.total).toBe(1);
  expect(result.projects[0]).toMatchObject({ id: 'project-1', role: 'editor' });
});
