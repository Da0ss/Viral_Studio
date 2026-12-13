// Client-safe catalogue shared by the create page and the generate-video route.
// The route validates against this exact list; unknown ids are rejected, never mapped.
// `priced` mirrors the server-side catalog: only priced models can be enqueued. The authoritative
// cost and enabled flag live in private.generation_models.
// LTX and MiniMax were retired on 2026-12-13 (migration 20261213180000): only Kling and Seedance remain.
export const videoModels = [
  { id: 'kling', name: 'Kling Video (Kuaishou)', badge: 'Pro', cost: '~$0.70', costUsd: 0.7, priced: true },
  { id: 'seedance', name: 'Seedance 2.0 (ByteDance)', badge: 'Studio + Audio', cost: '~$1.60', costUsd: 1.6, priced: true },
] as const;

export type VideoModelId = (typeof videoModels)[number]['id'];
export const videoModelIds = videoModels.map((model) => model.id) as [VideoModelId, ...VideoModelId[]];
// Names of retired models, so that older generations still show which model made them.
export const retiredVideoModelNames: Readonly<Record<string, string>> = {
  ltx: 'LTX-Video (Lightricks)',
  'Lightricks/LTX-Video-0.9.7-distilled': 'LTX-Video (Lightricks)',
  minimax: 'MiniMax Video-01',
};
export const videoPromptLimits = { min: 10, max: 2000 } as const;
