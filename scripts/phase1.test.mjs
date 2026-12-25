import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase1-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function loadTsModule(relativePath, rewrites = {}) {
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
  let output = transpiled.outputText;
  for (const [pattern, replacement] of Object.entries(rewrites)) {
    output = output.replace(new RegExp(pattern, 'g'), replacement);
  }
  const baseName = relativePath.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs');
  const outPath = join(tempDir, baseName);
  writeFileSync(outPath, output, 'utf8');
  return require(outPath);
}

const validationMod = loadTsModule('src/features/auth/validation.ts');
const envMod = loadTsModule('src/lib/env.ts');
const errorsMod = loadTsModule('src/lib/errors.ts');
const profileApiMod = loadTsModule('src/features/auth/profileApi.ts', {
  'require\\("@/lib/errors"\\)': `require(${JSON.stringify(join(tempDir, 'src_lib_errors.cjs'))})`,
  'require\\("@/lib/supabase"\\)': '({ supabase: null })',
  'require\\("./validation"\\)': `require(${JSON.stringify(join(tempDir, 'src_features_auth_validation.cjs'))})`,
});

describe('Phase 1 profile validation', () => {
  it('normalizes and validates usernames (a-z, 0-9, _, 3-20 chars)', () => {
    assert.equal(validationMod.normalizeUsername('  Sahib_01  '), 'sahib_01');
    assert.equal(validationMod.validateUsername('sahib_01'), null);
    assert.equal(validationMod.validateUsername('abc'), null);
    assert.equal(validationMod.validateUsername('a'.repeat(20)), null);

    assert.ok(validationMod.validateUsername(''));
    assert.ok(validationMod.validateUsername('ab'));
    assert.ok(validationMod.validateUsername('a'.repeat(21)));
    assert.ok(validationMod.validateUsername('sahib-nx'));
    assert.ok(validationMod.validateUsername('sahib.nx'));
    assert.ok(validationMod.validateUsername('sahib nx'));
  });

  it('validates display names', () => {
    assert.equal(validationMod.validateDisplayName('Sahib'), null);
    assert.equal(validationMod.validateDisplayName('A'.repeat(50)), null);
    assert.ok(validationMod.validateDisplayName('   '));
    assert.ok(validationMod.validateDisplayName('A'.repeat(51)));
  });

  it('treats UPI ID as optional and checks basic format', () => {
    assert.equal(validationMod.normalizeUpiId('   '), null);
    assert.equal(validationMod.validateUpiId(''), null);
    assert.equal(validationMod.validateUpiId('sahib@okhdfcbank'), null);
    assert.equal(validationMod.validateUpiId('trek.user_1@ybl'), null);

    assert.ok(validationMod.validateUpiId('invalidupi'));
    assert.ok(validationMod.validateUpiId('a@b'));
    assert.ok(validationMod.validateUpiId('name @okaxis'));
  });
});

describe('Google auth env validation', () => {
  it('reports missing for blank or placeholder client IDs', () => {
    const prev = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
    try {
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = '';
      assert.equal(envMod.getGoogleAuthEnvStatus().status, 'missing');
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = 'your-web-client-id.apps.googleusercontent.com';
      assert.equal(envMod.getGoogleAuthEnvStatus().status, 'missing');
    } finally {
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = prev;
    }
  });

  it('reports configured for a real-looking web client ID', () => {
    const prev = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
    try {
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = '12345-abcde.apps.googleusercontent.com';
      assert.equal(envMod.getGoogleAuthEnvStatus().status, 'configured');
    } finally {
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = prev;
    }
  });
});

describe('Profile write error mapping', () => {
  it('maps Postgres unique violation 23505 to friendly 409 error', () => {
    const err = profileApiMod.mapProfileWriteError({ code: '23505' }, false);
    assert.equal(err.kind, 'http');
    assert.equal(err.status, 409);
    assert.equal(err.retryable, false);
    assert.match(err.userMessage, /already taken/i);
  });

  it('maps Postgres check violation 23514 to 400 error', () => {
    const err = profileApiMod.mapProfileWriteError({ code: '23514' }, false);
    assert.equal(err.kind, 'http');
    assert.equal(err.status, 400);
    assert.equal(err.retryable, false);
  });

  it('preserves offline classification', () => {
    const err = profileApiMod.mapProfileWriteError(new Error('failed'), true);
    assert.equal(err.kind, 'offline');
    assert.equal(err.retryable, false);
    assert.equal(errorsMod.shouldRetryRequest(0, err), false);
  });
});
