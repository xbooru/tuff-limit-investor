/**
 * Vault adapters — the storage boundary.
 *
 * Two implementations share one interface:
 *  - `FileSystemVault`  real folders via the File System Access API (Chromium).
 *  - `MemoryVault`       everything in RAM, used for the demo vault and as the
 *                        fallback when the API is missing or permission denied.
 *
 * The UI only ever talks to `VaultAdapter`, so the rest of the app never needs
 * to know which one is active.
 */

/** Minimal shapes of the File System Access API we rely on. */
interface FsWritable {
  write(data: string | BufferSource | Blob): Promise<void>;
  close(): Promise<void>;
}

interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}

interface FsDirectoryHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirectoryHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<string>;
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<string>;
}

interface FileSystemAccessWindow {
  showDirectoryPicker?(options?: { mode?: 'read' | 'readwrite'; id?: string }): Promise<FsDirectoryHandle>;
}

export type VaultKind = 'folder' | 'memory';

export interface VaultAdapter {
  readonly name: string;
  readonly kind: VaultKind;
  /** False for read-only handles; the UI disables editing when false. */
  readonly writable: boolean;
  /** Vault-relative paths of every readable file. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  create(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Optional folder operations (implemented by the persistent local vault). */
  listFolders?(): Promise<string[]>;
  createFolder?(path: string): Promise<void>;
  renameFolder?(from: string, to: string): Promise<void>;
  deleteFolder?(path: string): Promise<void>;
}

export class VaultError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = 'VaultError';
  }
}

/** True when the browser can hand us a real folder handle. */
export function supportsFileSystemAccess(): boolean {
  return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', '.obsidian', '.trash', '.DS_Store']);

/** Files we read as notes. Everything else is ignored by the indexer. */
export function isNotePath(path: string): boolean {
  return /\.md$/i.test(path) && !path.startsWith('.');
}

/** Plugin files live under a dot-directory, so they are excluded from notes. */
export function isPluginPath(path: string): boolean {
  return path.startsWith('.open-obsidian/plugins/');
}

export class FileSystemVault implements VaultAdapter {
  readonly kind = 'folder' as const;

  constructor(private readonly root: FsDirectoryHandle, readonly name: string, readonly writable = true) {}

  /** Re-request read/write permission after the browser revoked it. */
  async ensurePermission(): Promise<boolean> {
    if (this.writable) return true;
    if (!this.root.requestPermission) return false;
    const status = await this.root.requestPermission({ mode: 'readwrite' });
    return status === 'granted';
  }

  async list(): Promise<string[]> {
    const found: string[] = [];
    await walk(this.root, '', found);
    return found.sort();
  }

  async read(path: string): Promise<string> {
    const handle = await resolveFile(this.root, path);
    if (!handle) throw new VaultError(`note not found: ${path}`);
    const file = await handle.getFile();
    return file.text();
  }

  async write(path: string, content: string): Promise<void> {
    if (!this.writable) throw new VaultError('this vault was opened read-only');
    const segments = splitPath(path);
    const fileName = segments.pop();
    if (!fileName) throw new VaultError(`invalid path: ${path}`);

    const dir = await ensureDirectory(this.root, segments);
    const handle = await dir.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
  }

  async create(path: string, content: string): Promise<void> {
    await this.write(path, content);
  }

  async remove(path: string): Promise<void> {
    if (!this.writable) throw new VaultError('this vault was opened read-only');
    const segments = splitPath(path);
    const fileName = segments.pop();
    if (!fileName) return;
    const dir = segments.length ? await ensureDirectory(this.root, segments) : this.root;
    await dir.removeEntry(fileName);
  }

  async exists(path: string): Promise<boolean> {
    try {
      return (await resolveFile(this.root, path)) !== null;
    } catch {
      return false;
    }
  }
}

async function walk(dir: FsDirectoryHandle, prefix: string, out: string[]): Promise<void> {
  const iterable = dir.entries() as AsyncIterable<[string, FsFileHandle | FsDirectoryHandle]>;
  for await (const [name, handle] of iterable) {
    if (SKIP_DIRECTORIES.has(name)) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      await walk(handle, path, out);
      continue;
    }
    out.push(path);
  }
}

async function ensureDirectory(root: FsDirectoryHandle, segments: string[]): Promise<FsDirectoryHandle> {
  let current = root;
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create: true });
  }
  return current;
}

async function resolveFile(root: FsDirectoryHandle, path: string): Promise<FsFileHandle | null> {
  const segments = splitPath(path);
  const fileName = segments.pop();
  if (!fileName) return null;

  let current = root;
  for (const segment of segments) {
    try {
      current = await current.getDirectoryHandle(segment);
    } catch {
      return null;
    }
  }
  try {
    return await current.getFileHandle(fileName);
  } catch {
    return null;
  }
}

function splitPath(path: string): string[] {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
}

/** In-memory vault used for the demo and for browsers without the FS API. */
export class MemoryVault implements VaultAdapter {
  readonly kind = 'memory' as const;
  readonly writable = true;
  readonly files: Map<string, string>;

  constructor(readonly name: string, files: Iterable<[string, string]> = []) {
    this.files = new Map(files);
  }

  async list(): Promise<string[]> {
    return [...this.files.keys()].sort();
  }

  async read(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new VaultError(`note not found: ${path}`);
    return content;
  }

  async write(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }

  async create(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }

  async remove(path: string): Promise<void> {
    this.files.delete(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  /** Snapshot for zip export. */
  entries(): [string, string][] {
    return [...this.files.entries()];
  }
}

export class VaultPickerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultPickerError';
  }
}

/**
 * Prompt the user for a folder. Returns null when the dialog is dismissed.
 * Throws `VaultPickerError` when the API is missing or permission is denied.
 */
export async function pickFolderVault(): Promise<FileSystemVault | null> {
  const win = globalThis as unknown as FileSystemAccessWindow;
  if (typeof win.showDirectoryPicker !== 'function') {
    throw new VaultPickerError(
      'This browser does not support the File System Access API. Chrome, Edge and Opera do; Firefox and Safari do not yet.',
    );
  }

  let handle: FsDirectoryHandle;
  try {
    handle = await win.showDirectoryPicker({ mode: 'readwrite', id: 'open-obsidian-vault' });
  } catch (error) {
    const name = (error as Error)?.name;
    if (name === 'AbortError') return null;
    throw new VaultPickerError(`could not open the folder: ${(error as Error)?.message ?? name}`);
  }

  let writable = true;
  if (handle.queryPermission) {
    const permission = await handle.queryPermission({ mode: 'readwrite' });
    writable = permission === 'granted';
  }

  return new FileSystemVault(handle, handle.name || 'Vault', writable);
}

/** Re-open a folder using a handle the browser persisted for this origin. */
export async function reopenFolderVault(): Promise<FileSystemVault | null> {
  const win = globalThis as unknown as FileSystemAccessWindow;
  if (typeof win.showDirectoryPicker !== 'function') return null;
  try {
    const handle = await win.showDirectoryPicker({ mode: 'readwrite', id: 'open-obsidian-vault' });
    const permission = handle.queryPermission ? await handle.queryPermission({ mode: 'readwrite' }) : 'granted';
    return new FileSystemVault(handle, handle.name || 'Vault', permission === 'granted');
  } catch {
    return null;
  }
}
