/**
 * Persistent local vault layered over the bundled seed files.
 *
 * The 8-book vault ships with the app. Every edit and new note is written to
 * IndexedDB as an override, so local notes survive restarts.
 */

import { IdbStore } from '../core/idb';
import { VaultError, type VaultAdapter } from './vaultAdapter';

const INDEX_KEY = 'vault:index';
const NOTE_PREFIX = 'vault:note:';
const TOMBSTONE_PREFIX = 'vault:deleted:';
const FOLDERS_KEY = 'vault:folders';

export class PersistentVault implements VaultAdapter {
  readonly kind = 'memory' as const;
  readonly writable = true;
  readonly name: string;

  private readonly seed: Map<string, string>;
  private readonly overrides = new Map<string, string>();
  private readonly deleted = new Set<string>();
  private folders = new Set<string>();
  private indexPath: string[] = [];

  constructor(
    private readonly idb: IdbStore,
    seedName: string,
    seedFiles: Iterable<[string, string]>,
  ) {
    this.name = seedName;
    this.seed = new Map(seedFiles);
  }

  /** Load persisted overrides. Safe to call more than once. */
  async open(): Promise<void> {
    this.indexPath = (await this.idb.get<string[]>('note-cache', INDEX_KEY)) ?? [];
    const savedFolders = await this.idb.get<string[]>('note-cache', FOLDERS_KEY);
    this.folders = new Set(Array.isArray(savedFolders) ? savedFolders : []);

    for (const path of this.indexPath) {
      try {
        const value = await this.idb.get<string>('note-cache', NOTE_PREFIX + path);
        if (typeof value === 'string') {
          this.overrides.set(path, value);
        } else {
          const removed = await this.idb.get<boolean>('note-cache', TOMBSTONE_PREFIX + path);
          if (removed) this.deleted.add(path);
        }
      } catch {
        // A broken record must not prevent the bundled vault from opening.
      }
    }
  }

  async list(): Promise<string[]> {
    const all = new Set<string>(this.seed.keys());
    for (const path of this.overrides.keys()) all.add(path);
    for (const path of this.deleted) all.delete(path);
    return [...all].sort((a, b) => a.localeCompare(b));
  }

  async read(path: string): Promise<string> {
    const local = this.overrides.get(path);
    if (local !== undefined) return local;
    const bundled = this.seed.get(path);
    if (bundled !== undefined && !this.deleted.has(path)) return bundled;
    throw new VaultError(`File not found: ${path}`);
  }

  async write(path: string, content: string): Promise<void> {
    const alreadyLocal = this.overrides.has(path);
    if (!alreadyLocal && this.seed.get(path) === content) return;
    await this.idb.put('note-cache', NOTE_PREFIX + path, content);
    await this.rememberPath(path);
    this.overrides.set(path, content);
    this.deleted.delete(path);
    await this.idb.remove('note-cache', TOMBSTONE_PREFIX + path);
  }

  async create(path: string, content: string): Promise<void> {
    await this.write(path, content);
  }

  async remove(path: string): Promise<void> {
    this.overrides.delete(path);
    await this.idb.remove('note-cache', NOTE_PREFIX + path);
    this.deleted.add(path);
    await this.rememberPath(path);
    await this.idb.put('note-cache', TOMBSTONE_PREFIX + path, true);
  }

  async exists(path: string): Promise<boolean> {
    return (this.overrides.has(path) || this.seed.has(path)) && !this.deleted.has(path);
  }

  /** Folders are explicit records (empty folders survive) plus implicit parents of files. */
  async listFolders(): Promise<string[]> {
    const all = new Set<string>(this.folders);
    const addParents = (path: string): void => {
      let index = path.lastIndexOf('/');
      while (index > 0) {
        const folder = path.slice(0, index);
        if (folder.split('/').some((part) => part.startsWith('.'))) break;
        all.add(folder);
        index = folder.lastIndexOf('/');
      }
    };
    for (const folder of this.folders) addParents(folder);
    for (const path of await this.list()) addParents(path);
    return [...all].filter((path) => !path.split('/').some((part) => part.startsWith('.'))).sort((a, b) => a.localeCompare(b, 'ru'));
  }

  async createFolder(path: string): Promise<void> {
    const clean = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.split('/').some((part) => !part || part.startsWith('.'))) throw new VaultError('Недопустимое имя папки');
    this.folders.add(clean);
    await this.saveFolders();
  }

  async renameFolder(from: string, to: string): Promise<void> {
    if (from === to) return;
    const prefix = `${from}/`;
    const targetPrefix = `${to}/`;
    // Move every file (notes and attachments) below the folder, keeping the tail.
    for (const path of (await this.list()).filter((item) => item.startsWith(prefix))) {
      const content = await this.read(path);
      await this.write(targetPrefix + path.slice(prefix.length), content);
      await this.remove(path);
    }
    const next = new Set<string>();
    for (const folder of this.folders) {
      if (folder === from) next.add(to);
      else if (folder.startsWith(prefix)) next.add(targetPrefix + folder.slice(prefix.length));
      else next.add(folder);
    }
    this.folders = next;
    await this.saveFolders();
  }

  async deleteFolder(path: string): Promise<void> {
    const prefix = `${path}/`;
    if ((await this.list()).some((item) => item.startsWith(prefix))) throw new VaultError('Папка не пуста — сначала перенеси или удали заметки');
    if ([...this.folders].some((folder) => folder.startsWith(prefix))) throw new VaultError('Папка не пуста — сначала удали вложенные папки');
    this.folders.delete(path);
    await this.saveFolders();
  }

  private async saveFolders(): Promise<void> {
    await this.idb.put('note-cache', FOLDERS_KEY, [...this.folders]);
  }

  private async rememberPath(path: string): Promise<void> {
    if (this.indexPath.includes(path)) return;
    this.indexPath = [...this.indexPath, path];
    await this.idb.put('note-cache', INDEX_KEY, this.indexPath);
  }
}
