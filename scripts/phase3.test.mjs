import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase3-tests-'));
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

const val = loadTsModule('src/features/checklist/validation.ts');

describe('Phase 3 checklist validation & concurrent patch builder', () => {
  it('validates item names and whole-number quantities', () => {
    assert.equal(val.validateChecklistName('Headlamp'), null);
    assert.ok(val.validateChecklistName('   '));
    assert.ok(val.validateChecklistName('x'.repeat(81)));

    assert.equal(val.validateChecklistQuantity('1'), null);
    assert.equal(val.validateChecklistQuantity('12'), null);
    assert.ok(val.validateChecklistQuantity('0'));
    assert.ok(val.validateChecklistQuantity('1.5'));
    assert.ok(val.validateChecklistQuantity('abc'));
    assert.ok(val.validateChecklistQuantity('10000'));
  });

  it('builds minimal partial patches so concurrent edits do not overwrite untouched fields', () => {
    const original = {
      name: 'Gas stove',
      quantity: 1,
      assigned_to: 'user-a',
      status: 'claimed',
    };

    // Only quantity changed -> patch contains ONLY quantity!
    assert.deepEqual(
      val.buildChecklistPatch(original, { ...original, quantity: 3 }),
      { quantity: 3 }
    );

    // No changes -> empty patch!
    assert.deepEqual(val.buildChecklistPatch(original, { ...original }), {});

    // Unassigning automatically enforces status = 'needed'
    assert.deepEqual(
      val.buildChecklistPatch(
        { ...original, status: 'packed' },
        { ...original, assigned_to: null, status: 'packed' }
      ),
      { assigned_to: null, status: 'needed' }
    );
  });

  it('filters items by All, Mine, and Unclaimed', () => {
    const items = [
      { id: '1', assigned_to: null },
      { id: '2', assigned_to: 'me' },
      { id: '3', assigned_to: 'other' },
    ];
    assert.deepEqual(
      val.filterChecklistItems(items, 'all', 'me').map((i) => i.id),
      ['1', '2', '3']
    );
    assert.deepEqual(
      val.filterChecklistItems(items, 'mine', 'me').map((i) => i.id),
      ['2']
    );
    assert.deepEqual(
      val.filterChecklistItems(items, 'unclaimed', 'me').map((i) => i.id),
      ['1']
    );
  });
});
