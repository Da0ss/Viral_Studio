'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { safeError } from '@/lib/generation-errors';
import { isUuid } from '@/lib/uuid';
import { mediaStoragePath as mediaPath } from '@/lib/media-path';

export type GenerationActionState = { error?: string; jobId?: string };

export async function cancelGeneration(_: GenerationActionState, form: FormData): Promise<GenerationActionState> {
  const jobId = String(form.get('jobId') ?? '');
  if (!isUuid(jobId)) return { error: 'msg.generation.badId' };
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return { error: 'msg.auth.sessionExpired' };
    const { data, error } = await supabase.rpc('cancel_generation_job', { target_job: jobId });
    if (error) return { error: safeError(`${error.message} ${error.code ?? ''}`) };
    if (!Array.isArray(data) || !data.length) return { error: 'msg.generation.notFound' };
    revalidatePath(`/generations/${jobId}`);
    revalidatePath('/projects');
    return { jobId };
  } catch {
    return { error: 'msg.generation.cancelFailed' };
  }
}

export type GenerationPreview = { status: string | null; videoUrl: string | null };

// Read-only preview for the create page: the job's status and, once it is completed, a short-lived
// signed URL of its video. Same checks as the generation page: RLS limits jobs to project members,
// and the asset must belong to the job's project and sit under that project's storage folder.
export async function getGenerationPreview(jobId: string): Promise<GenerationPreview> {
  const empty = { status: null, videoUrl: null };
  if (!isUuid(jobId)) return empty;
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return empty;
    const { data: job, error } = await supabase.from('generation_jobs').select('id,project_id,status,output').eq('id', jobId).maybeSingle();
    if (error || !job) return empty;
    const output = job.output && typeof job.output === 'object' ? job.output as { asset_id?: unknown } : null;
    const assetId = typeof output?.asset_id === 'string' ? output.asset_id : null;
    if (job.status !== 'completed' || !assetId) return { status: job.status, videoUrl: null };
    const { data: asset } = await supabase.from('assets').select('project_id, storage_path').eq('id', assetId).maybeSingle();
    if (!asset || asset.project_id !== job.project_id || mediaPath.exec(asset.storage_path)?.[1] !== asset.project_id) return { status: job.status, videoUrl: null };
    const { data: signed } = await supabase.storage.from('project-media').createSignedUrl(asset.storage_path, 600);
    return { status: job.status, videoUrl: signed?.signedUrl ?? null };
  } catch {
    return empty;
  }
}
