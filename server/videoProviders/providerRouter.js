/**
 * Multi-provider video router.
 * Default provider is always Veo — Wan is opt-in via body/header/env only when enabled.
 */

import * as veo from './veo.js';
import * as wan from './wan.js';

/** @type {Record<string, object>} */
const REGISTRY = {
  [veo.PROVIDER_ID]: veo,
  [wan.PROVIDER_ID]: wan,
};

const ALIAS_TO_ID = new Map();
for (const p of Object.values(REGISTRY)) {
  const id = p.PROVIDER_ID || p.id;
  ALIAS_TO_ID.set(id, id);
  for (const a of p.PROVIDER_ALIASES || p.aliases || []) ALIAS_TO_ID.set(String(a).toLowerCase(), id);
}

export function listProviders() {
  return Object.values(REGISTRY).map((p) => {
    const id = p.PROVIDER_ID || p.id;
    return {
      id,
      aliases: p.PROVIDER_ALIASES || p.aliases || [],
      enabled: typeof p.isEnabled === 'function' ? p.isEnabled() : true,
    };
  });
}

export function getProvider(providerId) {
  const id = normalizeProviderId(providerId);
  return id ? REGISTRY[id] || null : null;
}

export function normalizeProviderId(raw) {
  const key = String(raw || '')
    .trim()
    .toLowerCase();
  if (!key) return null;
  return ALIAS_TO_ID.get(key) || null;
}

/**
 * Resolve provider for a request.
 * Priority: body.provider → query.provider → header x-video-provider → VIDEO_PROVIDER_DEFAULT → veo
 * Unknown ids fall back to veo (safe default — never accidentally select Wan).
 */
export function resolveProviderId(req) {
  const fromBody = req?.body?.provider;
  const fromQuery = req?.query?.provider;
  const fromHeader = req?.headers?.['x-video-provider'];
  const fromEnv = process.env.VIDEO_PROVIDER_DEFAULT;
  const raw = fromBody || fromQuery || fromHeader || fromEnv || 'veo';
  const id = normalizeProviderId(raw) || 'veo';

  // Wan must be explicitly enabled; otherwise force veo
  if (id === 'wan' && !wan.isEnabled()) return 'veo';
  return id;
}

export function isWanJobId(jobId) {
  return wan.isWanJobId(jobId);
}

export async function generateVideo(ctx = {}) {
  const id = normalizeProviderId(ctx.provider) || resolveProviderId(ctx.req) || 'veo';
  const provider = getProvider(id) || getProvider('veo');
  if (id === 'wan' && provider !== wan) {
    const err = new Error('Wan provider không khả dụng.');
    err.status = 501;
    err.code = 'WAN_UNAVAILABLE';
    throw err;
  }
  return provider.generateVideo(ctx);
}

export async function getStatus(ctx = {}) {
  const jobId = String(ctx.jobId || ctx.operationName || '').trim();
  if (isWanJobId(jobId)) return wan.getStatus(ctx);
  const id = normalizeProviderId(ctx.provider) || resolveProviderId(ctx.req) || 'veo';
  const provider = getProvider(id) || veo;
  return provider.getStatus(ctx);
}

export async function cancelJob(ctx = {}) {
  const jobId = String(ctx.jobId || ctx.operationName || '').trim();
  if (isWanJobId(jobId)) return wan.cancelJob(ctx);
  const id = normalizeProviderId(ctx.provider) || resolveProviderId(ctx.req) || 'veo';
  const provider = getProvider(id) || veo;
  return provider.cancelJob(ctx);
}

export async function healthCheck(providerId) {
  if (providerId) {
    const p = getProvider(providerId);
    if (!p) {
      return { ok: false, provider: String(providerId), enabled: false, detail: 'unknown_provider' };
    }
    return p.healthCheck();
  }
  const results = {};
  for (const p of Object.values(REGISTRY)) {
    const id = p.PROVIDER_ID || p.id;
    results[id] = await p.healthCheck();
  }
  return {
    ok: true,
    defaultProvider: normalizeProviderId(process.env.VIDEO_PROVIDER_DEFAULT) || 'veo',
    providers: results,
  };
}

export default {
  listProviders,
  getProvider,
  normalizeProviderId,
  resolveProviderId,
  isWanJobId,
  generateVideo,
  getStatus,
  cancelJob,
  healthCheck,
};
