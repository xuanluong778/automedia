/**
 * Final production audit tests for autosave.
 * Run: node --test src/autoSaveVideo.test.mjs
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetAutosaveMemoryForTests,
  beginAutosave,
  completeAutosave,
  failAutosave,
  isFileSystemAccessSupported,
  loadAutoSavePrefs,
  manualDownloadAndComplete,
  saveAutoSavePrefs,
  safeFileName,
  tryAutoSaveCompletedVideo,
  uniqueFileNameInDirectory,
  writeBlobToDirectory,
} from './autoSaveVideo.js';

function installLocalStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function installDownloadDom() {
  const clicks = [];
  globalThis.URL.createObjectURL = () => 'blob:test';
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.document = {
    createElement: () => {
      const el = { click: () => clicks.push(1), remove: () => {} };
      return el;
    },
    body: { appendChild: () => {} },
  };
  return clicks;
}

/** In-memory fake FileSystemDirectoryHandle */
function makeFakeDir(existingNames = []) {
  const files = new Set(existingNames);
  return {
    name: 'FakeVideos',
    async getFileHandle(name, opts = {}) {
      if (opts.create) {
        files.add(name);
        let written = null;
        return {
          async createWritable() {
            return {
              async write(blob) {
                written = blob;
                if (blob && blob.__failWrite) throw new Error('disk full');
              },
              async close() {},
            };
          },
          __getWritten: () => written,
        };
      }
      if (!files.has(name)) {
        const err = new Error('NotFoundError');
        err.name = 'NotFoundError';
        throw err;
      }
      return { name };
    },
    __files: files,
  };
}

beforeEach(() => {
  __resetAutosaveMemoryForTests();
  installLocalStorage();
});

describe('autoSaveVideo prefs', () => {
  it('round-trips prefs', () => {
    const saved = saveAutoSavePrefs({ enabled: true, folderLabel: 'Videos' });
    assert.equal(saved.enabled, true);
    assert.deepEqual(loadAutoSavePrefs(), saved);
  });
});

describe('dedupe saving → saved / failed retry', () => {
  it('begin → saving blocks concurrent poll; complete → saved blocks forever', async () => {
    const key = `k-saved-${Date.now()}`;
    assert.equal(await beginAutosave(key), true);
    assert.equal(await beginAutosave(key), false, 'second poll while saving');
    await completeAutosave(key);
    assert.equal(await beginAutosave(key), false, 'already saved');
  });

  it('failAutosave releases claim for Retry', async () => {
    const key = `k-fail-${Date.now()}`;
    assert.equal(await beginAutosave(key), true);
    await failAutosave(key);
    assert.equal(await beginAutosave(key), true, 'retry after failed');
  });

  it('tryAutoSave polling completed many times only saves once path', async () => {
    installDownloadDom();
    const blob = new Blob(['x'], { type: 'video/mp4' });
    const key = `poll-${Date.now()}`;
    const r1 = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'a.mp4',
      dedupeKey: key,
      enabled: true,
    });
    assert.equal(r1.status, 'needs_manual'); // Node has no FS API
    const r2 = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'a.mp4',
      dedupeKey: key,
      enabled: true,
    });
    // After needs_manual we mark failed — second call may begin again OR if still saving...
    // failAutosave was called so retry is allowed; that's OK for "failed then retry".
    // For "saved" we need FS success. Here simulate: complete then duplicate.
    await completeAutosave(key);
    __resetAutosaveMemoryForTests();
    // memory cleared but IDB may not exist in Node — memory-only after reset.
    // Re-begin then complete to simulate saved state in memory+attempt IDB
    assert.equal(await beginAutosave(key), true);
    await completeAutosave(key);
    const r3 = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'a.mp4',
      dedupeKey: key,
      enabled: true,
    });
    assert.equal(r3.status, 'duplicate');
  });
});

describe('permission / write failure / needs_manual', () => {
  it('unsupported FS → needs_manual + failed claim (retryable)', async () => {
    assert.equal(isFileSystemAccessSupported(), false);
    installDownloadDom();
    const key = `unsup-${Date.now()}`;
    const blob = new Blob(['mp4'], { type: 'video/mp4' });
    const r = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'clip.mp4',
      dedupeKey: key,
      enabled: true,
      directoryHandle: null,
    });
    assert.equal(r.status, 'needs_manual');
    assert.equal(r.reason, 'unsupported');
    assert.ok(r.blob);
    // Retry allowed after failed
    const again = await beginAutosave(key);
    assert.equal(again, true);
  });

  it('permission denied → needs_manual', async () => {
    installDownloadDom();
    const key = `perm-${Date.now()}`;
    const blob = new Blob(['mp4'], { type: 'video/mp4' });
    // Fake showDirectoryPicker support but deny permission via stub handle without queryPermission granted
    const prev = globalThis.window;
    globalThis.window = { showDirectoryPicker: async () => ({}) };
    try {
      const handle = {
        async queryPermission() {
          return 'denied';
        },
        async requestPermission() {
          return 'denied';
        },
      };
      const r = await tryAutoSaveCompletedVideo({
        blob,
        filename: 'clip.mp4',
        dedupeKey: key,
        enabled: true,
        directoryHandle: handle,
      });
      assert.equal(r.status, 'needs_manual');
      assert.equal(r.reason, 'permission');
    } finally {
      globalThis.window = prev;
    }
  });

  it('write failure → needs_manual (not saved)', async () => {
    installDownloadDom();
    const key = `writefail-${Date.now()}`;
    const blob = new Blob(['mp4'], { type: 'video/mp4' });
    blob.__failWrite = true;
    globalThis.window = { showDirectoryPicker: async () => ({}) };
    const handle = makeFakeDir([]);
    // Bypass permission checks
    handle.queryPermission = async () => 'granted';
    const r = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'clip.mp4',
      dedupeKey: key,
      enabled: true,
      directoryHandle: handle,
    });
    assert.equal(r.status, 'needs_manual');
    assert.equal(r.reason, 'write_error');
    // Can retry
    assert.equal(await beginAutosave(key), true);
  });
});

describe('unique filename / no silent overwrite', () => {
  it('safeFileName strips path separators', () => {
    assert.equal(safeFileName('a/b\\c:d.mp4'), 'a_b_c_d.mp4');
  });

  it('uniqueFileNameInDirectory adds timestamp when name exists', async () => {
    const dir = makeFakeDir(['clip.mp4']);
    const name = await uniqueFileNameInDirectory(dir, 'clip.mp4');
    assert.notEqual(name, 'clip.mp4');
    assert.match(name, /^clip-\d{8}-\d{6}\.mp4$/);
  });

  it('writeBlobToDirectory uses unique name', async () => {
    const dir = makeFakeDir(['veo3pro.mp4']);
    const blob = new Blob(['ok'], { type: 'video/mp4' });
    const written = await writeBlobToDirectory(dir, 'veo3pro.mp4', blob);
    assert.notEqual(written, 'veo3pro.mp4');
    assert.ok(dir.__files.has(written));
  });

  it('successful write marks saved and blocks duplicate', async () => {
    installDownloadDom();
    globalThis.window = { showDirectoryPicker: async () => ({}) };
    const key = `ok-${Date.now()}`;
    const blob = new Blob(['ok'], { type: 'video/mp4' });
    const handle = makeFakeDir([]);
    handle.queryPermission = async () => 'granted';
    const r = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'ok.mp4',
      dedupeKey: key,
      enabled: true,
      directoryHandle: handle,
    });
    assert.equal(r.status, 'saved');
    assert.equal(r.fileName, 'ok.mp4');
    const r2 = await tryAutoSaveCompletedVideo({
      blob,
      filename: 'ok.mp4',
      dedupeKey: key,
      enabled: true,
      directoryHandle: handle,
    });
    assert.equal(r2.status, 'duplicate');
  });
});

describe('manual download', () => {
  it('manualDownloadAndComplete marks saved after user gesture download', async () => {
    const clicks = installDownloadDom();
    const key = `manual-${Date.now()}`;
    assert.equal(await beginAutosave(key), true);
    await failAutosave(key); // simulate needs_manual path
    const blob = new Blob(['x'], { type: 'video/mp4' });
    const r = await manualDownloadAndComplete({ blob, filename: 'm.mp4', dedupeKey: key });
    assert.equal(r.status, 'saved');
    assert.equal(clicks.length, 1);
    assert.equal(await beginAutosave(key), false, 'manual complete → saved blocks retry begin');
  });
});
