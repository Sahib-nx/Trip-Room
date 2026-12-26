import { Platform } from 'react-native';

import type {
  NewOfflineQueueEntryInput,
  OfflineIdMap,
  OfflineLatestSnapshot,
  OfflineQueueEntry,
  OfflineQueuePayload,
} from './types';

const DB_NAME = 'triproom-cache.db';
const QUEUE_TABLE = 'offline_queue';
const ID_MAP_TABLE = 'offline_id_map';

type SqliteDb = {
  execAsync(source: string): Promise<void>;
  getAllAsync<T>(source: string, ...params: (string | number | null)[]): Promise<T[]>;
  getFirstAsync<T>(source: string, ...params: (string | number | null)[]): Promise<T | null>;
  runAsync(source: string, ...params: (string | number | null)[]): Promise<unknown>;
};

interface RawQueueRow {
  id: string;
  seq: number;
  user_id: string;
  trip_id: string;
  entity_type: OfflineQueueEntry['entityType'];
  entity_id: string;
  action: OfflineQueueEntry['action'];
  client_request_id: string | null;
  expected_version: number | null;
  payload_json: string;
  status: OfflineQueueEntry['status'];
  error_code: string | null;
  error_message: string | null;
  latest_server_json: string | null;
  created_at: number;
  updated_at: number;
}

interface RawIdMapRow {
  local_id: string;
  server_id: string;
}

let dbPromise: Promise<SqliteDb> | null = null;
// Fallback for web dev sessions where expo-sqlite native isn't used.
const webQueue = new Map<string, OfflineQueueEntry[]>();
const webIdMap = new Map<string, OfflineIdMap>();
let webSeq = 1;

async function getDatabase(): Promise<SqliteDb> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQLite = await import('expo-sqlite');
      const db = (await SQLite.openDatabaseAsync(DB_NAME)) as SqliteDb;
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS ${QUEUE_TABLE} (
          id TEXT PRIMARY KEY NOT NULL,
          seq INTEGER NOT NULL,
          user_id TEXT NOT NULL,
          trip_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          action TEXT NOT NULL,
          client_request_id TEXT NULL,
          expected_version INTEGER NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL,
          error_code TEXT NULL,
          error_message TEXT NULL,
          latest_server_json TEXT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS offline_queue_user_seq_idx
          ON ${QUEUE_TABLE} (user_id, seq ASC);
        CREATE TABLE IF NOT EXISTS ${ID_MAP_TABLE} (
          user_id TEXT NOT NULL,
          local_id TEXT NOT NULL,
          server_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, local_id)
        );
      `);
      return db;
    })();
  }
  return dbPromise;
}

function rowToEntry(row: RawQueueRow): OfflineQueueEntry {
  let payload: OfflineQueuePayload = {};
  let latestServer: OfflineLatestSnapshot = null;
  try {
    payload = JSON.parse(row.payload_json) as OfflineQueuePayload;
  } catch {
    payload = {};
  }
  if (row.latest_server_json) {
    try {
      latestServer = JSON.parse(row.latest_server_json) as OfflineLatestSnapshot;
    } catch {
      latestServer = null;
    }
  }
  return {
    id: row.id,
    seq: row.seq,
    userId: row.user_id,
    tripId: row.trip_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    action: row.action,
    clientRequestId: row.client_request_id,
    expectedVersion: row.expected_version,
    payload,
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    latestServer,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function makeQueueId(): string {
  return `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Account-isolated persistent offline mutation queue.
 * SECURITY NOTICE: Stored rows are NOT encrypted at rest (expo-sqlite).
 * Every read/write strictly filters by `user_id` so another account can NEVER see or send them.
 * Unsynced rows NEVER expire and are NOT deleted on session expiry or OTA/APK updates.
 */
export async function loadUserOfflineQueue(userId: string): Promise<{
  entries: OfflineQueueEntry[];
  idMap: OfflineIdMap;
}> {
  if (!userId.trim()) return { entries: [], idMap: {} };

  if (Platform.OS === 'web') {
    return {
      entries: [...(webQueue.get(userId) ?? [])].sort((a, b) => a.seq - b.seq),
      idMap: { ...(webIdMap.get(userId) ?? {}) },
    };
  }

  const db = await getDatabase();
  const rows = await db.getAllAsync<RawQueueRow>(
    `SELECT * FROM ${QUEUE_TABLE} WHERE user_id = ? ORDER BY seq ASC`,
    userId
  );
  const mapRows = await db.getAllAsync<RawIdMapRow>(
    `SELECT local_id, server_id FROM ${ID_MAP_TABLE} WHERE user_id = ?`,
    userId
  );
  const idMap: OfflineIdMap = {};
  for (const r of mapRows) {
    idMap[r.local_id] = r.server_id;
  }
  return { entries: rows.map(rowToEntry), idMap };
}

export async function enqueueOfflineEntry(
  userId: string,
  input: NewOfflineQueueEntryInput
): Promise<OfflineQueueEntry> {
  const now = Date.now();
  const id = makeQueueId();

  if (Platform.OS === 'web') {
    const seq = webSeq++;
    const entry: OfflineQueueEntry = {
      id,
      seq,
      userId,
      tripId: input.tripId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      clientRequestId: input.clientRequestId ?? null,
      expectedVersion: input.expectedVersion ?? null,
      payload: input.payload,
      status: 'pending',
      errorCode: null,
      errorMessage: null,
      latestServer: null,
      createdAt: now,
      updatedAt: now,
    };
    const list = webQueue.get(userId) ?? [];
    list.push(entry);
    webQueue.set(userId, list);
    return entry;
  }

  const db = await getDatabase();
  const maxRow = await db.getFirstAsync<{ max_seq: number | null }>(
    `SELECT MAX(seq) AS max_seq FROM ${QUEUE_TABLE} WHERE user_id = ?`,
    userId
  );
  const seq = (maxRow?.max_seq ?? 0) + 1;

  await db.runAsync(
    `INSERT INTO ${QUEUE_TABLE} (
      id, seq, user_id, trip_id, entity_type, entity_id, action,
      client_request_id, expected_version, payload_json, status,
      error_code, error_message, latest_server_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)`,
    id,
    seq,
    userId,
    input.tripId,
    input.entityType,
    input.entityId,
    input.action,
    input.clientRequestId ?? null,
    input.expectedVersion ?? null,
    JSON.stringify(input.payload),
    now,
    now
  );

  return {
    id,
    seq,
    userId,
    tripId: input.tripId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    clientRequestId: input.clientRequestId ?? null,
    expectedVersion: input.expectedVersion ?? null,
    payload: input.payload,
    status: 'pending',
    errorCode: null,
    errorMessage: null,
    latestServer: null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateOfflineEntry(
  userId: string,
  entryId: string,
  patch: Partial<
    Pick<
      OfflineQueueEntry,
      'status' | 'errorCode' | 'errorMessage' | 'latestServer' | 'expectedVersion' | 'payload'
    >
  >
): Promise<void> {
  const now = Date.now();

  if (Platform.OS === 'web') {
    const list = webQueue.get(userId) ?? [];
    webQueue.set(
      userId,
      list.map((e) => (e.id === entryId ? { ...e, ...patch, updatedAt: now } : e))
    );
    return;
  }

  const db = await getDatabase();
  const sets: string[] = ['updated_at = ?'];
  const params: (string | number | null)[] = [now];

  if ('status' in patch) {
    sets.push('status = ?');
    params.push(patch.status ?? 'pending');
  }
  if ('errorCode' in patch) {
    sets.push('error_code = ?');
    params.push(patch.errorCode ?? null);
  }
  if ('errorMessage' in patch) {
    sets.push('error_message = ?');
    params.push(patch.errorMessage ?? null);
  }
  if ('latestServer' in patch) {
    sets.push('latest_server_json = ?');
    params.push(patch.latestServer ? JSON.stringify(patch.latestServer) : null);
  }
  if ('expectedVersion' in patch) {
    sets.push('expected_version = ?');
    params.push(patch.expectedVersion ?? null);
  }
  if ('payload' in patch) {
    sets.push('payload_json = ?');
    params.push(JSON.stringify(patch.payload ?? {}));
  }

  params.push(userId, entryId);
  await db.runAsync(
    `UPDATE ${QUEUE_TABLE} SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`,
    ...params
  );
}

export async function removeOfflineEntry(userId: string, entryId: string): Promise<void> {
  if (Platform.OS === 'web') {
    const list = webQueue.get(userId) ?? [];
    webQueue.set(
      userId,
      list.filter((e) => e.id !== entryId)
    );
    return;
  }

  const db = await getDatabase();
  await db.runAsync(`DELETE FROM ${QUEUE_TABLE} WHERE user_id = ? AND id = ?`, userId, entryId);
}

export async function saveOfflineIdMapping(
  userId: string,
  localId: string,
  serverId: string
): Promise<void> {
  if (Platform.OS === 'web') {
    const map = webIdMap.get(userId) ?? {};
    map[localId] = serverId;
    webIdMap.set(userId, map);
    return;
  }

  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO ${ID_MAP_TABLE} (user_id, local_id, server_id, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, local_id) DO UPDATE SET server_id = excluded.server_id`,
    userId,
    localId,
    serverId,
    Date.now()
  );
}

export async function countUserUnsyncedEntries(userId: string): Promise<number> {
  if (!userId.trim()) return 0;

  if (Platform.OS === 'web') {
    return (webQueue.get(userId) ?? []).length;
  }

  const db = await getDatabase();
  const row = await db.getFirstAsync<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM ${QUEUE_TABLE} WHERE user_id = ?`,
    userId
  );
  return Number(row?.cnt ?? 0);
}

/**
 * Deletes ALL offline queue rows and local->server mappings for one user.
 * Call ONLY when the user explicitly chooses "Delete and sign out".
 */
export async function clearUserOfflineQueue(userId: string): Promise<void> {
  if (!userId.trim()) return;

  if (Platform.OS === 'web') {
    webQueue.delete(userId);
    webIdMap.delete(userId);
    return;
  }

  const db = await getDatabase();
  await db.runAsync(`DELETE FROM ${QUEUE_TABLE} WHERE user_id = ?`, userId);
  await db.runAsync(`DELETE FROM ${ID_MAP_TABLE} WHERE user_id = ?`, userId);
}
