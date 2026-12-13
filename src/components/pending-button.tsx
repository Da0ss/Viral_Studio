'use client';
import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { useI18n } from '@/components/locale-provider';

/**
 * A submit button that turns off while its form is being sent, so a second tap does not send the form again.
 * Use it inside a server-action form instead of a plain submit button.
 */
export function PendingButton({ className, children }: { className: string; children: ReactNode }) {
  const { t } = useI18n();
  const { pending } = useFormStatus();
  return <button className={className} type="submit" disabled={pending} aria-busy={pending || undefined}>
    {pending ? t('common.saving') : children}
  </button>;
}
