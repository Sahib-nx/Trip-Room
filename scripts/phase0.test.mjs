import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

// Compile only the pure Phase 0 library modules to CommonJS in a temp dir
// so tests execute the real TypeScript source with zero extra test dependencies.
const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase0-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function loadTsModule(relativePath) {
  const fullPath = resolve(process.cwd(), relativePath);
  const source = readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
    fileName: fullPath,
  });
  const baseName = relativePath.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs');
  const outPath = join(tempDir, baseName);
  // Rewrite relative './errors' imports to the compiled temp filename if present.
  const rewritten = transpiled.outputText.replace(
    /require\("\.\/errors"\)/g,
    `require(${JSON.stringify(join(tempDir, 'src_lib_errors.cjs'))})`
  );
  writeFileSync(outPath, rewritten, 'utf8');
  return require(outPath);
}

const errorsMod = loadTsModule('src/lib/errors.ts');
const fetchMod = loadTsModule('src/lib/fetchWithTimeout.ts');
const envMod = loadTsModule('src/lib/env.ts');

describe('normalizeError & shouldRetryRequest', () => {
  it('classifies offline errors and never retries them', () => {
    const err = errorsMod.normalizeError(new Error('boom'), { isOffline: true });
    assert.equal(err.kind, 'offline');
    assert.equal(err.retryable, false);
    assert.equal(errorsMod.shouldRetryRequest(0, err), false);
  });

  it('classifies AbortError as aborted and never retries', () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const err = errorsMod.normalizeError(abortErr);
    assert.equal(err.kind, 'aborted');
    assert.equal(err.retryable, false);
    assert.equal(errorsMod.shouldRetryRequest(0, abortErr), false);
  });

  it('never retries HTTP 4xx errors', () => {
    for (const status of [400, 401, 403, 404, 422]) {
      const err = errorsMod.normalizeError({ status });
      assert.equal(err.kind, 'http');
      assert.equal(err.status, status);
      assert.equal(errorsMod.shouldRetryRequest(0, { status }), false);
    }
  });

  it('retries transient 5xx and network errors at most once for idempotent requests', () => {
    assert.equal(errorsMod.shouldRetryRequest(0, { status: 503 }), true);
    assert.equal(errorsMod.shouldRetryRequest(1, { status: 503 }), false);

    const netErr = new TypeError('Network request failed');
    assert.equal(errorsMod.shouldRetryRequest(0, netErr), true);
    assert.equal(errorsMod.shouldRetryRequest(1, netErr), false);
  });

  it('never auto-retries non-idempotent creates even on transient 5xx/timeout/network errors', () => {
    assert.equal(
      errorsMod.shouldRetryRequest(0, { status: 503 }, { isIdempotent: false }),
      false
    );
    assert.equal(
      errorsMod.shouldRetryRequest(0, new TypeError('Network request failed'), {
        isIdempotent: false,
      }),
      false
    );
    const timeoutErr = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    assert.equal(
      errorsMod.shouldRetryRequest(0, timeoutErr, { isIdempotent: false }),
      false
    );
  });
});

describe('fetchWithTimeout', () => {
  it('defines default 10s timeout and longer upload/download timeouts', () => {
    assert.equal(fetchMod.DEFAULT_REQUEST_TIMEOUT_MS, 10_000);
    assert.ok(fetchMod.UPLOAD_TIMEOUT_MS > fetchMod.DEFAULT_REQUEST_TIMEOUT_MS);
    assert.ok(fetchMod.DOWNLOAD_TIMEOUT_MS > fetchMod.DEFAULT_REQUEST_TIMEOUT_MS);
  });

  it('fails fast when offline without calling fetch', async () => {
    let called = false;
    await assert.rejects(
      () =>
        fetchMod.fetchWithTimeout(
          'https://example.com',
          {},
          {
            isOffline: () => true,
            fetchImpl: async () => {
              called = true;
              return new Response('ok');
            },
          }
        ),
      (err) => err.kind === 'offline'
    );
    assert.equal(called, false);
  });

  it('aborts immediately if caller signal is already aborted', async () => {
    const caller = new AbortController();
    caller.abort();
    let called = false;
    await assert.rejects(
      () =>
        fetchMod.fetchWithTimeout(
          'https://example.com',
          { signal: caller.signal },
          {
            fetchImpl: async () => {
              called = true;
              return new Response('ok');
            },
          }
        ),
      (err) => err.kind === 'aborted'
    );
    assert.equal(called, false);
  });

  it('cancels mid-flight with kind=aborted when caller signal aborts', async () => {
    const caller = new AbortController();
    let listenerRemoved = false;
    const origRemove = caller.signal.removeEventListener.bind(caller.signal);
    caller.signal.removeEventListener = (...args) => {
      listenerRemoved = true;
      return origRemove(...args);
    };

    const promise = fetchMod.fetchWithTimeout(
      'https://example.com',
      { signal: caller.signal },
      {
        timeoutMs: 5000,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            });
          }),
      }
    );

    setTimeout(() => caller.abort(), 15);
    await assert.rejects(promise, (err) => err.kind === 'aborted' && err.retryable === false);
    assert.equal(listenerRemoved, true);
  });

  it('cancels with kind=timeout when request exceeds timeoutMs', async () => {
    let signalAborted = false;
    await assert.rejects(
      () =>
        fetchMod.fetchWithTimeout(
          'https://example.com',
          {},
          {
            timeoutMs: 25,
            fetchImpl: (_url, init) =>
              new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => {
                  signalAborted = true;
                  reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                });
              }),
          }
        ),
      (err) => err.kind === 'timeout' && err.retryable === true
    );
    assert.equal(signalAborted, true);
  });
});

describe('getSupabaseEnvStatus', () => {
  it('reports missing when env vars are blank', () => {
    const prevUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    try {
      process.env.EXPO_PUBLIC_SUPABASE_URL = '';
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = '';
      const result = envMod.getSupabaseEnvStatus();
      assert.equal(result.status, 'missing');
      assert.equal(result.missingKeys.length, 2);
    } finally {
      process.env.EXPO_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
    }
  });

  it('rejects secret/service-role keys', () => {
    const prevUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    try {
      process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_secret_should_never_be_here';
      const result = envMod.getSupabaseEnvStatus();
      assert.equal(result.status, 'invalid');
      assert.match(result.message, /secret/i);
    } finally {
      process.env.EXPO_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
    }
  });

  it('returns configured for valid URL and publishable key', () => {
    const prevUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    try {
      process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_123456';
      const result = envMod.getSupabaseEnvStatus();
      assert.equal(result.status, 'configured');
    } finally {
      process.env.EXPO_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevKey;
    }
  });
});
