import { pageTitle } from '@/lib/i18n/page-title';
import { redirect } from 'next/navigation';
import { OnboardingQuestion } from '@/components/onboarding-question';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { getServerTranslator } from '@/lib/i18n/server';

export const generateMetadata = pageTitle('meta.onboarding');

// One question, then /create. A user who can already generate in a project goes straight to /create.
export default async function OnboardingPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=/onboarding');
  const supabase = await createClient();
  const { data, error } = await supabase.from('project_members').select('project_id').eq('user_id', user.id).in('role', ['owner', 'editor']).limit(1);
  if (!error && data?.length) redirect('/create');
  const { t } = await getServerTranslator();
  return <main className="page auth-page onboarding-page"><section>
    <small>{t('onboarding.eyebrow')}</small>
    <h1>{t('onboarding.questionTitle')}</h1>
    <p className="subtitle">{t('onboarding.questionSubtitle')}</p>
    <OnboardingQuestion />
  </section></main>;
}
