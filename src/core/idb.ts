/**
 * A very small promise wrapper over IndexedDB.
 *
 * Deliberately hand-rolled rather than pulling in a storage library: the app
 * only needs key/value persistence for a handful of records. When IndexedDB is
 * unavailable (private windows, embedded webviews, unit tests) the store
 * transparently degrades to an in-memory map so the UI keeps working instead of
 * throwing on startup.
 */

export type StoreName = string;

export interface StoreOptions {
  dbName?: string;
  version?: number;
  stores?: StoreName[];
}

const DEFAULT_DB = 'open-obsidian';
const DEFAULT_DB_VERSION = 2;
const DEFAULT_STORES: StoreName[] = ['prefs', 'sessions', 'note-cache', 'secret-vault'];

export class IdbStore {
  private db: IDBDatabase | null = null;
  private memory = new Map<string, Map<string, unknown>>();
  private readonly dbName: string;
  private readonly dbVersion: number;
  private readonly stores: StoreName[];
  private usingFallback: boolean;
  private ready: Promise<void> | null = null;

  constructor(options: StoreOptions = {}) {
    this.dbName = options.dbName ?? DEFAULT_DB;
    this.dbVersion = options.version ?? DEFAULT_DB_VERSION;
    this.stores = options.stores ?? DEFAULT_STORES;
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    this.usingFallback = !idb;
    if (this.usingFallback) {
      for (const store of this.stores) this.memory.set(store, new Map());
    }
  }

  get isFallback(): boolean {
    return this.usingFallback;
  }

  /** Open (and if needed create) the database. Safe to call repeatedly. */
  open(): Promise<void> {
    if (this.ready) return this.ready;
    if (this.usingFallback) {
      this.ready = Promise.resolve();
      return this.ready;
    }

    const idb = (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB;
    const opening = new Promise<void>((resolve, reject) => {
      let settled = false;
      // IndexedDB can hang indefinitely in some private-browsing modes, so a
      // stuck open must not block the app from starting.
      const guard = setTimeout(() => {
        if (!settled) reject(new Error('IndexedDB did not open within 2000ms'));
      }, 2000);

      const request = idb.open(this.dbName, this.dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of this.stores) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
        }
      };
      request.onsuccess = () => {
        settled = true;
        clearTimeout(guard);
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
        };
        resolve();
      };
      request.onerror = () => {
        settled = true;
        clearTimeout(guard);
        reject(request.error ?? new Error('failed to open IndexedDB'));
      };
      request.onblocked = () => {
        settled = true;
        clearTimeout(guard);
        reject(new Error('IndexedDB upgrade blocked by another tab'));
      };
    });

    // A blocked, slow or unavailable database must not stop the app: degrade to
    // the in-memory map and resolve, so every caller keeps working.
    this.ready = opening.catch(() => {
      this.usingFallback = true;
      for (const store of this.stores) if (!this.memory.has(store)) this.memory.set(store, new Map());
    });

    return this.ready;
  }

  async get<T>(store: StoreName, key: string): Promise<T | undefined> {
    await this.open();
    if (!this.db) return this.memory.get(store)?.get(key) as T | undefined;
    return this.tx<T>('readonly', store, (objectStore) => objectStore.get(key) as IDBRequest<T>);
  }

  async put<T>(store: StoreName, key: string, value: T): Promise<void> {
    await this.open();
    if (!this.db) {
      this.memory.get(store)?.set(key, value);
      return;
    }
    await this.tx('readwrite', store, (objectStore) => objectStore.put(value, key) as IDBRequest<IDBValidKey>);
  }

  async remove(store: StoreName, key: string): Promise<void> {
    await this.open();
    if (!this.db) {
      this.memory.get(store)?.delete(key);
      return;
    }
    await this.tx('readwrite', store, (objectStore) => objectStore.delete(key) as unknown as IDBRequest<undefined>);
  }

  async all<T>(store: StoreName): Promise<T[]> {
    await this.open();
    if (!this.db) return [...(this.memory.get(store)?.values() ?? [])] as T[];
    return this.tx<T[]>('readonly', store, (objectStore) => objectStore.getAll() as IDBRequest<T[]>);
  }

  /** Read all key/value pairs of one store in a single readonly transaction. */
  async entries<T>(store: StoreName): Promise<Array<[string, T]>> {
    await this.open();
    if (!this.db) return [...(this.memory.get(store)?.entries() ?? [])] as Array<[string, T]>;
    const db = this.db;
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(store, 'readonly');
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const objectStore = transaction.objectStore(store);
      const keysRequest = objectStore.getAllKeys();
      const valuesRequest = objectStore.getAll();
      let keys: IDBValidKey[] | null = null;
      let values: T[] | null = null;
      const finish = () => {
        if (!keys || !values) return;
        resolve(keys.map((key, index) => [String(key), values![index]]));
      };
      keysRequest.onsuccess = () => {
        keys = keysRequest.result;
        finish();
      };
      valuesRequest.onsuccess = () => {
        values = valuesRequest.result as T[];
        finish();
      };
      const fail = () => reject(
        transaction.error ?? keysRequest.error ?? valuesRequest.error ?? new Error('IndexedDB read transaction failed'),
      );
      keysRequest.onerror = fail;
      valuesRequest.onerror = fail;
      transaction.onerror = fail;
      transaction.onabort = fail;
    });
  }

  async clear(store: StoreName): Promise<void> {
    await this.open();
    if (!this.db) {
      this.memory.get(store)?.clear();
      return;
    }
    await this.tx('readwrite', store, (objectStore) => objectStore.clear() as unknown as IDBRequest<undefined>);
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
    this.ready = null;
  }

  private tx<T>(
    mode: IDBTransactionMode,
    store: StoreName,
    request: (objectStore: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = this.db;
    if (!db) return Promise.reject(new Error('database is not open'));

    return new Promise<T>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(store, mode);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }

      const req = request(transaction.objectStore(store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    });
  }
}

/** User-provided CSS (theme or snippet) stored with preferences. */
export interface CssSnippet {
  id: string;
  name: string;
  enabled: boolean;
  css: string;
}

/** Application preferences persisted between sessions. */
export interface Preferences {
  lastVaultPath?: string;
  lastNotePath?: string;
  editorSplit?: 'vertical' | 'horizontal';
  showPreview?: boolean;
  theme?: 'dark' | 'light';
  themeMode?: 'dark' | 'light' | 'system';
  accent?: 'slate' | 'violet' | 'green' | 'amber';
  editorFontSize?: number;
  showProperties?: boolean;
  showUnresolved?: boolean;
  bookmarkedPaths?: string[];
  pinnedPaths?: string[];
  pluginStates?: Record<string, 'enabled' | 'disabled'>;
  graphOptions?: Record<string, unknown>;
  folderSort?: 'name-asc' | 'name-desc' | 'mtime-desc';
  collapsedFolders?: string[];
  cssSnippets?: CssSnippet[];
  /** Какой экран расширения показывать в окне Home (namespaced view id). */
  homeViewId?: string;
}

const PREFS_KEY = 'app';

export async function loadPreferences(store: IdbStore): Promise<Preferences> {
  try {
    return (await store.get<Preferences>('prefs', PREFS_KEY)) ?? {};
  } catch {
    return {};
  }
}

export async function savePreferences(store: IdbStore, prefs: Preferences): Promise<void> {
  try {
    await store.put('prefs', PREFS_KEY, prefs);
  } catch {
    /* Preferences are best-effort; losing them must never break the editor. */
  }
}
