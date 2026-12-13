// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { GenerationStatus } from '@/components/generation-status';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/actions/generation', () => ({ cancelGeneration: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const view = () => render(<LocaleProvider locale="en"><GenerationStatus jobId="job" status="running" dispatchState="accepted" canCancel={false} /></LocaleProvider>);

it.each(['network', 'http'])('handles %s polling failure without an unhandled rejection or refresh', async (failure) => {
  vi.stubGlobal('fetch', failure === 'network' ? vi.fn().mockRejectedValue(new Error('private detail')) : vi.fn().mockResolvedValue({ ok: false }));
  view();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBeTruthy());
  expect(screen.queryByText('private detail')).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it('aborts an in-flight request when unmounted', () => {
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_url, options) => { signal = options.signal; return new Promise(() => {}); }));
  const rendered = view();
  expect(signal?.aborted).toBe(false);
  rendered.unmount();
  expect(signal?.aborted).toBe(true);
});

it('sends generation_complete only when the job finishes on this page', () => {
  const gtag = vi.fn();
  (window as Window & { gtag?: unknown }).gtag = gtag;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  const props = { jobId: 'job', dispatchState: 'accepted', canCancel: false };
  const rendered = render(<LocaleProvider locale="en"><GenerationStatus {...props} status="running" /></LocaleProvider>);
  expect(gtag).not.toHaveBeenCalled();
  rendered.rerender(<LocaleProvider locale="en"><GenerationStatus {...props} status="completed" /></LocaleProvider>);
  expect(gtag).toHaveBeenCalledWith('event', 'generation_complete', {});
  rendered.unmount();
  gtag.mockClear();
  render(<LocaleProvider locale="en"><GenerationStatus {...props} status="completed" /></LocaleProvider>);
  expect(gtag).not.toHaveBeenCalled();
  delete (window as Window & { gtag?: unknown }).gtag;
});

it('explains a failed video and offers to try again with the same idea', () => {
  vi.stubGlobal('fetch', vi.fn());
  render(<LocaleProvider locale="ru"><GenerationStatus jobId="job-1" status="failed" dispatchState="finalized" canCancel /></LocaleProvider>);
  expect(screen.getByRole('alert').textContent).toContain('Лимит не потрачен');
  expect(screen.getByRole('link', { name: 'Попробовать снова' }).getAttribute('href')).toBe('/create?from=job-1');
});
