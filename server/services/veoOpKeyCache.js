/**
 * Persist Veo operation → API key mapping (encrypted) so status/download survive restarts.
 * Never returns key to clients — server-only.
 */
import { ensureCreditSchema, newId } from './credit/creditDb.js';
import { encryptString, decryptString } from './userApiKeysService.js';

const TTL_MS = 6 * 60 * 60 * 1000;

export function persistVeoOpKey(operationName, userId, apiKey, source) {
  if (!operationName || !userId || !apiKey) return;
  try {
    const db = ensureCreditSchema();
    const now = Date.now();
    const expires = new Date(now + TTL_MS).toISOString();
    const enc = encryptString(apiKey);
    db.prepare(
      `INSERT INTO veo_op_key_cache (operation_name, user_id, api_key_enc, source_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(operation_name) DO UPDATE SET
         user_id = excluded.user_id,
         api_key_enc = excluded.api_key_enc,
         source_json = excluded.source_json,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`,
    ).run(
      String(operationName),
      userId,
      enc,
      source ? JSON.stringify(source) : null,
      new Date(now).toISOString(),
      expires,
    );
    // prune
    db.prepare(`DELETE FROM veo_op_key_cache WHERE expires_at < ?`).run(new Date().toISOString());
  } catch (e) {
    console.warn('[veo-op-cache] persist failed', e?.message || e);
  }
}

export function loadVeoOpKey(operationName, userId) {
  try {
    const db = ensureCreditSchema();
    const row = db
      .prepare(`SELECT * FROM veo_op_key_cache WHERE operation_name = ? AND user_id = ?`)
      .get(String(operationName), userId);
    if (!row) return null;
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
      db.prepare(`DELETE FROM veo_op_key_cache WHERE operation_name = ?`).run(String(operationName));
      return null;
    }
    const apiKey = decryptString(row.api_key_enc);
    return {
      userId: row.user_id,
      apiKey,
      usedSource: row.source_json ? JSON.parse(row.source_json) : null,
    };
  } catch {
    return null;
  }
}

void newId;
