import { buildUserKeyHeaders } from './userKeys.js';

const API = '/api';
const cred = { credentials: 'include' };

async function readJsonSafe(response) {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { error: raw };
  }
}

/**
 * Concat clips + optional voice mux on the server.
 * @param {{ clips: Array<{uri:string}|string>, voiceCode?: string, narration?: string }} body
 */
export async function finalizeTextVideo(body, options = {}) {
  const r = await fetch(`${API}/text-video/finalize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...buildUserKeyHeaders() },
    ...cred,
    signal: options.signal,
    body: JSON.stringify(body),
  });
  const data = await readJsonSafe(r);
  if (!r.ok) throw new Error(data.error || 'Ghép video thất bại');
  return data;
}
