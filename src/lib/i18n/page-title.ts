import 'server-only';
import type { Metadata } from 'next';
import type { MessageKey } from '@/lib/i18n/messages';
import { getServerTranslator } from '@/lib/i18n/server';

/** A page's tab title in the reader's language, as «Title · PopLab». The root layout keeps app pages out of search. */
export function pageTitle(key: MessageKey) {
  return async function generateMetadata(): Promise<Metadata> {
    const { t } = await getServerTranslator();
    return { title: t(key) };
  };
}
