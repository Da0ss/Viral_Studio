import type { MessageKey } from '@/lib/i18n/messages';

// The one onboarding question ("What is it for"). Each answer fills /create with a ready idea.
// Skipping the question uses the general idea of "other".
export const starterNiches = ['salon', 'barber', 'nails', 'coffee', 'other', 'self'] as const;
export type StarterNiche = (typeof starterNiches)[number];

export function parseStarterNiche(value: unknown): StarterNiche | null {
  return typeof value === 'string' && (starterNiches as readonly string[]).includes(value) ? value as StarterNiche : null;
}

export function starterNicheLabel(niche: StarterNiche): MessageKey {
  return `onboarding.niche.${niche}`;
}

export function starterIdeaKey(niche: StarterNiche): MessageKey {
  return `onboarding.idea.${niche}`;
}
