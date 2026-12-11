'use client';

import type { JSX } from 'react';
import { useI18n } from '@/components/locale-provider';
import type { MessageKey } from '@/lib/i18n/messages';

export type SkeletonVariant = 'list' | 'cards' | 'chat' | 'form';

/** One shimmering placeholder block. Purely decorative, so it is hidden from assistive tech. */
export function Skeleton({ className }: { className?: string }) {
  return <span className={className ? `skeleton ${className}` : 'skeleton'} aria-hidden="true" />;
}

function ListBody() {
  return <div className="skeleton-list">
    {[0, 1, 2, 3].map(row => <div className="skeleton-list__row" key={row}>
      <Skeleton className="skeleton--line skeleton--w60" />
      <Skeleton className="skeleton--line skeleton--w35 skeleton--muted" />
    </div>)}
  </div>;
}

function CardsBody() {
  return <>
    <div className="skeleton-filters">
      <Skeleton className="skeleton--field skeleton--wide" />
      <Skeleton className="skeleton--field" />
      <Skeleton className="skeleton--field" />
      <Skeleton className="skeleton--field" />
    </div>
    <div className="projects-grid skeleton-cards">
      {[0, 1, 2, 3].map(card => <div className="project-card" key={card}>
        <Skeleton className="skeleton--card-title" />
        <Skeleton className="skeleton--line skeleton--w80" />
        <Skeleton className="skeleton--line skeleton--w50 skeleton--muted" />
        <Skeleton className="skeleton--chip" />
      </div>)}
    </div>
  </>;
}

function ChatBody() {
  return <div className="skeleton-chat">
    <div className="skeleton-chat__header">
      <Skeleton className="skeleton--line skeleton--w35" />
      <Skeleton className="skeleton--button" />
    </div>
    {[false, true, false, false, true].map((mine, index) => <Skeleton key={index} className={mine ? 'skeleton--bubble skeleton--bubble-mine' : 'skeleton--bubble'} />)}
    <Skeleton className="skeleton--composer" />
  </div>;
}

function FormBody() {
  return <div className="skeleton-form">
    <div className="skeleton-form__avatar">
      <Skeleton className="skeleton--avatar" />
      <div>
        <Skeleton className="skeleton--line skeleton--w35" />
        <Skeleton className="skeleton--line skeleton--w60 skeleton--muted" />
      </div>
    </div>
    <div className="skeleton-form__grid">
      {[0, 1, 2, 3].map(field => <div key={field}>
        <Skeleton className="skeleton--label" />
        <Skeleton className="skeleton--input" />
      </div>)}
    </div>
  </div>;
}

const bodies: Record<SkeletonVariant, () => JSX.Element> = { list: ListBody, cards: CardsBody, chat: ChatBody, form: FormBody };

/**
 * Route-level loading state: the page's heading and content blocks appear at
 * their final size while data loads, so nothing jumps when the page arrives.
 */
export function PageSkeleton({ variant = 'list', label = 'loading.app' }: { variant?: SkeletonVariant; label?: MessageKey }) {
  const { t } = useI18n();
  const Body = bodies[variant];
  return <main className={`page skeleton-page skeleton-page--${variant}`} aria-busy="true">
    <p className="sr-only" role="status">{t(label)}</p>
    <div className="skeleton-head">
      <Skeleton className="skeleton--eyebrow" />
      <Skeleton className="skeleton--title" />
      <Skeleton className="skeleton--subtitle skeleton--muted" />
    </div>
    <Body />
  </main>;
}
