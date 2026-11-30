import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasTrustedOrigin } from '@/lib/request-origin';

export const maxDuration = 300;

const reply = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
const upstreamFail = () => reply('Сервис генерации вернул ошибку', 502);

interface ModelConfig {
  endpoint: string;
  preparePayload: (prompt: string) => Record<string, any>;
}

// Реестр моделей: от бюджетных до супер-флагманов
const MODEL_REGISTRY: Record<string, ModelConfig> = {
  // 1. Ультрабыстрый черновик (~$0.02)
  'ltx': {
    endpoint: 'fal-ai/ltx-video',
    preparePayload: (prompt) => ({
      prompt,
      negative_prompt: 'low quality, blurry, deformed, distorted',
    }),
  },
  // 2. Детализированная геометрия (~$0.40)
  'wan': {
    endpoint: 'fal-ai/wan-t2v',
    preparePayload: (prompt) => ({
      prompt,
      resolution: '720p',
      aspect_ratio: '16:9',
    }),
  },
  // 3. Кинематографичный свет от Tencent (~$0.30)
  'hunyuan': {
    endpoint: 'fal-ai/hunyuan-video',
    preparePayload: (prompt) => ({
      prompt,
      resolution: '720p',
      aspect_ratio: '16:9',
    }),
  },
  // 4. Фотореализм людей и органики (~$0.50)
  'minimax': {
    endpoint: 'fal-ai/minimax/video-01',
    preparePayload: (prompt) => ({
      prompt,
    }),
  },
  // 5. Консистентность персонажей и физика (~$0.60)
  'kling': {
    endpoint: 'fal-ai/kling-video/v3/standard/text-to-video',
    preparePayload: (prompt) => ({
      prompt,
      duration: '5',
      aspect_ratio: '16:9',
    }),
  },
  // 6. Тяжелый флагман с нативным звуком (~$1.20)
  'seedance': {
    endpoint: 'bytedance/seedance-2.0/text-to-video',
    preparePayload: (prompt) => ({
      prompt,
      duration: 5,
      resolution: '720p',
      generate_audio: true, // Включение встроенного саундтрека
    }),
  },
};

function resolveModelConfig(modelName: string): ModelConfig {
  const lower = modelName.toLowerCase();
  if (lower.includes('seedance')) return MODEL_REGISTRY['seedance'];
  if (lower.includes('kling')) return MODEL_REGISTRY['kling'];
  if (lower.includes('minimax') || lower.includes('hailuo')) return MODEL_REGISTRY['minimax'];
  if (lower.includes('wan')) return MODEL_REGISTRY['wan'];
  if (lower.includes('hunyuan')) return MODEL_REGISTRY['hunyuan'];
  return MODEL_REGISTRY['ltx'];
}

export async function POST(req: Request) {
  if (process.env.GENERATION_ENABLED !== 'true') return reply('msg.generation.disabled', 503);
  if (!hasTrustedOrigin(req)) return reply('msg.common.forbidden', 403);
  const contentType = req.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) return reply('msg.upload.metadataExpected', 415);

  try {
    const supabase = await createClient({ requestTimeoutMs: 20_000 });
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return reply('msg.auth.signInAgain', 401);

    let body: { prompt?: unknown; model?: unknown };
    try {
      body = await req.json();
    } catch {
      return reply('msg.common.badRequest', 400);
    }
    const prompt = body?.prompt;
    const model = typeof body?.model === 'string' ? body.model : 'LTX-Video';

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
      return reply('Промпт должен содержать от 3 символов', 400);
    }

    const apiKey = process.env.FAL_KEY?.trim();
    if (!apiKey) return reply('Сервис генерации не настроен', 500);

    const config = resolveModelConfig(model);
    const auth = { Authorization: `Key ${apiKey}` };
    const signal = req.signal;

    // 1. Постановка в очередь
    const submitRes = await fetch(`https://queue.fal.run/${config.endpoint}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(config.preparePayload(prompt.trim())),
      signal,
    });
    if (!submitRes.ok) {
      console.error('[generate-video] submit status', submitRes.status);
      return upstreamFail();
    }
    const submitData = await submitRes.json();
    const requestId = submitData?.request_id;
    const statusUrl = submitData?.status_url || `https://queue.fal.run/${config.endpoint}/requests/${requestId}/status`;
    const responseUrl = submitData?.response_url || `https://queue.fal.run/${config.endpoint}/requests/${requestId}`;

    // 2. Пуллинг статуса (до 3 минут)
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      if (signal.aborted) return reply('Запрос отменён', 499);

      const statusRes = await fetch(statusUrl, { headers: auth, signal });
      if (!statusRes.ok) {
        console.error('[generate-video] status code', statusRes.status);
        return upstreamFail();
      }
      const statusData = await statusRes.json();

      if (statusData?.status === 'COMPLETED') {
        const resultRes = await fetch(responseUrl, { headers: auth, signal });
        if (!resultRes.ok) {
          console.error('[generate-video] result status', resultRes.status);
          return upstreamFail();
        }
        const resultData = await resultRes.json();
        const videoUrl =
          resultData?.video?.url ||
          resultData?.videos?.[0]?.url ||
          resultData?.payload?.video?.url;
        if (typeof videoUrl === 'string' && videoUrl) {
          return NextResponse.json({ videoUrl, model, prompt: prompt.trim() }, { headers: { 'Cache-Control': 'no-store' } });
        }
        return upstreamFail();
      }

      if (statusData?.status === 'FAILED') return reply('Ошибка вычислений при генерации видео', 500);
    }

    return reply('Таймаут генерации (превышено 3 минуты)', 504);
  } catch {
    console.error('[generate-video] unexpected failure');
    return reply('Внутренний сбой сервера', 500);
  }
}
