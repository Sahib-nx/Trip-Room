import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase6-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function transpile(relativePath, replacements = []) {
  let source = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
  for (const [from, to] of replacements) {
    source = source.replace(from, to);
  }
  const outName = relativePath.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs');
  const outPath = join(tempDir, outName);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
    fileName: relativePath,
  });
  writeFileSync(outPath, transpiled.outputText, 'utf8');
  return outPath;
}

const errorsPath = transpile('src/lib/errors.ts');
const logicPath = transpile('src/features/offline/offlineQueueLogic.ts');
const enginePath = transpile('src/features/offline/offlineSyncEngine.ts', [
  ["'@/lib/errors'", JSON.stringify(errorsPath)],
  ["'./offlineQueueLogic'", JSON.stringify(logicPath)],
]);

const logic = require(logicPath);
const engine = require(enginePath);

function makeEntry(overrides) {
  return {
    id: overrides.id ?? 'q1',
    seq: overrides.seq ?? 1,
    userId: overrides.userId ?? 'u1',
    tripId: overrides.tripId ?? 't1',
    entityType: overrides.entityType ?? 'checklist_item',
    entityId: overrides.entityId ?? 'item-1',
    action: overrides.action ?? 'create',
    clientRequestId: overrides.clientRequestId ?? null,
    expectedVersion: overrides.expectedVersion ?? null,
    payload: overrides.payload ?? {},
    status: overrides.status ?? 'pending',
    errorCode: overrides.errorCode ?? null,
    errorMessage: overrides.errorMessage ?? null,
    latestServer: overrides.latestServer ?? null,
    createdAt: overrides.createdAt ?? 1700000000000,
    updatedAt: overrides.updatedAt ?? 1700000000000,
  };
}

describe('Phase 6 offline queue overlays', () => {
  it('handles add -> edit -> delete -> restore of the same checklist item offline', () => {
    const localId = logic.makeLocalEntityId('chk-1');
    const created = makeEntry({
      id: 'q1',
      seq: 1,
      entityId: localId,
      action: 'create',
      clientRequestId: 'chk-1',
      payload: { name: 'Stove', quantity: 1, assignedTo: null, status: 'needed' },
    });
    const edited = makeEntry({
      id: 'q2',
      seq: 2,
      entityId: localId,
      action: 'update',
      payload: { patch: { quantity: 2, assigned_to: 'u1', status: 'claimed' } },
    });
    const deleted = makeEntry({ id: 'q3', seq: 3, entityId: localId, action: 'delete' });
    const restored = makeEntry({ id: 'q4', seq: 4, entityId: localId, action: 'restore' });

    const afterEdit = logic.applyChecklistQueueOverlay([], [created, edited], {}, 't1', 'u1');
    assert.equal(afterEdit.length, 1);
    assert.equal(afterEdit[0].name, 'Stove');
    assert.equal(afterEdit[0].quantity, 2);
    assert.equal(afterEdit[0].status, 'claimed');
    assert.equal(afterEdit[0]._syncState, 'pending');

    const afterDelete = logic.applyChecklistQueueOverlay([], [created, edited, deleted], {}, 't1', 'u1');
    assert.equal(afterDelete.length, 0);

    const afterRestore = logic.applyChecklistQueueOverlay(
      [],
      [created, edited, deleted, restored],
      {},
      't1',
      'u1'
    );
    assert.equal(afterRestore.length, 1);
    assert.equal(afterRestore[0].id, localId);
    assert.equal(afterRestore[0]._syncState, 'pending');
  });

  it('overlays offline expenses & edits so Balances reflects unsynced entries', () => {
    const localExp = logic.makeLocalEntityId('exp-1');
    const entries = [
      makeEntry({
        id: 'q1',
        seq: 1,
        entityType: 'expense',
        entityId: localExp,
        action: 'create',
        clientRequestId: 'exp-1',
        payload: {
          title: 'Maggi',
          amountPaise: 50000,
          paymentSource: 'member',
          paidBy: 'u1',
          kittyHolderId: null,
          expenseDate: '2026-12-26',
          splitMode: 'equal',
          isPersonal: false,
          splits: [
            { user_id: 'u1', amount_paise: 25000 },
            { user_id: 'u2', amount_paise: 25000 },
          ],
        },
      }),
      makeEntry({
        id: 'q2',
        seq: 2,
        entityType: 'expense',
        entityId: localExp,
        action: 'update',
        payload: {
          title: 'Maggi & Chai',
          amountPaise: 60000,
          paymentSource: 'member',
          paidBy: 'u1',
          kittyHolderId: null,
          expenseDate: '2026-12-26',
          splitMode: 'equal',
          isPersonal: false,
          splits: [
            { user_id: 'u1', amount_paise: 30000 },
            { user_id: 'u2', amount_paise: 30000 },
          ],
        },
      }),
    ];

    const result = logic.applyExpensesQueueOverlay([], entries, {}, 't1', 'u1');
    assert.equal(result.length, 1);
    assert.equal(result[0].title, 'Maggi & Chai');
    assert.equal(result[0].amount_paise, 60000);
    assert.equal(result[0]._syncState, 'pending');

    const counts = logic.computeQueueCounts(entries, 't1');
    assert.equal(counts.pending, 2);
    assert.equal(counts.financeUnsynced, 2);
    assert.equal(counts.checklistUnsynced, 0);
  });
});

describe('Phase 6 FIFO sync engine', () => {
  it('resolves local create ID -> server UUID so queued edit applies to the right row', async () => {
    const localId = logic.makeLocalEntityId('exp-local-1');
    const executed = [];

    const summary = await engine.runOfflineSyncBatch({
      entries: [
        makeEntry({
          id: 'q1',
          seq: 1,
          entityType: 'expense',
          entityId: localId,
          action: 'create',
          clientRequestId: 'exp-local-1',
        }),
        makeEntry({
          id: 'q2',
          seq: 2,
          entityType: 'expense',
          entityId: localId,
          action: 'update',
          expectedVersion: 1,
        }),
      ],
      idMap: {},
      adapter: {
        async execute(entry, resolvedId) {
          executed.push({ id: entry.id, action: entry.action, resolvedId });
          if (entry.action === 'create') {
            return { kind: 'synced', serverId: 'srv-uuid-999' };
          }
          return { kind: 'synced' };
        },
      },
    });

    assert.deepEqual(executed, [
      { id: 'q1', action: 'create', resolvedId: localId },
      { id: 'q2', action: 'update', resolvedId: 'srv-uuid-999' },
    ]);
    assert.deepEqual(summary.syncedIds, ['q1', 'q2']);
    assert.deepEqual(summary.newMappings, [{ localId, serverId: 'srv-uuid-999' }]);
  });

  it('conflict on one entry blocks ONLY follow-ups on that same entry, not the rest of the queue', async () => {
    const executed = [];

    const summary = await engine.runOfflineSyncBatch({
      entries: [
        makeEntry({ id: 'q1', seq: 1, entityId: 'item-A', action: 'update', expectedVersion: 1 }),
        makeEntry({ id: 'q2', seq: 2, entityId: 'item-A', action: 'delete', expectedVersion: 2 }),
        makeEntry({ id: 'q3', seq: 3, entityId: 'item-B', action: 'update', expectedVersion: 1 }),
      ],
      idMap: {},
      adapter: {
        async execute(entry, resolvedId) {
          executed.push(`${entry.id}:${resolvedId}`);
          if (entry.id === 'q1') {
            return {
              kind: 'conflict',
              errorCode: 'VERSION_CONFLICT',
              errorMessage: 'Conflict',
              latestServer: { id: 'item-A', version: 2 },
            };
          }
          return { kind: 'synced' };
        },
      },
    });

    // q2 (same item-A) was blocked; q3 (item-B) STILL synced!
    assert.deepEqual(executed, ['q1:item-A', 'q3:item-B']);
    assert.deepEqual(summary.syncedIds, ['q3']);
    assert.equal(summary.conflictUpdates.length, 1);
    assert.equal(summary.conflictUpdates[0].id, 'q1');
  });

  it('stops cleanly on network failure without marking queued items failed', async () => {
    const executed = [];
    const summary = await engine.runOfflineSyncBatch({
      entries: [
        makeEntry({ id: 'q1', seq: 1, entityId: 'item-A', action: 'update' }),
        makeEntry({ id: 'q2', seq: 2, entityId: 'item-B', action: 'update' }),
      ],
      idMap: {},
      adapter: {
        async execute(entry) {
          executed.push(entry.id);
          return { kind: 'retry_later', errorMessage: 'No internet connection.' };
        },
      },
    });

    assert.deepEqual(executed, ['q1']);
    assert.equal(summary.stoppedForNetwork, true);
    assert.equal(summary.failedUpdates.length, 0);
    assert.equal(summary.syncedIds.length, 0);
  });
});

describe('Phase 6 30-day cache retention check', () => {
  it('configures query cache gcTime and maxAge to 30 days', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/queryClient.ts'), 'utf8');
    assert.match(src, /QUERY_GC_TIME_MS = 30 \* 24 \* 60 \* 60 \* 1000/);
    assert.match(src, /QUERY_MAX_AGE_MS = 30 \* 24 \* 60 \* 60 \* 1000/);
  });
});
