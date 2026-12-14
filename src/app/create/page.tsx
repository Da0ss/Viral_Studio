import { pageTitle } from '@/lib/i18n/page-title';
import { redirect } from 'next/navigation';
import { getOrganizations } from '@/lib/projects';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import CreateVideoPage from '@/components/create-video-page';
import { getBillingStatus } from '@/lib/billing';
import { isModelOnPlan, modelLimitOnPlan } from '@/lib/billing-plans';
import { videoModels } from '@/lib/video-models';
import { getRecentGenerations } from '@/lib/generations';
import { parseStarterNiche } from '@/lib/onboarding';
import { isUuid } from '@/lib/uuid';

export const generateMetadata = pageTitle('meta.create');

export interface CreateProject { id: string; name: string }

// Only projects the user can write to (owner/editor) can start a generation.
async function getGenerationProjects(): Promise<CreateProject[]> {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) redirect('/login?next=%2Fcreate');
  const { data, error } = await supabase.from('project_members').select('role, projects(id, name)')
    .eq('user_id', user.id).in('role', ['owner', 'editor']).order('created_at')
    // A picker with more than 200 projects is not usable anyway; the cap bounds the query.
    .limit(200);
  if (error) throw error;
  return (data ?? []).flatMap(row => {
    const project = Array.isArray(row.projects) ? row.projects[0] : row.projects;
    return project ? [{ id: project.id as string, name: project.name as string }] : [];
  });
}

// «Создать похожий ролик» on a generation page opens /create?from=<job id>.
// Row-level security returns the job only to members of its project; anything else gives no prompt.
async function getReusePrompt(from: string | string[] | undefined): Promise<string | undefined> {
  if (typeof from !== 'string' || !isUuid(from)) return undefined;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.from('generation_jobs').select('input').eq('id', from).maybeSingle();
    if (error || !data) return undefined;
    const input = data.input && typeof data.input === 'object' ? data.input as { prompt?: unknown } : {};
    return typeof input.prompt === 'string' && input.prompt.trim() ? input.prompt : undefined;
  } catch {
    return undefined;
  }
}

export default async function CreatePage({ searchParams }: { searchParams: Promise<{ start?: string | string[]; from?: string | string[] }> }) {
  // A signed-out user has no organizations either; send them to sign in, not to onboarding.
  if (!await getCurrentUser()) redirect('/login?next=%2Fcreate');
  if (!(await getOrganizations()).length) redirect('/onboarding');
  const [projects, billing, recent, params] = await Promise.all([getGenerationProjects(), getBillingStatus(), getRecentGenerations(), searchParams]);
  // No project to generate in yet: the onboarding question creates "My studio" and comes back here.
  if (!projects.length) redirect('/onboarding');
  const starter = parseStarterNiche(params.start) ?? undefined;
  const reusePrompt = await getReusePrompt(params.from);
  // Until a Free user has made a video, remind them that Free gives 3 videos every month.
  const firstVideo = billing?.plan === 'free' && billing.generationsUsed === 0 && recent.length === 0;
  const plan = billing ? {
    generationsLeft: billing.generationLimit === null ? null : Math.max(0, billing.generationLimit - billing.generationsUsed),
    generationLimit: billing.generationLimit,
    // Only Free users get the "see the plans" hint after a video.
    free: billing.plan === 'free',
    // Shown only if a plan has no video count: the dollar budget is internal.
    usedPercent: Math.min(100, Math.round((billing.usedMicroUsd / Math.max(1, billing.budgetMicroUsd)) * 100)),
    // Models above the plan's price per video are shown but cannot be picked. Free has per-model counts instead
    // (1 Seedance, 2 Kling), checked by the database when the job is created.
    allowedModels: videoModels.filter(model => isModelOnPlan(billing.plan, model.costUsd)).map(model => model.id),
    // Pro and Studio limit «Премиум со звуком» (Seedance) per month; the page says how many.
    premiumLimit: modelLimitOnPlan(billing.plan, 'seedance'),
  } : null;
  return <CreateVideoPage projects={projects} plan={plan} recent={recent} starter={starter} reusePrompt={reusePrompt} firstVideo={firstVideo} />;
}
