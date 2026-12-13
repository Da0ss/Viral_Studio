import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { mediaStoragePath } from '@/lib/media-path';

export const mediaPageSize = 24;
export function parseMediaPage(value?: string) {
  return /^\d+$/.test(value ?? '') ? Math.min(10000, Math.max(1, Number(value))) : 1;
}
export interface MediaItem { id: string; project_id: string; name: string; kind: string; mime_type: string; size_bytes: number; created_at: string; role: string | null; previewUrl?: string | null; }

/** Name the generator gives every video it saves; the page shows a readable name instead. */
export const generatedVideoName = 'Generated video';

// Short-lived preview links for the videos on this page. Paths are read in a separate query and never leave
// the server; Storage RLS checks the caller's membership again when it signs. A failure only drops previews.
async function previewUrls(supabase: Awaited<ReturnType<typeof createClient>>, items: { id: string; project_id: string; kind: string }[]) {
  const videos = items.filter(item => item.kind === 'video');
  if (!videos.length) return new Map<string, string>();
  try {
    const { data, error } = await supabase.from('assets').select('id, project_id, storage_path').in('id', videos.map(item => item.id));
    if (error || !Array.isArray(data)) return new Map<string, string>();
    const paths = data.filter(row => mediaStoragePath.exec(row.storage_path)?.[1] === row.project_id);
    if (!paths.length) return new Map<string, string>();
    const { data: signed, error: signError } = await supabase.storage.from('project-media').createSignedUrls(paths.map(row => row.storage_path), 600);
    if (signError || !Array.isArray(signed)) return new Map<string, string>();
    const byPath = new Map(signed.filter(item => item.signedUrl && !item.error).map(item => [item.path, item.signedUrl] as const));
    return new Map(paths.flatMap(row => byPath.has(row.storage_path) ? [[row.id, byPath.get(row.storage_path)!] as const] : []));
  } catch {
    return new Map<string, string>();
  }
}

export async function getMedia(page: number) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { authenticated: false, items: [] as MediaItem[], total: 0, error: null };
  try {
    // Use the caller's JWT and RLS, never a service-role client. Storage paths
    // are intentionally excluded until private preview access is implemented.
    const { data, count, error } = await supabase.from('assets')
      .select('id, project_id, name, kind, mime_type, size_bytes, created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range((page - 1) * mediaPageSize, page * mediaPageSize - 1);
    if (error) throw error;
    const projectIds = [...new Set((data ?? []).map(item => item.project_id))];
    const { data: memberships, error: membershipError } = projectIds.length
      ? await supabase.from('project_members').select('project_id, role').eq('user_id', user.id).in('project_id', projectIds)
      : { data: [], error: null };
    if (membershipError) throw membershipError;
    const roles = new Map((memberships ?? []).map(member => [member.project_id, member.role]));
    const previews = await previewUrls(supabase, data ?? []);
    return { authenticated: true, items: (data ?? []).map(item => ({ ...item, role: roles.get(item.project_id) ?? null, previewUrl: previews.get(item.id) ?? null })) as MediaItem[], total: count ?? 0, error: null };
  } catch {
    return { authenticated: true, items: [] as MediaItem[], total: 0, error: 'msg.media.loadFailed' };
  }
}
