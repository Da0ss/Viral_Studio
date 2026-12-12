'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { createClient } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';
import { parseStarterNiche } from '@/lib/onboarding';

type State = { error?: string };
type Client = Awaited<ReturnType<typeof createClient>>;

/** First organization where the user may create projects (owner or admin), or null. */
async function manageableOrganization(supabase: Client, userId: string): Promise<string | null> {
  const { data, error } = await supabase.from('organization_members').select('organization_id')
    .eq('user_id', userId).in('role', ['owner', 'admin']).order('created_at').limit(1);
  if (error) throw error;
  return (data?.[0]?.organization_id as string | undefined) ?? null;
}

async function hasWritableProject(supabase: Client, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from('project_members').select('project_id')
    .eq('user_id', userId).in('role', ['owner', 'editor']).limit(1);
  if (error) throw error;
  return Boolean(data?.length);
}

/**
 * The single onboarding step: makes sure the user has a studio and a project to generate in, then opens /create
 * with an idea for the chosen answer. Database triggers add the creator as owner of the new organization and project.
 * Nothing is created twice: an existing manageable organization and an existing writable project are reused.
 */
export async function startStudio(_: State, form: FormData): Promise<State> {
  const niche = parseStarterNiche(form.get('niche')) ?? 'other';
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return { error: 'msg.auth.sessionExpired' };
    if (!await hasWritableProject(supabase, user.id)) {
      const { t } = await getServerTranslator();
      const name = t('onboarding.studioName');
      let organizationId = await manageableOrganization(supabase, user.id);
      if (!organizationId) {
        const { error } = await supabase.from('organizations').insert({ name, slug: `studio-${crypto.randomUUID()}`, created_by: user.id });
        if (error) return { error: 'msg.onboarding.failed' };
        organizationId = await manageableOrganization(supabase, user.id);
        if (!organizationId) return { error: 'msg.onboarding.failed' };
      }
      const { error } = await supabase.from('projects').insert({ name, description: '', type: 'ai', status: 'active', organization_id: organizationId, created_by: user.id });
      if (error) return { error: 'msg.onboarding.failed' };
    }
  } catch {
    return { error: 'msg.onboarding.failed' };
  }
  revalidatePath('/', 'layout');
  // Redirect outside try/catch: redirect() throws by design.
  redirect(`/create?start=${niche}` as Route);
}
