// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizations: vi.fn(), redirect: vi.fn(), push: vi.fn(), refresh: vi.fn(), createClient: vi.fn(), rows: vi.fn(), currentUser: vi.fn(), recent: vi.fn(), preview: vi.fn(),
}));
vi.mock('@/lib/projects', () => ({ getOrganizations: mocks.organizations }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }));
vi.mock('@/lib/generations', () => ({ getRecentGenerations: mocks.recent }));
vi.mock('@/actions/generation', () => ({ getGenerationPreview: mocks.preview }));
vi.mock('@/lib/supabase/server', () => ({ createClient: mocks.createClient, getCurrentUser: mocks.currentUser }));
vi.mock('@/lib/video-models', () => ({
  videoModels: [
    { id: 'kling', name: 'Kling Test', badge: 'Pro', cost: '~$0.02', priced: true },
    { id: 'seedance', name: 'Seedance Test', badge: 'Studio', cost: '~$0.02', priced: true },
    { id: 'unpriced', name: 'Unpriced Test', badge: 'New', cost: '~$0.60', priced: false },
  ],
  videoPromptLimits: { min: 10, max: 2000 },
}));
vi.mock('@/components/locale-provider', async () => {
  const { translate, translateMessage } = await import('@/lib/i18n/messages');
  return { useI18n: () => ({ locale: 'en', t: (key: never, vars?: Record<string, string | number>) => translate('en', key, vars), tm: (message: string) => translateMessage('en', message) }) };
});
import CreatePage from '@/app/create/page';
import CreateVideoPage, { composePrompt, estimatePercent, ideaFromPrompt, ideaMaxLength } from '@/components/create-video-page';
import { dictionaries } from '@/lib/i18n/messages';

const projects = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Alpha' }, { id: '22222222-2222-4222-8222-222222222222', name: 'Beta' }];
const prompt = 'A calm sea at sunrise with gulls';
const noParams = (start?: string) => ({ searchParams: Promise.resolve(start === undefined ? {} : { start }) });

const lastQuery: { current: Record<string, ReturnType<typeof vi.fn>> } = { current: {} };
function queryClient(data: unknown[] | null, error: unknown = null) {
  const query: Record<string, ReturnType<typeof vi.fn>> = {};
  lastQuery.current = query;
  for (const name of ['select', 'eq', 'in', 'order']) query[name] = vi.fn(() => query);
  query.limit = vi.fn(async () => { mocks.rows(); return { data, error }; });
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user' } }, error: null })) },
    from: vi.fn(() => query),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation(() => { throw new Error('Redirect'); });
  mocks.currentUser.mockResolvedValue({ id: 'user-1' });
  mocks.recent.mockResolvedValue([]);
});

it('sends a signed-out user to sign in, not to onboarding', async () => {
  mocks.currentUser.mockResolvedValue(null);
  await expect(CreatePage(noParams())).rejects.toThrow('Redirect');
  expect(mocks.redirect).toHaveBeenCalledWith('/login?next=%2Fcreate');
  expect(mocks.organizations).not.toHaveBeenCalled();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('sends a user without an organization to onboarding before showing generation', async () => {
  mocks.organizations.mockResolvedValue([]);
  await expect(CreatePage(noParams())).rejects.toThrow('Redirect');
  expect(mocks.redirect).toHaveBeenCalledWith('/onboarding');
});

it('passes the writable projects of organization members to the create screen', async () => {
  mocks.organizations.mockResolvedValue([{ id: 'organization', name: 'Studio', role: 'owner' }]);
  mocks.createClient.mockResolvedValue(queryClient([{ role: 'owner', projects: projects[0] }, { role: 'editor', projects: [projects[1]] }, { role: 'editor', projects: null }]));
  const page = await CreatePage(noParams());
  expect(page.type).toBe(CreateVideoPage);
  expect(page.props.projects).toEqual(projects);
  expect(page.props.recent).toEqual([]);
  expect(lastQuery.current.eq).toHaveBeenCalledWith('user_id', 'user');
  expect(lastQuery.current.in).toHaveBeenCalledWith('role', ['owner', 'editor']);
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('sends a user with an organization but no writable project to the onboarding question', async () => {
  mocks.organizations.mockResolvedValue([{ id: 'organization', name: 'Studio', role: 'owner' }]);
  mocks.createClient.mockResolvedValue(queryClient([]));
  await expect(CreatePage(noParams())).rejects.toThrow('Redirect');
  expect(mocks.redirect).toHaveBeenCalledWith('/onboarding');
});

it('passes a known onboarding answer to the create screen and ignores an unknown one', async () => {
  mocks.organizations.mockResolvedValue([{ id: 'organization', name: 'Studio', role: 'owner' }]);
  mocks.createClient.mockResolvedValue(queryClient([{ role: 'owner', projects: projects[0] }]));
  expect((await CreatePage(noParams('barber'))).props.starter).toBe('barber');
  mocks.createClient.mockResolvedValue(queryClient([{ role: 'owner', projects: projects[0] }]));
  expect((await CreatePage(noParams('<script>'))).props.starter).toBeUndefined();
});

it('prefills the idea for the onboarding answer and marks the first video as free', () => {
  render(createElement(CreateVideoPage, { projects, starter: 'coffee', firstVideo: true }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(dictionaries.en['onboarding.idea.coffee']);
  expect(screen.getByText(dictionaries.en['generation.firstFree'])).toBeTruthy();
  expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('kling');
});

it('does not mistake a membership lookup failure for an empty membership', async () => {
  mocks.organizations.mockRejectedValue(new Error('Membership unavailable'));
  await expect(CreatePage(noParams())).rejects.toThrow('Membership unavailable');
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it('fails loudly when the project list cannot be loaded', async () => {
  mocks.organizations.mockResolvedValue([{ id: 'organization', name: 'Studio', role: 'owner' }]);
  mocks.createClient.mockResolvedValue(queryClient(null, new Error('boom')));
  await expect(CreatePage(noParams())).rejects.toThrow('boom');
});

it('shows the no-project message instead of the form when there is no writable project', () => {
  render(createElement(CreateVideoPage, { projects: [] }));
  expect(screen.getByRole('status').textContent).toBe(dictionaries.en['msg.generation.noProject']);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('offers only priced models', () => {
  render(createElement(CreateVideoPage, { projects }));
  expect(screen.getByRole('option', { name: /Standard/ })).toBeTruthy();
  expect(screen.getByRole('option', { name: /Premium with sound/ })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /Unpriced Test/ })).toBeNull();
  // Clients see a quality, never a provider's name or a dollar price.
  for (const option of screen.getAllByRole('option')) expect(option.textContent).not.toMatch(/\$|Kling|Seedance/);
});

it('locks the models that are not on the plan and starts on an allowed one', () => {
  const plan = { generationsLeft: 1, generationLimit: 1, usedPercent: 0, free: true, allowedModels: ['seedance'] as const };
  render(createElement(CreateVideoPage, { projects, plan }));
  const kling = screen.getByRole('option', { name: /Standard/ }) as HTMLOptionElement;
  expect(kling.disabled).toBe(true);
  expect(kling.textContent).toBe(dictionaries.en['generation.modelPaid'].replace('{name}', dictionaries.en['generation.quality.kling']));
  const seedance = screen.getByRole('option', { name: /Premium with sound/ }) as HTMLOptionElement;
  expect(seedance.disabled).toBe(false);
  expect(seedance.selected).toBe(true);
  expect(screen.getByText(dictionaries.en['generation.freeModelHint'], { exact: false })).toBeTruthy();
});

it('tells Pro and Studio users how many Premium videos they get', () => {
  render(createElement(CreateVideoPage, { projects, plan: { generationsLeft: 5, generationLimit: 5, usedPercent: 0, allowedModels: ['kling', 'seedance'] as const, premiumLimit: 2 } }));
  expect(screen.getByText(dictionaries.en['generation.premiumHint'].replace('{count}', '2'))).toBeTruthy();
  expect(screen.queryByText(dictionaries.en['generation.freeModelHint'], { exact: false })).toBeNull();
});

it('shows no plan hint when every model is on the plan', () => {
  render(createElement(CreateVideoPage, { projects, plan: { generationsLeft: 5, generationLimit: 5, usedPercent: 0, allowedModels: ['kling', 'seedance'] as const } }));
  expect((screen.getByRole('option', { name: /Premium with sound/ }) as HTMLOptionElement).disabled).toBe(false);
  expect(screen.queryByText(dictionaries.en['generation.freeModelHint'], { exact: false })).toBeNull();
});

it('tells Free users how many videos of each model they get', () => {
  render(createElement(CreateVideoPage, { projects, plan: { generationsLeft: 3, generationLimit: 3, usedPercent: 0, free: true, allowedModels: ['kling', 'seedance'] as const } }));
  expect((screen.getByRole('option', { name: /Premium with sound/ }) as HTMLOptionElement).disabled).toBe(false);
  expect(screen.getByText(dictionaries.en['generation.freeModelHint'], { exact: false })).toBeTruthy();
});

it('shows one large idea field with the agreed hint, examples and one row of settings', () => {
  render(createElement(CreateVideoPage, { projects }));
  expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe(dictionaries.en['generation.ideaPlaceholder']);
  expect(dictionaries.ru['generation.ideaPlaceholder']).toBe('Опишите свою идею');
  expect(screen.getByRole('group', { name: dictionaries.en['generation.examplesLabel'] }).querySelectorAll('button')).toHaveLength(4);
  // Model, style and project (two writable projects): three small selects.
  expect(screen.getAllByRole('combobox')).toHaveLength(3);
  expect(screen.getByRole('button', { name: dictionaries.en['generation.createVideo'] })).toBeTruthy();
  expect(screen.getByText(dictionaries.en['generation.costOne'])).toBeTruthy();
  expect(screen.getByText(dictionaries.en['generation.previewEmpty'])).toBeTruthy();
});

it('hides the project picker when there is only one writable project', () => {
  render(createElement(CreateVideoPage, { projects: [projects[0]] }));
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
});

type FetchCall = [string, RequestInit];
function routedFetch(enqueue: () => Response, advance: () => Response = () => new Response(JSON.stringify({ status: 'running' }), { status: 202 })) {
  return vi.fn(async (url: string) => (url === '/api/generate-video' ? enqueue() : advance()));
}
const enqueueBodies = (fetchMock: { mock: { calls: unknown[][] } }) => fetchMock.mock.calls
  .filter(call => (call as unknown as FetchCall)[0] === '/api/generate-video')
  .map(call => JSON.parse((call as unknown as FetchCall)[1].body as string));

function submit(text = prompt) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
}

it('enqueues the job and shows its progress in the preview on 202', async () => {
  const fetchMock = routedFetch(() => new Response(JSON.stringify({ jobId: 'job-1', status: 'queued', reused: false }), { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  render(createElement(CreateVideoPage, { projects }));
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'seedance' } });
  submit();
  expect(await screen.findByText(/% done/)).toBeTruthy();
  expect(screen.getByRole('link', { name: dictionaries.en['generation.openDetails'] }).getAttribute('href')).toBe('/generations/job-1');
  expect(enqueueBodies(fetchMock)[0]).toEqual({ prompt, model: 'seedance', projectId: projects[0].id, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/generations/job-1/advance', expect.objectContaining({ method: 'POST' })));
  expect(mocks.push).not.toHaveBeenCalled();
});

it('shows the finished video in the preview when the job completes', async () => {
  mocks.preview.mockResolvedValue({ status: 'completed', videoUrl: 'https://media.example/video.mp4' });
  vi.stubGlobal('fetch', routedFetch(
    () => new Response(JSON.stringify({ jobId: '33333333-3333-4333-8333-333333333333' }), { status: 202 }),
    () => new Response(JSON.stringify({ status: 'completed' }), { status: 200 }),
  ));
  render(createElement(CreateVideoPage, { projects }));
  submit();
  const video = await screen.findByLabelText(dictionaries.en['generation.videoLabel']);
  expect(video.getAttribute('src')).toBe('https://media.example/video.mp4');
  expect(mocks.preview).toHaveBeenCalledWith('33333333-3333-4333-8333-333333333333');
  expect(mocks.refresh).toHaveBeenCalled();
});

it('says so in the preview when the job fails', async () => {
  vi.stubGlobal('fetch', routedFetch(
    () => new Response(JSON.stringify({ jobId: 'job-f' }), { status: 202 }),
    () => new Response(JSON.stringify({ status: 'failed' }), { status: 200 }),
  ));
  render(createElement(CreateVideoPage, { projects }));
  submit();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(dictionaries.en['generation.previewFailed']);
  expect(screen.getByRole('button', { name: dictionaries.en['generation.tryAgain'] })).toBeTruthy();
  expect(mocks.preview).not.toHaveBeenCalled();
});

it('fills the idea field from an example without starting a paid video', async () => {
  const fetchMock = routedFetch(() => new Response(JSON.stringify({ jobId: 'job-e' }), { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  render(createElement(CreateVideoPage, { projects }));
  fireEvent.click(screen.getByRole('button', { name: dictionaries.en['generation.example.coffee'] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(dictionaries.en['generation.example.coffeePrompt']);
  expect(enqueueBodies(fetchMock)).toHaveLength(0);
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  await waitFor(() => expect(enqueueBodies(fetchMock)).toHaveLength(1));
  expect(enqueueBodies(fetchMock)[0].prompt).toBe(dictionaries.en['generation.example.coffeePrompt']);
});

it('adds the chosen style as a hint after the idea', async () => {
  const fetchMock = routedFetch(() => new Response(JSON.stringify({ jobId: 'job-s' }), { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  render(createElement(CreateVideoPage, { projects }));
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'cinematic' } });
  submit();
  await waitFor(() => expect(enqueueBodies(fetchMock)).toHaveLength(1));
  expect(enqueueBodies(fetchMock)[0].prompt).toBe(composePrompt(prompt, 'cinematic'));
  expect(enqueueBodies(fetchMock)[0].prompt.length).toBeLessThanOrEqual(2000);
  expect(ideaMaxLength + 2 + 'Commercial advertising style, clean bright look, product in focus.'.length).toBeLessThanOrEqual(2000);
});

it('estimates progress from elapsed time and never shows 100% before the job ends', () => {
  expect(estimatePercent(0, 'kling')).toBe(1);
  expect(estimatePercent(150_000, 'kling')).toBe(50);
  expect(estimatePercent(10 * 60_000, 'kling')).toBe(95);
});

it('lists recent videos and puts a past idea back into the field with its style', () => {
  const recent = [
    { id: '44444444-4444-4444-8444-444444444444', status: 'completed', dispatch_state: 'done', prompt: composePrompt('Barber shop opening day', 'ugc'), hasResult: true, created_at: '2026-12-10T10:00:00Z' },
    { id: '55555555-5555-4555-8555-555555555555', status: 'failed', dispatch_state: 'done', prompt: '', hasResult: false, created_at: '2026-12-09T10:00:00Z' },
  ];
  render(createElement(CreateVideoPage, { projects, recent }));
  expect(screen.getByRole('heading', { name: dictionaries.en['generation.recentTitle'] })).toBeTruthy();
  expect(screen.getByText('Barber shop opening day')).toBeTruthy();
  expect(screen.getByRole('link', { name: dictionaries.en['generation.openResult'] }).getAttribute('href')).toBe(`/generations/${recent[0].id}`);
  expect(screen.getAllByRole('button', { name: dictionaries.en['generation.reuse'] })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: dictionaries.en['generation.reuse'] }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Barber shop opening day');
  expect((screen.getAllByRole('combobox')[1] as HTMLSelectElement).value).toBe('ugc');
  expect(ideaFromPrompt('plain idea')).toEqual({ idea: 'plain idea', style: 'none' });
});

it('shows an empty history hint when there are no videos yet', () => {
  render(createElement(CreateVideoPage, { projects }));
  expect(screen.getByText(dictionaries.en['generation.recentEmpty'])).toBeTruthy();
});

it('reuses the requestId when the same request is retried and rotates it when the input changes', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'msg.generation.busy' }), { status: 429 }));
  vi.stubGlobal('fetch', fetchMock);
  render(createElement(CreateVideoPage, { projects }));
  const ids = async () => fetchMock.mock.calls.map(call => JSON.parse((call as unknown as [string, RequestInit])[1].body as string).requestId as string);
  submit();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await screen.findByRole('alert');
  submit();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await screen.findByRole('alert');
  submit(`${prompt}, wide shot`);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  const [first, second, third] = await ids();
  expect(second).toBe(first);
  expect(third).not.toBe(first);
  expect(mocks.push).not.toHaveBeenCalled();
});

it('shows a translated message for server errors and for unknown error text', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'msg.generation.modelUnavailable' }), { status: 400 })));
  render(createElement(CreateVideoPage, { projects }));
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(dictionaries.en['msg.generation.modelUnavailable']);
  cleanup();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'raw upstream text' }), { status: 500 })));
  render(createElement(CreateVideoPage, { projects }));
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(dictionaries.en['msg.generation.queueFailed']);
});

it('shows the network failure message when fetch rejects', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  render(createElement(CreateVideoPage, { projects }));
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(dictionaries.en['msg.generation.queueNetworkFailed']);
});

it('ignores a second submit while the first request is in flight', async () => {
  let resolve!: (value: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>(r => { resolve = r; }));
  vi.stubGlobal('fetch', fetchMock);
  render(createElement(CreateVideoPage, { projects }));
  submit();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  resolve(new Response(JSON.stringify({ jobId: 'job-2' }), { status: 202 }));
  expect((await screen.findByRole('link', { name: dictionaries.en['generation.openDetails'] })).getAttribute('href')).toBe('/generations/job-2');
});

it('defines the new generation keys in every locale', () => {
  const keys = ['msg.generation.modelUnavailable', 'msg.generation.noProject', 'generation.createTitle', 'generation.createSubtitle', 'generation.model', 'generation.modelPicker', 'generation.modelPaid', 'generation.freeModelHint', 'msg.generation.planModel', 'msg.generation.planModelLimit', 'generation.noModels', 'generation.videoUnavailable', 'generation.videoLabel', 'generation.promptCount', 'generation.ideaPlaceholder', 'generation.examplesLabel', 'generation.example.salon', 'generation.example.salonPrompt', 'generation.example.nails', 'generation.example.nailsPrompt', 'generation.example.coffee', 'generation.example.coffeePrompt', 'generation.example.fashion', 'generation.example.fashionPrompt', 'generation.style', 'generation.style.none', 'generation.style.cinematic', 'generation.style.ad', 'generation.style.ugc', 'generation.createVideo', 'generation.costOne', 'generation.previewEmpty', 'generation.previewProgress', 'generation.previewEstimate', 'generation.previewFailed', 'generation.openDetails', 'generation.recentTitle', 'generation.recentEmpty', 'generation.reuse'] as const;
  for (const locale of ['ru', 'en', 'kk'] as const) for (const key of keys) expect(dictionaries[locale][key]?.trim(), `${locale}:${key}`).toBeTruthy();
});

it('ignores a «create similar» link that does not name a generation', async () => {
  mocks.organizations.mockResolvedValue([{ id: 'organization', name: 'Studio', role: 'owner' }]);
  mocks.createClient.mockResolvedValue(queryClient([{ role: 'owner', projects: projects[0] }]));
  const page = await CreatePage({ searchParams: Promise.resolve({ from: 'not-a-job' }) });
  expect(page.props.reusePrompt).toBeUndefined();
});

it('prefills the idea and the style from the prompt of an earlier video', () => {
  render(createElement(CreateVideoPage, { projects, reusePrompt: composePrompt('Coffee shop morning', 'cinematic') }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Coffee shop morning');
});
