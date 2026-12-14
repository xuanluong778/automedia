/**
 * Veo / Gemini adapter — thin wrapper around existing veoService.
 * Does NOT own credit, BYOK key resolution, or Ultra Gmail path.
 * Never log apiKey / tokens.
 */

import {
  buildVeoInstance,
  extractVideoUriFromOperation,
  veoGetOperation,
  veoPredictLongRunning,
} from '../services/veoService.js';

export const PROVIDER_ID = 'veo';
export const PROVIDER_ALIASES = ['gemini', 'google-veo', 'google'];

function normalizeDurationSeconds(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : undefined;
}

export function clampVeoDurationSeconds(raw, { resolution, hasImage, hasRefs } = {}) {
  const res = String(resolution || '').trim().toLowerCase();
  const n = normalizeDurationSeconds(raw);
  if (hasRefs || hasImage || res === '1080p' || res === '4k') {
    return 8;
  }
  if (n === undefined) return undefined;
  if (n <= 4) return 4;
  if (n <= 6) return 6;
  return 8;
}

export function isEnabled() {
  return true;
}

/**
 * @returns {Promise<{ ok: boolean, provider: string, enabled: boolean, detail?: string }>}
 */
export async function healthCheck() {
  const hasEnvKey = Boolean(String(process.env.GEMINI_API_KEY || '').trim());
  return {
    ok: true,
    provider: PROVIDER_ID,
    enabled: true,
    detail: hasEnvKey ? 'system_key_configured' : 'system_key_optional_byok',
  };
}

/**
 * Start a Veo LRO. Caller supplies apiKey (BYOK or system) — never logged.
 * @param {{ apiKey: string, body?: object, proxyUrl?: string, model?: string }} ctx
 * @returns {Promise<{ jobId: string, operationName: string, provider: string }>}
 */
export async function generateVideo(ctx = {}) {
  const apiKey = String(ctx.apiKey || '').trim();
  if (!apiKey) {
    const err = new Error('Thiếu Gemini API key cho provider Veo.');
    err.status = 503;
    err.code = 'NO_GEMINI_KEY';
    throw err;
  }

  const body = ctx.body && typeof ctx.body === 'object' ? ctx.body : {};
  const {
    model = 'veo-3.1-generate-preview',
    aspectRatio,
    resolution,
    durationSeconds: durationSecondsRaw,
    personGeneration,
    ...rest
  } = body;

  const instance = buildVeoInstance(rest);
  const parameters = {};
  if (aspectRatio) parameters.aspectRatio = aspectRatio;
  if (resolution) parameters.resolution = resolution;

  const useRefs = Boolean(instance?.referenceImages?.length);
  const useStartImage = Boolean(instance?.image);
  const clampedDuration = clampVeoDurationSeconds(durationSecondsRaw, {
    resolution,
    hasImage: useStartImage,
    hasRefs: useRefs,
  });
  if (clampedDuration !== undefined) {
    parameters.durationSeconds = clampedDuration;
  }

  if (personGeneration) {
    parameters.personGeneration = personGeneration;
  } else if (typeof rest?.mode === 'string' && (rest.mode === 'image' || rest.mode === 'ingredients')) {
    parameters.personGeneration = 'allow_adult';
  }

  const operationName = await veoPredictLongRunning(apiKey, model, instance, parameters, {
    proxyUrl: ctx.proxyUrl || '',
  });

  return {
    jobId: operationName,
    operationName,
    provider: PROVIDER_ID,
  };
}

/**
 * @param {{ apiKey: string, jobId?: string, operationName?: string, proxyUrl?: string }} ctx
 */
export async function getStatus(ctx = {}) {
  const apiKey = String(ctx.apiKey || '').trim();
  const operationName = String(ctx.jobId || ctx.operationName || '').trim();
  if (!apiKey) {
    const err = new Error('Thiếu Gemini API key khi poll Veo.');
    err.status = 503;
    err.code = 'NO_GEMINI_KEY';
    throw err;
  }
  if (!operationName) {
    const err = new Error('Thiếu operation/jobId.');
    err.status = 400;
    err.code = 'MISSING_JOB_ID';
    throw err;
  }

  const raw = await veoGetOperation(apiKey, operationName, { proxyUrl: ctx.proxyUrl || '' });
  const done = Boolean(raw?.done);
  const err = raw?.error || raw?.response?.error;
  const videoUri = done && !err ? extractVideoUriFromOperation(raw) : null;

  return {
    provider: PROVIDER_ID,
    jobId: operationName,
    done,
    status: done ? (err ? 'failed' : 'succeeded') : 'running',
    videoUri,
    error: err ? (typeof err === 'string' ? err : JSON.stringify(err)) : null,
    raw,
  };
}

/** Google Veo LRO has no first-class cancel in current AutoMedia path. */
export async function cancelJob(_ctx = {}) {
  return {
    ok: false,
    cancelled: false,
    provider: PROVIDER_ID,
    reason: 'veo_lro_no_server_cancel',
  };
}

export default {
  id: PROVIDER_ID,
  aliases: PROVIDER_ALIASES,
  isEnabled,
  healthCheck,
  generateVideo,
  getStatus,
  cancelJob,
};
