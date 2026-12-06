'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { safeError } from '@/lib/generation-errors';

export type GenerationActionState = { error?: string; jobId?: string };

export async function cancelGeneration(_: GenerationActionState, form: FormData): Promise<GenerationActionState> {
  const jobId = String(form.get('jobId') ?? '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) return { error: 'msg.generation.badId' };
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
