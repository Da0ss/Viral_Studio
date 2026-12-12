'use client';

import { useActionState } from 'react';
import { startStudio } from '@/actions/onboarding';
import { useI18n } from '@/components/locale-provider';
import { starterNiches, starterNicheLabel } from '@/lib/onboarding';

export function OnboardingQuestion() {
  const { t, tm } = useI18n();
  const [state, action, pending] = useActionState(startStudio, {});
  return <form className="onboarding-question" action={action} aria-busy={pending}>
    <fieldset disabled={pending}>
      <legend className="onboarding-question__label">{t('onboarding.questionLabel')}</legend>
      <div className="onboarding-question__options">
        {starterNiches.map(niche => <button key={niche} type="submit" name="niche" value={niche} className="onboarding-question__option">
          {t(starterNicheLabel(niche))}
        </button>)}
      </div>
      <button type="submit" name="niche" value="skip" className="ghost-button onboarding-question__skip">{t('onboarding.skip')}</button>
    </fieldset>
    {pending && <p className="onboarding-question__status" role="status">{t('onboarding.starting')}</p>}
    {state.error && <p className="auth-message error" role="alert">{tm(state.error)}</p>}
  </form>;
}
