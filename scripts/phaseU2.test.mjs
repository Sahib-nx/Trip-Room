import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phaseu2-tests-'));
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

const ver = loadTsModule('src/features/updates/versionCompare.ts');

const sampleManifest = {
  tag: 'v1.2.0',
  version: '1.2.0',
  minSupportedVersion: null,
  fingerprint: 'abc123',
  notes: 'Bug fixes',
  releaseUrl: 'https://github.com/Sahib-nx/Trip-Room/releases/tag/v1.2.0',
  assets: {
    'arm64-v8a': {
      abi: 'arm64-v8a',
      fileName: 'trip-room-v1.2.0-arm64-v8a.apk',
      url: 'https://github.com/Sahib-nx/Trip-Room/releases/download/v1.2.0/trip-room-v1.2.0-arm64-v8a.apk',
      versionCode: 52,
      sizeBytes: 25_000_000,
      sha256: 'a'.repeat(64),
    },
    'armeabi-v7a': {
      abi: 'armeabi-v7a',
      fileName: 'trip-room-v1.2.0-armeabi-v7a.apk',
      url: 'https://github.com/Sahib-nx/Trip-Room/releases/download/v1.2.0/trip-room-v1.2.0-armeabi-v7a.apk',
      versionCode: 51,
      sizeBytes: 22_000_000,
      sha256: 'b'.repeat(64),
    },
  },
};

describe('versionCompare', () => {
  it('compares semver strings including v prefix and prerelease suffixes', () => {
    assert.equal(ver.compareVersions('1.0.0', '1.0.1'), -1);
    assert.equal(ver.compareVersions('v1.2.0', '1.2.0-pre.5'), 0);
    assert.equal(ver.compareVersions('2.0.0', '1.9.9'), 1);
    assert.equal(ver.isVersionLower('1.0.9', '1.1.0'), true);
    assert.equal(ver.isVersionLower('1.1.0', '1.1.0'), false);
  });

  it('respects the 6-hour auto-check interval', () => {
    const sixHours = 6 * 60 * 60 * 1000;
    const now = 1_000_000_000;
    assert.equal(ver.shouldAutoCheckUpdate(null, now, sixHours), true);
    assert.equal(ver.shouldAutoCheckUpdate(now - sixHours + 1000, now, sixHours), false);
    assert.equal(ver.shouldAutoCheckUpdate(now - sixHours, now, sixHours), true);
    assert.equal(ver.shouldAutoCheckUpdate(now + 5000, now, sixHours), true);
  });

  it('validates update.json manifest shape strictly', () => {
    assert.equal(ver.isValidReleaseManifest(sampleManifest), true);
    assert.equal(ver.isValidReleaseManifest({ ...sampleManifest, assets: {} }), false);
    assert.equal(
      ver.isValidReleaseManifest({
        ...sampleManifest,
        assets: {
          ...sampleManifest.assets,
          'arm64-v8a': { ...sampleManifest.assets['arm64-v8a'], sha256: 'bad' },
        },
      }),
      false
    );
  });

  it('evaluates none, optional, and forced updates correctly per ABI', () => {
    assert.deepEqual(
      ver.evaluateReleaseUpdate({
        manifest: sampleManifest,
        installedVersion: '1.2.0',
        installedVersionCode: 52,
        abi: 'arm64-v8a',
      }),
      { kind: 'none' }
    );

    const opt = ver.evaluateReleaseUpdate({
      manifest: sampleManifest,
      installedVersion: '1.1.0',
      installedVersionCode: 42,
      abi: 'arm64-v8a',
    });
    assert.equal(opt.kind, 'optional');
    assert.equal(opt.asset.versionCode, 52);

    const forced = ver.evaluateReleaseUpdate({
      manifest: { ...sampleManifest, minSupportedVersion: '1.2.0' },
      installedVersion: '1.1.5',
      installedVersionCode: 41,
      abi: 'armeabi-v7a',
    });
    assert.equal(forced.kind, 'forced');
    assert.equal(forced.asset.abi, 'armeabi-v7a');
  });

  it('formats byte sizes cleanly', () => {
    assert.equal(ver.formatBytes(512), '512 B');
    assert.equal(ver.formatBytes(2048), '2.0 KB');
    assert.equal(ver.formatBytes(25 * 1024 * 1024), '25.0 MB');
  });
});
