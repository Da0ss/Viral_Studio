import { beforeEach, expect, it, vi } from 'vitest';
import { getMedia, parseMediaPage } from '@/lib/media';
import { isMediaStoragePath, mediaStoragePath } from '@/lib/media-path';
const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.client }));
beforeEach(() => vi.resetAllMocks());
it('normalizes pagination without accepting malformed offsets', () => {
  expect(['0', '-1', '2junk', undefined].map(parseMediaPage)).toEqual([1, 1, 1, 1]);
  expect(parseMediaPage('999999')).toBe(10000);
});
const projectId = '11111111-2222-3333-4444-555555555555';
const assetId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
it('accepts canonical private media storage paths and exposes the project id', () => {
  const path = `projects/${projectId}/${assetId}/clip_1-final.mp4`;
  expect(isMediaStoragePath(path)).toBe(true);
  expect(mediaStoragePath.exec(path)?.[1]).toBe(projectId);
  expect(isMediaStoragePath(`projects/${projectId}/${assetId}/${'a'.repeat(101)}.png`)).toBe(true);
});
it('rejects malformed or traversal-style storage paths', () => {
  for (const bad of [
    '', `/projects/${projectId}/${assetId}/a.mp4`, `projects/${projectId}/${assetId}/a.mp4/`,
    `projects/${projectId}/${assetId}/../a.mp4`, `projects/${projectId}/not-a-uuid/a.mp4`,
    `projects/short/${assetId}/a.mp4`, `projects/${projectId}/${assetId}/a`, `projects/${projectId}/${assetId}/.mp4`,
    `projects/${projectId}/${assetId}/a.MP4`, `projects/${projectId}/${assetId}/a.mp4\n`,
    `projects/${projectId}/${assetId}/${'a'.repeat(102)}.png`, `projects/${projectId}/${assetId}/a.verylongext`,
  ]) expect(isMediaStoragePath(bad)).toBe(false);
});
function setup(user = true, error: unknown = null) {
  const query = { select: vi.fn(), order: vi.fn(), range: vi.fn().mockResolvedValue({ data: [{ id: 'asset', project_id: 'project', name: 'Real file' }], count: 25, error }) };
  query.select.mockReturnValue(query); query.order.mockReturnValue(query);
  const membershipQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn().mockResolvedValue({ data: [{ project_id: 'project', role: 'owner' }], error: null }) };
  membershipQuery.select.mockReturnValue(membershipQuery); membershipQuery.eq.mockReturnValue(membershipQuery);
  const from = vi.fn((table: string) => table === 'assets' ? query : membershipQuery);
  mocks.client.mockResolvedValue({ auth: { getUser: vi.fn().mockResolvedValue({ data: { user: user ? { id: 'user' } : null }, error: null }) }, from });
  return { query, from, membershipQuery };
}
it('does not query private records for guests', async () => {
  const client = setup(false);
  expect(await getMedia(1)).toHaveProperty('authenticated', false);
  expect(client.from).not.toHaveBeenCalled();
});
it('reads bounded records without exposing Storage paths', async () => {
  const client = setup();
  expect(await getMedia(2)).toMatchObject({ total: 25, items: [{ name: 'Real file' }] });
  expect(client.query.range).toHaveBeenCalledWith(24, 47);
  expect(client.query.select.mock.calls[0][0]).not.toContain('storage_path');
  expect(client.membershipQuery.in).toHaveBeenCalledWith('project_id', ['project']);
});
it('redacts database errors', async () => {
  setup(true, { message: 'SQL private detail' });
  const result = await getMedia(1);
  expect(result.items).toEqual([]);
  expect(result.error).toBeTruthy();
  expect(JSON.stringify(result)).not.toContain('SQL');
});
it('adds short-lived previews for videos without returning their Storage paths', async () => {
  const path = `projects/${projectId}/${assetId}/generation.mp4`;
  const list = { select: vi.fn(), order: vi.fn(), range: vi.fn().mockResolvedValue({ data: [{ id: assetId, project_id: projectId, name: 'Generated video', kind: 'video' }], count: 1, error: null }) };
  list.select.mockReturnValue(list); list.order.mockReturnValue(list);
  const paths = { select: vi.fn(), in: vi.fn().mockResolvedValue({ data: [{ id: assetId, project_id: projectId, storage_path: path }], error: null }) };
  paths.select.mockReturnValue(paths);
  const members = { select: vi.fn(), eq: vi.fn(), in: vi.fn().mockResolvedValue({ data: [{ project_id: projectId, role: 'owner' }], error: null }) };
  members.select.mockReturnValue(members); members.eq.mockReturnValue(members);
  let assetsCalls = 0;
  const from = vi.fn((table: string) => table === 'assets' ? (assetsCalls++ === 0 ? list : paths) : members);
  const createSignedUrls = vi.fn().mockResolvedValue({ data: [{ path, signedUrl: 'https://media.example/preview.mp4', error: null }], error: null });
  mocks.client.mockResolvedValue({ auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user' } }, error: null }) }, from, storage: { from: () => ({ createSignedUrls }) } });
  const result = await getMedia(1);
  expect(result.items[0]).toMatchObject({ id: assetId, previewUrl: 'https://media.example/preview.mp4' });
  expect(JSON.stringify(result)).not.toContain(path);
  expect(createSignedUrls).toHaveBeenCalledWith([path], 600);
});
