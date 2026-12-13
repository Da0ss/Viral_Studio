'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { Route } from 'next';
import { useI18n } from '@/components/locale-provider';
import { getGenerationPreview } from '@/actions/generation';
import { trackEvent } from '@/lib/analytics-events';
import { isMessageKey, type MessageKey } from '@/lib/i18n/messages';
import { videoModels, videoPromptLimits, type VideoModelId } from '@/lib/video-models';
import { starterIdeaKey, type StarterNiche } from '@/lib/onboarding';

interface EnqueueResponse { jobId?: unknown; error?: unknown }
interface AdvanceResponse { status?: unknown }

const pricedModels = videoModels.filter(model => model.priced);
// Kling is the cheapest model and the one on Free, so the first (free) video uses it unless the user picks another.
const defaultModel = pricedModels.find(model => model.id === 'kling')?.id ?? pricedModels[0]?.id ?? '';

// Style is sent as a short English hint after the user's own text: the generate API takes only a prompt.
export const createStyles = [
  { id: 'none', label: 'generation.style.none', hint: '' },
  { id: 'cinematic', label: 'generation.style.cinematic', hint: 'Cinematic style, soft film lighting, shallow depth of field.' },
  { id: 'ad', label: 'generation.style.ad', hint: 'Commercial advertising style, clean bright look, product in focus.' },
  { id: 'ugc', label: 'generation.style.ugc', hint: 'UGC smartphone style, handheld natural look, authentic feel.' },
] as const satisfies readonly { id: string; label: MessageKey; hint: string }[];
type StyleId = (typeof createStyles)[number]['id'];
const longestHint = Math.max(...createStyles.map(style => style.hint.length));
// Room is kept for the style hint so the final prompt never exceeds the API limit.
export const ideaMaxLength = videoPromptLimits.max - longestHint - 2;

export const createExamples = [
  { label: 'generation.example.salon', prompt: 'generation.example.salonPrompt' },
  { label: 'generation.example.nails', prompt: 'generation.example.nailsPrompt' },
  { label: 'generation.example.coffee', prompt: 'generation.example.coffeePrompt' },
  { label: 'generation.example.fashion', prompt: 'generation.example.fashionPrompt' },
] as const satisfies readonly { label: MessageKey; prompt: MessageKey }[];

// Clients pick a quality, not a provider: no model names and no dollar prices on the page.
const qualityLabels: Record<string, MessageKey> = { kling: 'generation.quality.kling', seedance: 'generation.quality.seedance' };
const qualityLabel = (id: string): MessageKey => qualityLabels[id] ?? 'generation.quality.kling';

// Providers report no progress, so the bar is an estimate from typical run times. It stops at 95%
// until the job really finishes.
const expectedSeconds: Record<string, number> = { kling: 300, seedance: 360 };
export function estimatePercent(elapsedMs: number, model: string) {
  const total = (expectedSeconds[model] ?? 240) * 1000;
  return Math.max(1, Math.min(95, Math.round((elapsedMs / total) * 100)));
}

export function composePrompt(idea: string, style: StyleId) {
  const hint = createStyles.find(item => item.id === style)?.hint ?? '';
  const text = idea.trim();
  return hint ? `${text}\n\n${hint}` : text;
}

// Strip the style hint this page added, so "use again" puts back only the user's own idea.
export function ideaFromPrompt(prompt: string): { idea: string; style: StyleId } {
  for (const style of createStyles) if (style.hint && prompt.endsWith(`\n\n${style.hint}`)) return { idea: prompt.slice(0, -(style.hint.length + 2)), style: style.id };
  return { idea: prompt, style: 'none' };
}

export interface CreatePlanSummary { generationsLeft: number | null; generationLimit: number | null; usedPercent: number; free?: boolean; allowedModels?: readonly VideoModelId[]; premiumLimit?: number | null }
export interface CreateRecentItem { id: string; status: string; dispatch_state: string; prompt: string; hasResult: boolean; created_at: string }
type Job = { id: string; model: string; status: string; videoUrl: string | null };

const activeStatuses = new Set(['queued', 'running']);
const pollMs = 15_000;

function statusKey(status: string, dispatchState?: string): MessageKey {
  if (dispatchState === 'uncertain') return 'generation.status.uncertain';
  if (status === 'completed') return 'generation.status.succeeded';
  return ['queued', 'running', 'failed', 'cancelled'].includes(status) ? `generation.status.${status}` as MessageKey : 'generation.statusUnknown';
}

export default function CreateVideoPage({ projects, plan = null, recent = [], starter, reusePrompt, firstVideo = false }: {
  projects: { id: string; name: string }[];
  plan?: CreatePlanSummary | null;
  recent?: CreateRecentItem[];
  /** The onboarding answer; it fills the idea field with a ready idea. */
  starter?: StarterNiche;
  /** The prompt of an earlier video, from «Создать похожий ролик»; it fills the idea field and the style. */
  reusePrompt?: string;
  /** True until the user has made a video on the free plan. */
  firstVideo?: boolean;
}) {
  const { locale, t, tm } = useI18n();
  const router = useRouter();
  // Without a plan summary every model is offered; the database still checks the plan.
  const allowed = (id: VideoModelId) => !plan?.allowedModels || plan.allowedModels.includes(id);
  const [model, setModel] = useState<VideoModelId | ''>(() => allowed(defaultModel as VideoModelId) ? defaultModel
    : pricedModels.find(item => allowed(item.id))?.id ?? defaultModel);
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [style, setStyle] = useState<StyleId>(() => reusePrompt ? ideaFromPrompt(reusePrompt).style : 'none');
  const [prompt, setPrompt] = useState(() => reusePrompt ? ideaFromPrompt(reusePrompt).idea.slice(0, ideaMaxLength)
    : starter ? t(starterIdeaKey(starter)).slice(0, ideaMaxLength) : '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsUpgrade, setNeedsUpgrade] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  // Time since this page started the job; drives the estimated percent.
  const [elapsed, setElapsed] = useState(0);
  const ideaField = useRef<HTMLTextAreaElement>(null);
  // One idempotency key per (prompt, model, project); a retry of the same request reuses it.
  const request = useRef<{ signature: string; id: string } | null>(null);
  const inFlight = useRef(false);

  const jobId = job?.id;
  const jobActive = job ? activeStatuses.has(job.status) : false;

  // Keep the job moving and watch its status, as the generation page does.
  useEffect(() => {
    if (!jobId || !jobActive) return;
    let stopped = false;
    let polling = false;
    const startedAt = Date.now();
    const advance = async () => {
      if (stopped || polling) return;
      polling = true;
      try {
        const response = await fetch(`/api/generations/${jobId}/advance`, { method: 'POST', cache: 'no-store' });
        const data: AdvanceResponse = await response.json().catch(() => ({}));
        const status = typeof data.status === 'string' ? data.status : null;
        if (stopped || !response.ok || !status) return;
        if (activeStatuses.has(status)) { setJob(current => current && current.id === jobId ? { ...current, status } : current); return; }
        const preview = status === 'completed' ? await getGenerationPreview(jobId) : null;
        if (stopped) return;
        setJob(current => current && current.id === jobId ? { ...current, status, videoUrl: preview?.videoUrl ?? null } : current);
        if (status === 'completed') trackEvent('generation_complete');
        else if (status === 'failed') trackEvent('generation_fail');
        router.refresh();
      } catch {
        // A missed poll is retried on the next tick; the generation page shows the full status.
      } finally { polling = false; }
    };
    void advance();
    const poll = window.setInterval(() => { void advance(); }, pollMs);
    const tick = window.setInterval(() => setElapsed(Date.now() - startedAt), 1000);
    return () => { stopped = true; window.clearInterval(poll); window.clearInterval(tick); };
  }, [jobId, jobActive, router]);

  if (!projects.length) return <main className="page migration-page"><small>{t('generation.eyebrow')}</small><h1>{t('generation.createTitle')}</h1><p role="status">{tm('msg.generation.noProject')}</p></main>;
  if (!pricedModels.length) return <main className="page migration-page"><small>{t('generation.eyebrow')}</small><h1>{t('generation.createTitle')}</h1><p role="status">{t('generation.noModels')}</p></main>;

  async function generate(idea: string) {
    if (inFlight.current) return;
    const text = composePrompt(idea, style);
    if (!model || !projectId || idea.trim().length < videoPromptLimits.min || text.length > videoPromptLimits.max) {
      setError(tm('msg.generation.checkInput'));
      return;
    }
    const signature = JSON.stringify([text, model, projectId]);
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };

    inFlight.current = true;
    setLoading(true);
    setError(null);
    setNeedsUpgrade(false);
    try {
      const res = await fetch('/api/generate-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: text, model, projectId, requestId: request.current.id }),
      });
      const data: EnqueueResponse = await res.json().catch(() => ({}));
      if (res.status === 202 && typeof data.jobId === 'string') {
        trackEvent('generation_start', { model });
        setElapsed(0);
        setJob({ id: data.jobId, model, status: 'queued', videoUrl: null });
        // The next launch is a new request, even with the same text.
        request.current = null;
      } else {
        // The server only returns msg.* keys; anything else falls back to a generic message.
        setNeedsUpgrade(res.status === 402);
        setError(tm(typeof data.error === 'string' && isMessageKey(data.error) ? data.error : 'msg.generation.queueFailed'));
      }
    } catch {
      setError(tm('msg.generation.queueNetworkFailed'));
    }
    inFlight.current = false;
    setLoading(false);
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void generate(prompt);
  }

  // An example only fills the field: a video starts only on the «Создать» button, because it is paid.
  function fillExample(text: string) {
    setPrompt(text.slice(0, ideaMaxLength));
    ideaField.current?.focus();
  }

  function reuse(item: CreateRecentItem) {
    const restored = ideaFromPrompt(item.prompt);
    setPrompt(restored.idea.slice(0, ideaMaxLength));
    setStyle(restored.style);
    ideaField.current?.focus();
    ideaField.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }

  const busy = loading || jobActive;
  const percent = job && jobActive ? estimatePercent(elapsed, job.model) : 1;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return <main className="page migration-page create-studio">
    <header className="create-studio__head">
      <small>{t('generation.eyebrow')}</small>
      <h1>{t('generation.createTitle')}</h1>
      <p className="subtitle">{t('generation.createSubtitle')}</p>
    </header>
    <div className="create-studio__grid">
      <form onSubmit={handleSubmit} aria-busy={loading} className="create-video-form create-studio__form">
        <label className="sr-only" htmlFor="create-idea">{t('generation.prompt')}</label>
        <div className="create-studio__idea">
          <textarea id="create-idea" ref={ideaField} className="create-field create-studio__textarea" aria-describedby="create-prompt-count" rows={6}
            maxLength={ideaMaxLength} value={prompt} disabled={loading} placeholder={t('generation.ideaPlaceholder')}
            onChange={event => setPrompt(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !busy) { event.preventDefault(); void generate(prompt); } }} />
          <small id="create-prompt-count" className="create-prompt-meter">{t('generation.promptCount', { count: prompt.trim().length, max: ideaMaxLength })}</small>
        </div>
        <div className="create-studio__examples" role="group" aria-labelledby="create-examples-label">
          <span id="create-examples-label" className="create-studio__examples-label">{t('generation.examplesLabel')}</span>
          {createExamples.map(example => <button key={example.label} type="button" className="create-studio__example" disabled={loading}
            title={t(example.prompt)} onClick={() => fillExample(t(example.prompt))}>{t(example.label)}</button>)}
        </div>
        <div className="create-studio__settings">
          <label className="create-studio__setting"><span>{t('generation.quality')}</span>
            <select value={model} onChange={event => setModel(event.target.value as VideoModelId)} disabled={loading}>
              {pricedModels.map(item => allowed(item.id)
                ? <option key={item.id} value={item.id}>{t(qualityLabel(item.id))}</option>
                : <option key={item.id} value={item.id} disabled>{t('generation.modelPaid', { name: t(qualityLabel(item.id)) })}</option>)}
            </select>
          </label>
          <label className="create-studio__setting"><span>{t('generation.style')}</span>
            <select value={style} onChange={event => setStyle(event.target.value as StyleId)} disabled={loading}>
              {createStyles.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
            </select>
          </label>
          {projects.length > 1 && <label className="create-studio__setting"><span>{t('generation.project')}</span>
            <select value={projectId} onChange={event => setProjectId(event.target.value)} disabled={loading}>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>}
          {(plan?.free || pricedModels.some(item => !allowed(item.id))) ? <small className="create-studio__model-hint">{t('generation.freeModelHint')}{' '}<Link href="/pricing">{t('generation.upgrade')}</Link></small>
            : typeof plan?.premiumLimit === 'number' && <small className="create-studio__model-hint">{t('generation.premiumHint', { count: plan.premiumLimit })}</small>}
        </div>
        <div className="create-studio__submit">
          <button className="cta" type="submit" disabled={busy || !prompt.trim()}>
            <span>{loading ? t('generation.submitting') : t('generation.createVideo')}</span><i className="icon ph ph-arrow-right" aria-hidden="true" />
          </button>
          <span className="create-studio__cost">
            {firstVideo && <span className="create-studio__free">{t('generation.firstFree')}</span>}
            <b>{t('generation.costOne')}</b>
            {plan && <small>{plan.generationsLeft !== null && plan.generationLimit !== null
              ? t('generation.planRemaining', { left: plan.generationsLeft, limit: plan.generationLimit })
              : t('generation.planUsedPercent', { percent: plan.usedPercent })}{' '}<Link href="/pricing">{t('generation.upgrade')}</Link></small>}
          </span>
        </div>
        <p className="create-studio__note">{t('generation.costNotice')}</p>
        {error && <p className="auth-message error" role="alert">{error}{needsUpgrade && <> <Link href="/pricing">{t('generation.upgrade')}</Link></>}</p>}
      </form>

      <section className="create-studio__preview" aria-label={t('generation.result')} aria-live="polite">
        <div className={`create-studio__frame${jobActive ? ' create-studio__frame--busy' : ''}`}>
          {!job && <p className="create-studio__placeholder"><i className="icon ph ph-film-strip" aria-hidden="true" />{t('generation.previewEmpty')}</p>}
          {job && jobActive && <>
            <span className="skeleton create-studio__skeleton" aria-hidden="true" />
            <div className="create-studio__progress" role="status">
              <strong>{t('generation.previewProgress', { percent })}</strong>
              <span className="create-studio__bar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
              <small>{t(statusKey(job.status))}</small>
            </div>
          </>}
          {job && job.status === 'completed' && (job.videoUrl
            ? <video src={job.videoUrl} controls playsInline autoPlay muted loop preload="metadata" aria-label={t('generation.videoLabel')} />
            : <p className="create-studio__placeholder" role="status">{t('generation.videoUnavailable')}</p>)}
          {job && !jobActive && job.status !== 'completed' && <div className="create-studio__placeholder" role="alert">
            <p>{job.status === 'cancelled' ? t('generation.status.cancelled') : t('generation.previewFailed')}</p>
            {job.status === 'failed' && <button type="button" className="ghost-button" onClick={() => { setJob(null); void generate(prompt); }} disabled={loading}>{t('generation.tryAgain')}</button>}</div>}
        </div>
        {job?.status === 'completed' && (firstVideo || plan?.free) && <div className="create-studio__next">
          <b>{t('generation.afterFirstTitle')}</b>
          <p>{t('generation.afterFirstPlans')} <Link href="/pricing">{t('generation.afterFirstPlansLink')}</Link></p>
          <p>{t('generation.afterFirstBrand')} <Link href="/media">{t('generation.afterFirstBrandLink')}</Link></p>
        </div>}
        {job && <p className="create-studio__preview-meta">
          {jobActive && <small>{t('generation.previewEstimate')}</small>}
          <Link href={`/generations/${job.id}` as Route}>{t('generation.openDetails')}</Link>
        </p>}
      </section>
    </div>

    <section className="create-studio__history" aria-labelledby="create-history-title">
      <div className="create-studio__history-head">
        <h2 id="create-history-title">{t('generation.recentTitle')}</h2>
        <Link href="/generations">{t('generation.history')}</Link>
      </div>
      {recent.length
        ? <ul className="create-studio__strip">{recent.map(item => <li key={item.id} className="create-studio__card">
          <small><span className={`create-studio__status create-studio__status--${item.dispatch_state === 'uncertain' ? 'uncertain' : item.status}`}>{t(statusKey(item.status, item.dispatch_state))}</span>
            {' · '}<time dateTime={item.created_at} suppressHydrationWarning>{date.format(new Date(item.created_at))}</time></small>
          <p>{item.prompt ? ideaFromPrompt(item.prompt).idea : t('generation.noPrompt')}</p>
          <span className="create-studio__card-actions">
            {item.prompt && <button type="button" className="ghost-button" onClick={() => reuse(item)} disabled={busy}>{t('generation.reuse')}</button>}
            <Link href={`/generations/${item.id}` as Route}>{item.hasResult ? t('generation.openResult') : t('generation.open')}</Link>
          </span>
        </li>)}</ul>
        : <p className="create-studio__empty">{t('generation.recentEmpty')}</p>}
    </section>
  </main>;
}
