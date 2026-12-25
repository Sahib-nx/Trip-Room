import { Platform } from 'react-native';
import type { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';

type QueryCacheStorageAdapter = NonNullable<
  Parameters<typeof createAsyncStoragePersister>[0]['storage']
>;

const DB_NAME = 'triproom-cache.db';
const TABLE_NAME = 'query_cache';

interface CacheRow {
  payload: string;
}

type SqliteDb = {
  execAsync(source: string): Promise<void>;
  getFirstAsync<T>(source: string, ...params: (string | number | null)[]): Promise<T | null>;
  runAsync(source: string, ...params: (string | number | null)[]): Promise<unknown>;
};

let dbPromise: Promise<SqliteDb> | null = null;

async function getDatabase(): Promise<SqliteDb> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQLite = await import('expo-sqlite');
      const db = (await SQLite.openDatabaseAsync(DB_NAME)) as SqliteDb;
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
          cache_key TEXT PRIMARY KEY NOT NULL,
          payload TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      return db;
    })();
  }
  return dbPromise;
}

/**
 * Genuinely asynchronous SQLite storage adapter for TanStack Query persistence.
 * Uses `expo-sqlite` async APIs (`openDatabaseAsync`, `getFirstAsync`, `runAsync`)
 * rather than wrapping synchronous `localStorage`.
 *
 * SECURITY NOTICE: Stored query cache rows are NOT encrypted at rest.
 * Only cache data required for fast offline-first rendering; never cache secrets or tokens.
 */
export const sqliteQueryCacheStorage: QueryCacheStorageAdapter = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
      } catch {
        return null;
      }
    }

    try {
      const db = await getDatabase();
      const row = await db.getFirstAsync<CacheRow>(
        `SELECT payload FROM ${TABLE_NAME} WHERE cache_key = ? LIMIT 1`,
        key
      );
      return row?.payload ?? null;
    } catch (error) {
      if (__DEV__) {
        console.warn('[queryCacheStorage] getItem failed:', error);
      }
      return null;
    }
  },

  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(key, value);
        }
      } catch {
        // Ignore storage quota errors on web debug sessions.
      }
      return;
    }

    try {
      const db = await getDatabase();
      await db.runAsync(
        `INSERT INTO ${TABLE_NAME} (cache_key, payload, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`,
        key,
        value,
        Date.now()
      );
    } catch (error) {
      if (__DEV__) {
        console.warn('[queryCacheStorage] setItem failed:', error);
      }
    }
  },

  async removeItem(key: string): Promise<void> {
    if (Platform.OS === 'web') {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(key);
        }
      } catch {
        // Ignore web cleanup errors.
      }
      return;
    }

    try {
      const db = await getDatabase();
      await db.runAsync(`DELETE FROM ${TABLE_NAME} WHERE cache_key = ?`, key);
    } catch (error) {
      if (__DEV__) {
        console.warn('[queryCacheStorage] removeItem failed:', error);
      }
    }
  },
};
