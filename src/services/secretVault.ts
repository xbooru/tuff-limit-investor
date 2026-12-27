/**
 * Opt-in encrypted secret notebook.
 *
 * Only ciphertext envelopes are written to the separate `secret-vault` object
 * store. The DEK exists only in memory while unlocked. Secret notes never enter
 * NoteStore, so search, backlinks, graph, previews, plugin API and vault export
 * (which all read NoteStore) cannot see them. Existing ordinary notes are not
 * touched or migrated.
 */

import { IdbStore } from '../core/idb';
import {
  SECRET_VAULT_VERSION,
  createWrappedKey,
  decodeCanonicalBase64,
  decryptBytes,
  encryptBytes,
  isValidSecretKdf,
  noteAad,
  randomBytes,
  unwrapKey,
  type SecretCiphertext,
  type SecretKdf,
} from '../core/secretCrypto';

const META_KEY = 'meta';
const NOTE_PREFIX = 'secret:note:';

export type SecretVaultStatus = 'initializing' | 'uninitialized' | 'locked' | 'unlocked' | 'error';

export interface SecretVaultState {
  status: SecretVaultStatus;
  error: string | null;
}

export interface SecretNote {
  id: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

interface SecretVaultMeta {
  version: typeof SECRET_VAULT_VERSION;
  kdf: SecretKdf;
  wrapped: SecretCiphertext;
}

interface StoredNotePayload {
  v: 1;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export interface SecretVaultOptions {
  autoLockMs?: number;
  hasLegacyPlugins?: () => boolean;
}

function isCiphertext(value: unknown): value is SecretCiphertext {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<SecretCiphertext>;
  if (item.version !== 1 || typeof item.nonce !== 'string' || typeof item.ciphertext !== 'string') return false;
  if (item.nonce.length !== 16) return false;
  const nonce = decodeCanonicalBase64(item.nonce);
  const ciphertext = decodeCanonicalBase64(item.ciphertext);
  return Boolean(nonce && nonce.byteLength === 12 && ciphertext && ciphertext.byteLength >= 16);
}

function isMeta(value: unknown): value is SecretVaultMeta {
  if (!value || typeof value !== 'object') return false;
  const meta = value as Partial<SecretVaultMeta>;
  return meta.version === SECRET_VAULT_VERSION && isValidSecretKdf(meta.kdf) && isCiphertext(meta.wrapped);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SecretVault {
  private dek: CryptoKey | null = null;
  private listeners = new Set<() => void>();
  private autoLockTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly autoLockMs: number;
  private initPromise: Promise<void> | null = null;
  private epoch = 0;
  private state: SecretVaultState = { status: 'initializing', error: null };

  constructor(
    private readonly idb: IdbStore,
    private readonly options: SecretVaultOptions = {},
  ) {
    this.autoLockMs = options.autoLockMs ?? 2 * 60 * 1000;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): SecretVaultState => this.state;

  private emit(next: SecretVaultState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  hasLegacyPlugins(): boolean {
    try {
      return Boolean(this.options.hasLegacyPlugins?.());
    } catch {
      return true; // fail closed if the guard cannot be evaluated
    }
  }

  private cryptoAvailable(): boolean {
    return Boolean(globalThis.crypto?.subtle && globalThis.crypto?.getRandomValues);
  }

  private storageAvailable(): boolean {
    return !this.idb.isFallback;
  }

  private ensureUnlocked(): CryptoKey {
    this.guardPlugins();
    if (this.state.status !== 'unlocked' || !this.dek) throw new Error('Секретное хранилище заблокировано');
    return this.dek;
  }

  private assertUnlocked(epoch: number): CryptoKey {
    this.guardPlugins();
    if (this.epoch !== epoch || this.state.status !== 'unlocked' || !this.dek) {
      throw new Error('Секретное хранилище заблокировано');
    }
    return this.dek;
  }

  private guardPlugins(): void {
    if (this.hasLegacyPlugins()) {
      throw new Error('Секретный режим недоступен, пока установлены плагины: они работают в том же origin. Удалите плагины в Настройки → Плагины.');
    }
  }

  async initialize(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (!this.cryptoAvailable()) {
        this.emit({ status: 'error', error: 'Шифрование недоступно: Web Crypto или генератор случайных чисел не поддерживается' });
        return;
      }
      if (!this.storageAvailable()) {
        this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
        return;
      }
      try {
        const meta = await this.idb.get<unknown>('secret-vault', META_KEY);
        if (!this.storageAvailable()) {
          this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
          return;
        }
        if (meta === undefined || meta === null) {
          this.emit({ status: 'uninitialized', error: null });
          return;
        }
        if (!isMeta(meta)) {
          this.emit({ status: 'error', error: 'Секретное хранилище повреждено — доступ закрыт' });
          return;
        }
        this.emit({ status: 'locked', error: null });
      } catch {
        this.emit({ status: 'error', error: 'Не удалось открыть секретное хранилище — доступ закрыт' });
      }
    })();
    return this.initPromise;
  }

  async createVault(passphrase: string): Promise<void> {
    if (!this.cryptoAvailable()) {
      this.emit({ status: 'error', error: 'Шифрование недоступно: секретный режим закрыт' });
      throw new Error('Шифрование недоступно: секретный режим закрыт');
    }
    if (!this.storageAvailable()) {
      this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
      throw new Error('Секретный режим недоступен: IndexedDB недоступен — fail-closed');
    }
    this.guardPlugins();
    if (passphrase.length < 8) throw new Error('Пароль должен быть не короче 8 символов');
    const epoch = this.epoch;
    const existing = await this.idb.get<unknown>('secret-vault', META_KEY);
    if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
    if (!this.storageAvailable()) {
      this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
      throw new Error('Секретный режим недоступен: IndexedDB недоступен — fail-closed');
    }
    if (existing !== undefined && existing !== null) throw new Error('Секретное хранилище уже создано');
    this.emit({ status: 'initializing', error: null });
    try {
      const { kdf, wrapped, dek } = await createWrappedKey(passphrase);
      if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
      if ((this.state.status as SecretVaultStatus) !== 'initializing') throw new Error('Секретное хранилище заблокировано');
      const meta: SecretVaultMeta = { version: SECRET_VAULT_VERSION, kdf, wrapped };
      await this.idb.put('secret-vault', META_KEY, meta);
      if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
      if ((this.state.status as SecretVaultStatus) !== 'initializing') throw new Error('Секретное хранилище заблокировано');
      this.dek = dek;
      if (this.epoch === epoch) {
        this.emit({ status: 'unlocked', error: null });
        this.touch();
      }
    } catch (error) {
      if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
      this.dek = null;
      this.emit({ status: 'uninitialized', error: `Не удалось создать секретное хранилище: ${describeError(error)}` });
      throw error;
    }
  }

  async unlock(passphrase: string): Promise<void> {
    if (!this.cryptoAvailable()) {
      this.emit({ status: 'error', error: 'Шифрование недоступно: секретный режим закрыт' });
      throw new Error('Шифрование недоступно: секретный режим закрыт');
    }
    if (!this.storageAvailable()) {
      this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
      throw new Error('Секретный режим недоступен: IndexedDB недоступен — fail-closed');
    }
    this.guardPlugins();
    if (this.state.status !== 'locked') throw new Error('Секретное хранилище не готово к открытию');
    const epoch = this.epoch;
    const meta = await this.idb.get<unknown>('secret-vault', META_KEY);
    if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
    if (!this.storageAvailable()) {
      this.emit({ status: 'error', error: 'Секретный режим недоступен: IndexedDB недоступен — fail-closed' });
      throw new Error('Секретный режим недоступен: IndexedDB недоступен — fail-closed');
    }
    if (!isMeta(meta)) {
      this.emit({ status: 'error', error: 'Секретное хранилище повреждено — доступ закрыт' });
      throw new Error('Секретное хранилище повреждено — доступ закрыт');
    }
    this.emit({ status: 'initializing', error: null });
    try {
      const dek = await unwrapKey(passphrase, meta.kdf, meta.wrapped);
      if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
      if ((this.state.status as SecretVaultStatus) !== 'initializing') throw new Error('Секретное хранилище заблокировано');
      this.dek = dek;
      if (this.epoch === epoch) {
        this.emit({ status: 'unlocked', error: null });
        this.touch();
      }
    } catch (error) {
      if (this.epoch !== epoch) throw new Error('Секретное хранилище заблокировано');
      this.dek = null;
      this.emit({ status: 'locked', error: describeError(error) });
      throw error;
    }
  }

  lock(): void {
    this.epoch += 1;
    if (this.autoLockTimer !== null) {
      clearTimeout(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    this.dek = null;
    if (this.state.status === 'unlocked' || this.state.status === 'initializing') {
      this.emit({ status: 'locked', error: null });
    }
  }

  /** Reset the inactivity timer after user activity inside the unlocked view. */
  touch(): void {
    if (this.autoLockTimer !== null) {
      clearTimeout(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    if (this.autoLockMs <= 0 || this.state.status !== 'unlocked') return;
    this.autoLockTimer = setTimeout(() => {
      this.autoLockTimer = null;
      this.lock();
    }, this.autoLockMs);
  }

  private newId(): string {
    return Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  private async decryptPayload(id: string, raw: unknown, epoch: number): Promise<SecretNote> {
    const key = this.assertUnlocked(epoch);
    if (isCiphertext(raw)) {
      const plaintext = await decryptBytes(key, raw, noteAad(id));
      this.assertUnlocked(epoch);
      let payload: Partial<StoredNotePayload>;
      try {
        payload = JSON.parse(new TextDecoder().decode(plaintext)) as Partial<StoredNotePayload>;
        if (
          payload.v !== 1
          || typeof payload.title !== 'string'
          || typeof payload.content !== 'string'
          || typeof payload.createdAt !== 'number'
          || typeof payload.updatedAt !== 'number'
        ) {
          throw new Error('bad payload');
        }
      } catch {
        throw new Error('Повреждённые данные секретной заметки');
      }
      this.assertUnlocked(epoch);
      return {
        id,
        title: payload.title as string,
        content: payload.content as string,
        createdAt: payload.createdAt as number,
        updatedAt: payload.updatedAt as number,
      };
    }
    if (raw && typeof raw === 'object' && (raw as { version?: unknown }).version !== undefined && (raw as { version?: unknown }).version !== 1) {
      throw new Error('Неизвестная версия защищённых данных');
    }
    throw new Error('Повреждённые данные секретной заметки');
  }

  private async encryptPayload(id: string, payload: StoredNotePayload, epoch: number): Promise<SecretCiphertext> {
    const key = this.assertUnlocked(epoch);
    const envelope = await encryptBytes(key, new TextEncoder().encode(JSON.stringify(payload)), noteAad(id));
    this.assertUnlocked(epoch);
    return envelope;
  }

  async listNotes(): Promise<SecretNote[]> {
    this.ensureUnlocked();
    const epoch = this.epoch;
    const entries = await this.idb.entries<unknown>('secret-vault');
    this.assertUnlocked(epoch);
    const notes: SecretNote[] = [];
    for (const [key, value] of entries) {
      if (!key.startsWith(NOTE_PREFIX)) continue;
      this.assertUnlocked(epoch);
      notes.push(await this.decryptPayload(key.slice(NOTE_PREFIX.length), value, epoch));
    }
    this.assertUnlocked(epoch);
    return notes.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  async readNote(id: string): Promise<SecretNote> {
    this.ensureUnlocked();
    const epoch = this.epoch;
    const raw = await this.idb.get<unknown>('secret-vault', NOTE_PREFIX + id);
    this.assertUnlocked(epoch);
    if (raw === undefined) throw new Error('Секретная заметка не найдена');
    return this.decryptPayload(id, raw, epoch);
  }

  async createNote(input: { title: string; content: string }): Promise<SecretNote> {
    this.ensureUnlocked();
    const epoch = this.epoch;
    const id = this.newId();
    const now = Date.now();
    const payload: StoredNotePayload = {
      v: 1,
      title: String(input.title ?? ''),
      content: String(input.content ?? ''),
      createdAt: now,
      updatedAt: now,
    };
    const envelope = await this.encryptPayload(id, payload, epoch);
    this.assertUnlocked(epoch);
    await this.idb.put('secret-vault', NOTE_PREFIX + id, envelope);
    this.assertUnlocked(epoch);
    this.touch();
    return { id, title: payload.title, content: payload.content, createdAt: now, updatedAt: now };
  }

  async updateNote(id: string, input: { title: string; content: string }): Promise<SecretNote> {
    this.ensureUnlocked();
    const epoch = this.epoch;
    const existing = await this.readNote(id);
    this.assertUnlocked(epoch);
    const now = Date.now();
    const payload: StoredNotePayload = {
      v: 1,
      title: String(input.title ?? ''),
      content: String(input.content ?? ''),
      createdAt: existing.createdAt,
      updatedAt: now,
    };
    const envelope = await this.encryptPayload(id, payload, epoch);
    this.assertUnlocked(epoch);
    await this.idb.put('secret-vault', NOTE_PREFIX + id, envelope);
    this.assertUnlocked(epoch);
    this.touch();
    return { id, title: payload.title, content: payload.content, createdAt: existing.createdAt, updatedAt: now };
  }

  async deleteNote(id: string): Promise<void> {
    this.ensureUnlocked();
    const epoch = this.epoch;
    await this.idb.remove('secret-vault', NOTE_PREFIX + id);
    this.assertUnlocked(epoch);
    this.touch();
  }
}
