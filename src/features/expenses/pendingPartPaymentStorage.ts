import { Platform } from 'react-native';

export interface PendingPartPaymentInput {
  id: string;
  userId: string;
  tripId: string;
  expenseId: string;
  expenseTitle: string;
  fromUserId: string;
  fromUserName: string;
  amountPaise: number;
  clientRequestId: string;
  lastError: string;
  createdAt?: number;
}

export interface PendingPartPayment extends PendingPartPaymentInput {
  createdAt: number;
}

const DB_NAME = 'triproom-cache.db';
const TABLE = 'pending_part_payments';

type SqliteDb = {
  execAsync(source: string): Promise<void>;
  getAllAsync<T>(source: string, ...params: (string | number | null)[]): Promise<T[]>;
  runAsync(source: string, ...params: (string | number | null)[]): Promise<unknown>;
};

let dbPromise: Promise<SqliteDb> | null = null;
const webStore = new Map<string, PendingPartPayment[]>();

async function getDb(): Promise<SqliteDb> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQLite = await import('expo-sqlite');
      const db = (await SQLite.openDatabaseAsync(DB_NAME)) as SqliteDb;
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS ${TABLE} (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          trip_id TEXT NOT NULL,
          expense_id TEXT NOT NULL,
          expense_title TEXT NOT NULL,
          from_user_id TEXT NOT NULL,
          from_user_name TEXT NOT NULL,
          amount_paise INTEGER NOT NULL,
          client_request_id TEXT NOT NULL,
          last_error TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
      return db;
    })();
  }
  return dbPromise;
}

interface RawRow {
  id: string;
  user_id: string;
  trip_id: string;
  expense_id: string;
  expense_title: string;
  from_user_id: string;
  from_user_name: string;
  amount_paise: number;
  client_request_id: string;
  last_error: string;
  created_at: number;
}

/**
 * Persists failed "Someone already gave me part" cash payments across app restarts.
 * Scoped strictly by `user_id` so retries ONLY record the payment (never re-create the expense).
 */
export async function savePendingPartPayment(entry: PendingPartPaymentInput): Promise<void> {
  const normalized: PendingPartPayment = {
    ...entry,
    createdAt: entry.createdAt ?? Date.now(),
  };
  if (Platform.OS === 'web') {
    const list = (webStore.get(normalized.userId) ?? []).filter((x) => x.id !== normalized.id);
    list.push(normalized);
    webStore.set(normalized.userId, list);
    return;
  }
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO ${TABLE} (
      id, user_id, trip_id, expense_id, expense_title,
      from_user_id, from_user_name, amount_paise, client_request_id, last_error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    normalized.id,
    normalized.userId,
    normalized.tripId,
    normalized.expenseId,
    normalized.expenseTitle,
    normalized.fromUserId,
    normalized.fromUserName,
    normalized.amountPaise,
    normalized.clientRequestId,
    normalized.lastError,
    normalized.createdAt
  );
}

export async function loadPendingPartPayments(
  userId: string,
  tripId: string
): Promise<PendingPartPayment[]> {
  if (!userId.trim()) return [];
  if (Platform.OS === 'web') {
    return (webStore.get(userId) ?? []).filter((x) => x.tripId === tripId);
  }
  const db = await getDb();
  const rows = await db.getAllAsync<RawRow>(
    `SELECT * FROM ${TABLE} WHERE user_id = ? AND trip_id = ? ORDER BY created_at DESC`,
    userId,
    tripId
  );
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    tripId: r.trip_id,
    expenseId: r.expense_id,
    expenseTitle: r.expense_title,
    fromUserId: r.from_user_id,
    fromUserName: r.from_user_name,
    amountPaise: Number(r.amount_paise),
    clientRequestId: r.client_request_id,
    lastError: r.last_error,
    createdAt: Number(r.created_at),
  }));
}

export async function removePendingPartPayment(userId: string, id: string): Promise<void> {
  if (Platform.OS === 'web') {
    webStore.set(
      userId,
      (webStore.get(userId) ?? []).filter((x) => x.id !== id)
    );
    return;
  }
  const db = await getDb();
  await db.runAsync(`DELETE FROM ${TABLE} WHERE user_id = ? AND id = ?`, userId, id);
}
