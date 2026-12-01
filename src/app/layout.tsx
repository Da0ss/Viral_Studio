import type { Metadata } from 'next';
import '../styles/globals.css';
import { Header } from '@/components/header';
import { getCurrentProfile } from '@/lib/profile';
import { getCurrentUser } from '@/lib/supabase/server';
import { LocaleProvider } from '@/components/locale-provider';
import { GoogleAnalytics } from '@/components/google-analytics';

export const metadata: Metadata = {
  title: 'VIRAL / Studio',
  description: 'Пространство для создания вирусного контента',
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const diagStart = Date.now();
  const user = await getCurrentUser();
  const profile = user ? await getCurrentProfile(user) : null;
  if (process.env.E2E_NATIVE_SUPABASE_REQUIRED === '1') console.info(`[diag-render] layout data ${Date.now() - diagStart}ms lang=${profile?.language ?? 'none'}`);
  return (
    <html lang={profile?.language ?? 'ru'}>
      <body>
        <LocaleProvider locale={profile?.language ?? 'ru'}>
          <Header user={user ? { email: user.email, name: profile?.name } : null} />
          {children}
        </LocaleProvider>
        <GoogleAnalytics />
      </body>
    </html>
  );
}
