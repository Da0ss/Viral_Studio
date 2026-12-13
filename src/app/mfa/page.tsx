import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { pageTitle } from '@/lib/i18n/page-title';
import { getServerTranslator } from '@/lib/i18n/server';
import { createClient } from '@/lib/supabase/server';
import { listTotpFactors } from '@/lib/admin-mfa';
import { safeInternalPath } from '@/lib/auth/redirect';
import { verifySignInCode } from '@/actions/account-mfa';
import { logout } from '@/actions/auth';
import { AdminMfaForm } from '@/components/admin-mfa-form';

export const dynamic = 'force-dynamic';
export const generateMetadata = pageTitle('meta.mfa');

// Second sign-in step for accounts with an authenticator app. The proxy sends password-only sessions here.
export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = safeInternalPath(params.next);
  let go: string | null = null;
  let failed = false;
  try {
    const supabase = await createClient({ requestTimeoutMs: 8_000 });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) go = `/login?${new URLSearchParams({ next })}`;
    else {
      const factors = await listTotpFactors(supabase);
      if (!factors) failed = true;
      else if (!factors.verified.length) go = next;
      else {
        const { data } = await supabase.auth.getClaims();
        if (data?.claims?.sub === user.id && data.claims.aal === 'aal2') go = next;
      }
    }
  } catch {
    failed = true;
  }
  // Redirect outside try/catch: redirect() throws by design.
  if (go) redirect(go as Route);
  const { t } = await getServerTranslator();
  return <main className="page auth-page"><section>
    <h1>{t('mfa.login.title')}</h1>
    <p className="subtitle">{t('mfa.login.subtitle')}</p>
    {failed
      ? <p className="auth-message error" role="alert">{t('msg.adminMfa.failed')}</p>
      : <AdminMfaForm action={verifySignInCode} next={next} />}
    <form className="auth-links" action={logout}><button className="text-button" type="submit">{t('mfa.login.otherAccount')}</button></form>
  </section></main>;
}
