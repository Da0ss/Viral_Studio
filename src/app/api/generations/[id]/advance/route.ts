import { NextResponse } from 'next/server';
import { advanceGenerationJob } from '@/lib/generation-worker';
import { createClient } from '@/lib/supabase/server';
import { hasTrustedOrigin } from '@/lib/request-origin';
import { isUuid } from '@/lib/uuid';

export const runtime = 'nodejs';
export const maxDuration = 120;


export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!hasTrustedOrigin(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
    const readJob = () => supabase.from('generation_jobs')
      .select('id,project_id,status').eq('id', id).maybeSingle();
    const { data: job, error: jobError } = await readJob();
    if (jobError || !job) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
    const advanced = await advanceGenerationJob(id, user.id);
    // Re-read so the reported status reflects the advance, not the pre-advance snapshot.
    const { data: advancedJob, error: advancedJobError } = await readJob();
    // A failed re-read must not fall back to the stale status: report it as unavailable.
    if (advancedJobError || !advancedJob) return NextResponse.json({ error: 'Temporarily unavailable' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    return NextResponse.json({ advanced, status: advancedJob.status }, {
      status: advancedJob.status === 'queued' || advancedJob.status === 'running' ? 202 : 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return NextResponse.json({ error: 'Temporarily unavailable' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
