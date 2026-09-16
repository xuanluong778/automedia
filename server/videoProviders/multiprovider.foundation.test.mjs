/**
 * Multi-provider foundation regression — no network, no Redis required.
 * Run: node --test server/videoProviders/multiprovider.foundation.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  listProviders,
  normalizeProviderId,
  resolveProviderId,
  isWanJobId,
  healthCheck,
  getProvider,
  veo,
  wan,
} from './index.js';

describe('AUTOMEDIA_MULTIPROVIDER_FOUNDATION', () => {
  it('registers veo + wan', () => {
    const ids = listProviders().map((p) => p.id).sort();
    assert.deepEqual(ids, ['veo', 'wan']);
  });

  it('aliases map to canonical ids', () => {
    assert.equal(normalizeProviderId('gemini'), 'veo');
    assert.equal(normalizeProviderId('wan-selfhost'), 'wan');
    assert.equal(normalizeProviderId('WAN_SELFHOST'), 'wan');
  });

  it('default resolve is veo when unset', () => {
    const prev = process.env.VIDEO_PROVIDER_DEFAULT;
    const wanFlag = process.env.WAN_SELFHOST_ENABLED;
    delete process.env.VIDEO_PROVIDER_DEFAULT;
    delete process.env.WAN_SELFHOST_ENABLED;
    delete process.env.VIDEO_PROVIDER_WAN;
    try {
      assert.equal(resolveProviderId({ body: {}, query: {}, headers: {} }), 'veo');
      assert.equal(resolveProviderId({ body: { provider: 'gemini' }, query: {}, headers: {} }), 'veo');
    } finally {
      if (prev !== undefined) process.env.VIDEO_PROVIDER_DEFAULT = prev;
      else delete process.env.VIDEO_PROVIDER_DEFAULT;
      if (wanFlag !== undefined) process.env.WAN_SELFHOST_ENABLED = wanFlag;
    }
  });

  it('wan stays disabled by default and does not become default', () => {
    const prev = process.env.WAN_SELFHOST_ENABLED;
    delete process.env.WAN_SELFHOST_ENABLED;
    delete process.env.VIDEO_PROVIDER_WAN;
    try {
      assert.equal(wan.isEnabled(), false);
      assert.equal(resolveProviderId({ body: { provider: 'wan' }, query: {}, headers: {} }), 'veo');
    } finally {
      if (prev !== undefined) process.env.WAN_SELFHOST_ENABLED = prev;
    }
  });

  it('wan job id detection', () => {
    assert.equal(isWanJobId('wan:abc'), true);
    assert.equal(isWanJobId('models/veo-3.1/operations/x'), false);
  });

  it('veo adapter exports required methods', () => {
    for (const fn of ['generateVideo', 'getStatus', 'cancelJob', 'healthCheck', 'isEnabled']) {
      assert.equal(typeof veo[fn], 'function');
    }
  });

  it('wan adapter exports required methods', () => {
    for (const fn of ['generateVideo', 'getStatus', 'cancelJob', 'healthCheck', 'isEnabled']) {
      assert.equal(typeof wan[fn], 'function');
    }
  });

  it('healthCheck returns both providers', async () => {
    const h = await healthCheck();
    assert.equal(h.ok, true);
    assert.ok(h.providers.veo);
    assert.ok(h.providers.wan);
    assert.equal(h.providers.veo.enabled, true);
    assert.equal(h.providers.wan.enabled, wan.isEnabled());
  });

  it('wan generateVideo refuses when disabled', async () => {
    const prev = process.env.WAN_SELFHOST_ENABLED;
    delete process.env.WAN_SELFHOST_ENABLED;
    delete process.env.VIDEO_PROVIDER_WAN;
    try {
      await assert.rejects(() => wan.generateVideo({ body: { prompt: 'hi' } }), (err) => {
        assert.equal(err.code, 'WAN_DISABLED');
        return true;
      });
    } finally {
      if (prev !== undefined) process.env.WAN_SELFHOST_ENABLED = prev;
    }
  });

  it('getProvider returns adapters', () => {
    assert.equal(getProvider('veo').PROVIDER_ID, 'veo');
    assert.equal(getProvider('wan-selfhost').PROVIDER_ID, 'wan');
  });

  it('veo cancel is soft no-op', async () => {
    const r = await veo.cancelJob({});
    assert.equal(r.ok, false);
    assert.equal(r.cancelled, false);
  });
});
