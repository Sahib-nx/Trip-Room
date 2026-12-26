import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase2-tests-'));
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
  writeFileSync(outPath, transpiled.outputText, 'utf8');
  return require(outPath);
}

const val = loadTsModule('src/features/trips/validation.ts');

describe('Phase 2 trip & invite validation', () => {
  it('validates trip names', () => {
    assert.equal(val.validateTripName('Kedarkantha Trek'), null);
    assert.ok(val.validateTripName('   '));
    assert.ok(val.validateTripName('A'.repeat(81)));
  });

  it('validates ISO dates and ranges', () => {
    assert.equal(val.validateTripDateRange('2027-01-10', '2027-01-15'), null);
    assert.equal(val.validateTripDateRange('2027-01-10', '2027-01-10'), null);
    assert.ok(val.validateTripDateRange('2027-01-15', '2027-01-10'));
    assert.ok(val.validateTripDate('2027-02-30', 'Start date'));
    assert.ok(val.validateTripDate('10-01-2027', 'Start date'));
  });

  it('normalizes, formats, and validates 8-character short invite codes', () => {
    assert.equal(val.normalizeInviteCode('abcd-efgh'), 'ABCDEFGH');
    assert.equal(val.formatInviteCode('ABCDEFGH'), 'ABCD-EFGH');
    assert.equal(val.validateInviteCode('abcd-efgh'), null);
    assert.ok(val.validateInviteCode('ABCD'));
    assert.ok(val.validateInviteCode('0O1I2345'));
  });

  it('restricts invite expiry options strictly to 24 hours and 7 days (no Never)', () => {
    assert.deepEqual(
      val.INVITE_EXPIRY_OPTIONS.map((o) => o.hours),
      [24, 168]
    );
  });

  it('builds share text containing link, formatted code, and APK download URL', () => {
    const msg = val.buildInviteShareMessage({
      tripName: 'Valley of Flowers',
      token: 'abc123',
      shortCode: 'ABCD2345',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    assert.match(msg, /triproom:\/\/invite\/abc123/);
    assert.match(msg, /ABCD-2345/);
    assert.match(msg, /releases\/latest/);
  });

  it('formats dates cleanly without UTC timezone shifts', () => {
    assert.equal(val.formatIsoDate('2026-12-26'), '26 Dec 2026');
    assert.equal(val.formatDateRange('2026-12-26', '2026-12-26'), '26 Dec 2026');
    assert.equal(val.formatDateRange('2026-12-26', '2026-12-28'), '26 Dec – 28 Dec 2026');
    assert.equal(val.formatDateRange('2026-12-28', '2027-01-02'), '28 Dec 2026 – 2 Jan 2027');

    // Local YYYY-MM-DD uses getFullYear/getMonth/getDate (never toISOString UTC shift)
    const earlyLocal = new Date(2026, 11, 26, 0, 30, 0); // 00:30 local on 26 Dec 2026
    assert.equal(val.getLocalTodayIso(earlyLocal), '2026-12-26');
    assert.equal(val.formatLocalDateFromTimestamp(earlyLocal.toISOString()), '26 Dec 2026');
  });
});
