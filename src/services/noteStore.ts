/**
 * The note store: single source of truth for the whole UI.
 *
 * It owns the adapter, the parsed note records, the search index and the
 * backlink index, and keeps all three consistent. React subscribes through
 * `useSyncExternalStore`, so a change in one place (an edit, an import, a
 * plugin write) re-renders exactly the components that read it.
 */

import { parseFrontmatter } from '../core/frontmatter';
import { attachmentIngestBlockedMessage, AttachmentVerificationUnavailableError } from '../core/attachmentPolicy';
import { extractHeadings } from '../core/pluginHost';
import { SearchIndex, type IndexDocument, type SearchOptions, type SearchResult } from '../core/searchIndex';
import { buildGraphData, type GraphBuildOptions, type GraphData } from '../core/graph';
import {
  backlinksFor,
  buildBacklinkIndex,
  extractTags,
  extractWikiLinks,
  normalizeLinkPath,
  outgoingFor,
  resolveLink,
  type NoteIndexEntry,
  type WikiLink,
} from '../core/wikilinks';
import { isPluginPath, type VaultAdapter, type VaultKind } from './vaultAdapter';
import { createZip, readZip, sanitizeArchivePath, stripCommonRoot, type ZipEntry, type ZipLimits } from '../core/zip';

export interface NoteRecord {
  /** Vault-relative path, the stable id used by every index. */
  path: string;
  title: string;
  /** Raw file content including frontmatter. */
  content: string;
  /** Content with the frontmatter block removed. */
  body: string;
  frontmatter: Record<string, unknown>;
  frontmatterErrors: string[];
  tags: string[];
  links: WikiLink[];
  headings: { text: string; level: number }[];
  words: number;
  characters: number;
  mtime: number;
  size: number;
}

export type StoreStatus = 'loading' | 'ready' | 'error';

const ATTACHMENT_LINK_RE = /!\[\[(attachments\/[^\]|#]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\((attachments\/[^)\s]+)\)/g;

/** Attachment paths referenced by a note body (wiki embeds and markdown images). */
function attachmentPathsIn(body: string): Set<string> {
  const found = new Set<string>();
  for (const match of body.matchAll(ATTACHMENT_LINK_RE)) {
    const path = match[1] ?? match[2];
    if (path) found.add(path);
  }
  return found;
}

export interface ImportLimits {
  maxNotes: number;
  maxNoteBytes: number;
  maxAttachments: number;
  maxAttachmentBytes: number;
  maxAttachmentTotalBytes: number;
}

/** Per-type limits applied to a vault archive after the generic ZIP limits. */
export const IMPORT_LIMITS: ImportLimits = Object.freeze({
  maxNotes: 10_000,
  maxNoteBytes: 8 * 1024 * 1024,
  maxAttachments: 2_000,
  maxAttachmentBytes: 25 * 1024 * 1024,
  maxAttachmentTotalBytes: 96 * 1024 * 1024,
});

export interface ImportOptions {
  limits?: Partial<ImportLimits>;
  zipLimits?: Partial<ZipLimits>;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Импорт отменён');
  error.name = 'AbortError';
  throw error;
}

/** Vault-level notifications mirrored to plugins through `metadataCache`. */
export type VaultEvent = 'changed' | 'deleted' | 'renamed';

export interface NoteStoreState {
  status: StoreStatus;
  vaultName: string;
  vaultKind: VaultKind;
  writable: boolean;
  error: string | null;
  /** Bumped on every mutation so memoised selectors can invalidate. */
  revision: number;
  notes: NoteRecord[];
  /** Explicit folders (including empty ones) plus parents of all files; hides dot-directories. */
  folders: string[];
  activePath: string | null;
}

export interface PluginRecord {
  id: string;
  manifestJson: unknown;
  mainJs: string | null;
  error: string | null;
}

export interface TagCount {
  tag: string;
  count: number;
}

const PLUGIN_ROOT = '.open-obsidian/plugins';

export class NoteStore {
  private adapter: VaultAdapter;
  private records = new Map<string, NoteRecord>();
  private searchIndex = new SearchIndex();
  private backlinkIndex = buildBacklinkIndex([]);
  private listeners = new Set<() => void>();
  private activePath: string | null = null;
  private folders: string[] = [];
  private revision = 0;

  /** Set by the host to forward vault changes to plugin subscribers. */
  onVaultEvent: ((name: VaultEvent, path: string) => void) | null = null;

  private state: NoteStoreState = {
    status: 'loading',
    vaultName: '',
    vaultKind: 'memory',
    writable: true,
    error: null,
    revision: 0,
    notes: [],
    folders: [],
    activePath: null,
  };

  constructor(adapter: VaultAdapter) {
    this.adapter = adapter;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Read every note from the adapter and build all indexes. */
  async load(): Promise<void> {
    this.state = { ...this.state, status: 'loading', error: null, vaultName: this.adapter.name, vaultKind: this.adapter.kind, writable: this.adapter.writable };
    this.notify();

    try {
      const allPaths = await this.adapter.list();
      const paths = allPaths.filter(
        (path) => /\.md$/i.test(path) && !isPluginPath(path) && !path.split('/').some((s) => s.startsWith('.')),
      );

      this.records.clear();
      this.searchIndex.clear();

      for (const path of paths) {
        try {
          const content = await this.adapter.read(path);
          this.records.set(path, this.buildRecord(path, content, Date.now()));
        } catch {
          // A single unreadable file must not abort the whole vault load.
        }
      }

      const listedFolders = this.adapter.listFolders ? await this.adapter.listFolders() : deriveParentFolders(allPaths);
      this.folders = [...new Set(listedFolders)]
        .filter((path) => path && !path.split('/').some((part) => part.startsWith('.')))
        .sort((a, b) => a.localeCompare(b, 'ru'));
      this.rebuildIndexes();
      this.activePath = this.activePath && this.records.has(this.activePath) ? this.activePath : (this.sortedNotes()[0]?.path ?? null);
      this.commit();
    } catch (error) {
      this.state = { ...this.state, status: 'error', error: (error as Error).message };
      this.notify();
    }
  }

  /** Swap in a different vault. */
  async useAdapter(adapter: VaultAdapter): Promise<void> {
    this.adapter = adapter;
    this.activePath = null;
    await this.load();
  }

  getAdapter(): VaultAdapter {
    return this.adapter;
  }

  // ------------------------------------------------------------ subscriptions

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): NoteStoreState => this.state;

  private commit(): void {
    this.revision += 1;
    this.state = { ...this.state, status: 'ready', revision: this.revision, notes: this.sortedNotes(), folders: this.folders, activePath: this.activePath };
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  // ------------------------------------------------------------------ parsing

  private buildRecord(path: string, content: string, mtime: number): NoteRecord {
    const parsed = parseFrontmatter(content);
    const tags = collectTags(parsed.data, parsed.body);
    const body = parsed.body;

    return {
      path,
      title: titleFor(path, parsed.data),
      content,
      body,
      frontmatter: parsed.data,
      frontmatterErrors: parsed.errors,
      tags,
      links: extractWikiLinks(body),
      headings: extractHeadings(body),
      words: body.trim() === '' ? 0 : body.trim().split(/\s+/).length,
      characters: body.length,
      mtime,
      size: content.length,
    };
  }

  private sortedNotes(): NoteRecord[] {
    return [...this.records.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  private rebuildIndexes(): void {
    this.searchIndex.clear();
    const entries: NoteIndexEntry[] = [];

    for (const record of this.records.values()) {
      const doc: IndexDocument = {
        id: record.path,
        path: record.path,
        title: record.title,
        text: `${record.body}\n${stringifyValues(record.frontmatter)}`,
        tags: record.tags,
        mtime: record.mtime,
      };
      this.searchIndex.add(doc);
      entries.push({ path: record.path, title: record.title, links: record.links, tags: record.tags });
    }

    this.backlinkIndex = buildBacklinkIndex(entries);
  }

  // ------------------------------------------------------------- note CRUD

  getNote(path: string): NoteRecord | undefined {
    return this.records.get(path);
  }

  getActiveNote(): NoteRecord | undefined {
    return this.activePath ? this.records.get(this.activePath) : undefined;
  }

  setActive(path: string | null): void {
    if (this.activePath === path) return;
    this.activePath = path;
    this.commit();
    // Plugins that render views keyed to the active note need to know.
    if (path) this.onVaultEvent?.('changed', path);
  }

  /** Persist an edit. Blank paths are ignored so the UI can clear safely. */
  async saveNote(path: string, content: string): Promise<NoteRecord | null> {
    const existing = this.records.get(path);
    if (existing && existing.content === content) return existing;
    if (!this.state.writable) return existing ?? null;
    const previousAttachments = existing ? attachmentPathsIn(existing.body) : new Set<string>();

    await this.adapter.write(path, content);
    const record = this.buildRecord(path, content, existing?.mtime ?? Date.now());
    this.records.set(path, record);
    this.rebuildIndexes();
    this.commit();
    this.onVaultEvent?.('changed', path);
    const currentAttachments = attachmentPathsIn(record.body);
    const removedAttachments = new Set([...previousAttachments].filter((item) => !currentAttachments.has(item)));
    if (removedAttachments.size > 0) await this.removeUnreferencedAttachments(removedAttachments);
    return record;
  }

  async createNote(path: string, content = ''): Promise<NoteRecord> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    const target = path.endsWith('.md') ? path : `${path}.md`;
    await this.adapter.create(target, content);
    const record = this.buildRecord(target, content, Date.now());
    this.records.set(target, record);
    this.rebuildIndexes();
    this.activePath = target;
    this.commit();
    this.onVaultEvent?.('changed', target);
    return record;
  }

  async renameNote(from: string, to: string): Promise<void> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    const record = this.records.get(from);
    if (!record) throw new Error(`note not found: ${from}`);

    const target = to.endsWith('.md') ? to : `${to}.md`;
    await this.adapter.write(target, record.content);
    await this.adapter.remove(from);

    this.records.delete(from);
    this.records.set(target, this.buildRecord(target, record.content, Date.now()));
    this.rebuildIndexes();
    if (this.activePath === from) this.activePath = target;
    this.commit();
    this.onVaultEvent?.('renamed', target);
  }

  async deleteNote(path: string): Promise<void> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    const record = this.records.get(path);
    const candidates = record ? attachmentPathsIn(record.body) : new Set<string>();
    await this.adapter.remove(path);
    this.records.delete(path);
    this.rebuildIndexes();
    if (this.activePath === path) this.activePath = this.sortedNotes()[0]?.path ?? null;
    this.commit();
    this.onVaultEvent?.('deleted', path);
    await this.removeUnreferencedAttachments(candidates);
  }

  /** Remove cache files of attachments no note references any more. */
  private async removeUnreferencedAttachments(candidates: Set<string>): Promise<void> {
    const referenced = new Set<string>();
    for (const record of this.records.values()) {
      for (const item of attachmentPathsIn(record.body)) referenced.add(item);
    }
    for (const item of candidates) {
      if (referenced.has(item)) continue;
      try {
        await this.adapter.remove(item);
      } catch {
        // A missing attachment must not prevent deleting or editing a note.
      }
    }
  }

  // ------------------------------------------------------------ folders/files

  private async syncFolders(): Promise<void> {
    const listed = this.adapter.listFolders ? await this.adapter.listFolders() : deriveParentFolders(await this.adapter.list());
    this.folders = [...new Set(listed)]
      .filter((path) => path && !path.split('/').some((part) => part.startsWith('.')))
      .sort((a, b) => a.localeCompare(b, 'ru'));
  }

  async createFolder(rawPath: string): Promise<void> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    if (!this.adapter.createFolder) throw new Error('Папки не поддерживаются этим хранилищем');
    const path = normalizeFolderPath(rawPath);
    if (!path) throw new Error('Введите название папки');
    if ((await this.adapter.listFolders?.() ?? []).includes(path)) throw new Error('Такая папка уже есть');
    await this.adapter.createFolder(path);
    await this.syncFolders();
    this.commit();
  }

  async renameFolder(from: string, to: string): Promise<Array<{ from: string; to: string }>> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    if (!this.adapter.renameFolder) throw new Error('Переименование папок не поддерживается');
    const cleanFrom = normalizeFolderPath(from);
    const cleanTo = normalizeFolderPath(to);
    if (!cleanTo) throw new Error('Введите название папки');
    if (cleanFrom === cleanTo) return [];
    if ((await this.adapter.listFolders?.() ?? []).includes(cleanTo)) throw new Error('Папка с таким названием уже есть');
    const moved = [...this.records.keys()]
      .filter((path) => path.startsWith(`${cleanFrom}/`))
      .map((path) => ({ from: path, to: `${cleanTo}/${path.slice(cleanFrom.length + 1)}` }));
    await this.adapter.renameFolder(cleanFrom, cleanTo);
    await this.load();
    return moved;
  }

  async deleteFolder(path: string): Promise<void> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    if (!this.adapter.deleteFolder) throw new Error('Удаление папок не поддерживается');
    const clean = normalizeFolderPath(path);
    await this.adapter.deleteFolder(clean);
    await this.syncFolders();
    this.commit();
  }

  /** Store an image/video/file as a data URL under the vault (e.g. attachments/photo.jpg). */
  async saveAttachment(path: string, dataUrl: string): Promise<void> {
    // Local attachments are allowed and are never scanned or blocked here.
    // Moderation belongs to the future sharing boundary; this stays as the
    // single policy hook for every ingestion path (currently open).
    const blockedMessage = attachmentIngestBlockedMessage();
    if (blockedMessage) throw new AttachmentVerificationUnavailableError(blockedMessage);
    if (!this.state.writable) throw new Error('this vault is read-only');
    if (!path.startsWith('attachments/') || path.length <= 'attachments/'.length) throw new Error('Неподдерживаемый путь вложения');
    await this.adapter.write(path, dataUrl);
    await this.syncFolders();
    this.commit();
  }

  // ------------------------------------------------------------------ queries

  backlinksFor(path: string): string[] {
    return backlinksFor(this.backlinkIndex, path);
  }

  outgoingFor(path: string): string[] {
    return outgoingFor(this.backlinkIndex, path);
  }

  resolve(target: string): NoteRecord | null {
    const result = resolveLink(target, [...this.records.values()].map((r) => ({ path: r.path, title: r.title })));
    return result.note ? this.records.get(result.note.path) ?? null : null;
  }

  search(query: string, options: SearchOptions = {}): SearchResult[] {
    return this.searchIndex.search(query, options);
  }

  get indexStats(): { documents: number; terms: number; postings: number } {
    return this.searchIndex.stats();
  }

  /** Every tag in the vault with its usage count, most used first. */
  tagIndex(): TagCount[] {
    const counts = new Map<string, number>();
    for (const record of this.records.values()) {
      for (const tag of record.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /** Notes carrying a tag, including nested children such as `project/beta`. */
  notesWithTag(tag: string): NoteRecord[] {
    const needle = tag.toLowerCase();
    return this.sortedNotes().filter((record) =>
      record.tags.some((t) => t === needle || t.startsWith(`${needle}/`)),
    );
  }

  graphData(options: GraphBuildOptions = {}): GraphData {
    const entries: NoteIndexEntry[] = [...this.records.values()].map((record) => ({
      path: record.path,
      title: record.title,
      links: record.links,
      tags: record.tags,
    }));
    return buildGraphData(entries, options);
  }

  // ----------------------------------------------------------------- plugins

  /** Discover plugins in `<vault>/.open-obsidian/plugins/<id>/`. */
  async listPlugins(): Promise<PluginRecord[]> {
    const found: PluginRecord[] = [];
    let directories: string[];

    try {
      const paths = await this.adapter.list();
      directories = [
        ...new Set(
          paths
            .filter((path) => path.startsWith(`${PLUGIN_ROOT}/`))
            .map((path) => path.slice(PLUGIN_ROOT.length + 1).split('/')[0])
            .filter(Boolean),
        ),
      ];
    } catch {
      return found;
    }

    for (const id of directories.sort()) {
      try {
        const manifestRaw = await this.adapter.read(`${PLUGIN_ROOT}/${id}/manifest.json`);
        const manifestJson = JSON.parse(manifestRaw) as unknown;
        let mainJs: string | null = null;
        try {
          mainJs = await this.adapter.read(`${PLUGIN_ROOT}/${id}/main.js`);
        } catch {
          mainJs = null;
        }
        found.push({ id, manifestJson, mainJs, error: mainJs ? null : 'missing main.js' });
      } catch (error) {
        found.push({ id, manifestJson: null, mainJs: null, error: (error as Error).message });
      }
    }

    return found;
  }

  // ---------------------------------------------------------- import/export

  /** Export the whole vault, including plugin directories, as a `.zip`. */
  async exportZip(vaultName = this.adapter.name): Promise<Uint8Array> {
    const entries: { path: string; data: Uint8Array }[] = [];
    const encoder = new TextEncoder();
    const paths = await this.adapter.list();

    for (const path of paths) {
      const value = await this.adapter.read(path);
      // Attachments live in the local vault as data URLs; a backup must contain
      // the original bytes, not the base64 text wrapper.
      entries.push({ path: `${vaultName}/${path}`, data: value.startsWith('data:') ? dataUrlToBytes(value) : encoder.encode(value) });
    }

    return createZip(entries);
  }

  /**
   * Import a `.zip`. Paths are sanitised (no absolute paths, no `..`), and the
   * common wrapping folder produced by `exportZip` is removed. Hidden paths such
   * as `.open-obsidian/plugins/...` are rejected by `sanitizeArchivePath`: vault
   * import is for notes/attachments only and must never rewrite plugin code or
   * other app infrastructure. Plugins are installed only through the explicit
   * plugin-install flow.
   */
  async importZip(
    data: Uint8Array,
    options: ImportOptions = {},
  ): Promise<{ imported: string[]; skipped: string[]; conflicts: string[] }> {
    if (!this.state.writable) throw new Error('this vault is read-only');
    const limits = { ...IMPORT_LIMITS, ...options.limits };
    throwIfAborted(options.signal);

    const entries = stripCommonRoot(await readZip(data, options.zipLimits));
    throwIfAborted(options.signal);
    const imported: string[] = [];
    const skipped: string[] = [];
    const conflicts: string[] = [];
    const prepared: { safe: string; entry: ZipEntry }[] = [];
    for (const entry of entries) {
      if (entry.path.endsWith('/') || entry.path.endsWith('\\')) {
        skipped.push(entry.path);
        continue;
      }
      const safe = sanitizeArchivePath(entry.path);
      if (!safe) {
        skipped.push(entry.path);
        continue;
      }
      prepared.push({ safe, entry });
    }

    // Validate every limit before the first write so a rejected archive never
    // leaves a half-imported vault behind.
    let noteCount = 0;
    let attachmentCount = 0;
    let attachmentBytes = 0;
    for (const { safe, entry } of prepared) {
      if (isBinaryAttachmentPath(safe)) {
        attachmentCount += 1;
        attachmentBytes += entry.data.byteLength;
        if (attachmentCount > limits.maxAttachments) {
          throw new Error(`В архиве слишком много вложений: ${attachmentCount} (лимит ${limits.maxAttachments})`);
        }
        if (entry.data.byteLength > limits.maxAttachmentBytes) {
          throw new Error(`Вложение «${safe}» больше лимита ${Math.round(limits.maxAttachmentBytes / (1024 * 1024))} МБ`);
        }
        if (attachmentBytes > limits.maxAttachmentTotalBytes) {
          throw new Error(`Суммарный размер вложений больше лимита ${Math.round(limits.maxAttachmentTotalBytes / (1024 * 1024))} МБ`);
        }
      } else if (/\.md$/i.test(safe)) {
        noteCount += 1;
        if (noteCount > limits.maxNotes) {
          throw new Error(`В архиве слишком много заметок: ${noteCount} (лимит ${limits.maxNotes})`);
        }
        if (entry.data.byteLength > limits.maxNoteBytes) {
          throw new Error(`Заметка «${safe}» больше лимита ${Math.round(limits.maxNoteBytes / (1024 * 1024))} МБ`);
        }
      }
    }

    // Vault import is additive: existing notes and attachments are never
    // overwritten by an archive. Compare case-insensitively so a Windows/macOS
    // filesystem cannot silently replace a differently-cased file either.
    const occupied = new Set((await this.adapter.list()).map((path) => path.toLowerCase()));

    for (let index = 0; index < prepared.length; index += 1) {
      throwIfAborted(options.signal);
      const { safe, entry } = prepared[index];
      const collisionKey = safe.toLowerCase();
      if (occupied.has(collisionKey)) {
        conflicts.push(safe);
        options.onProgress?.(index + 1, prepared.length);
        continue;
      }
      if (isBinaryAttachmentPath(safe)) {
        await this.adapter.write(safe, bytesToDataUrl(entry.data, mimeForPath(safe)));
      } else {
        const decoder = new TextDecoder();
        await this.adapter.write(safe, decoder.decode(entry.data));
      }
      occupied.add(collisionKey);
      imported.push(safe);
      options.onProgress?.(index + 1, prepared.length);
    }

    throwIfAborted(options.signal);
    await this.load();
    return { imported, skipped, conflicts };
  }

  /** Rebuild everything from disk without changing the adapter. */
  async refresh(): Promise<void> {
    await this.load();
  }
}

function titleFor(path: string, frontmatter: Record<string, unknown>): string {
  const declared = frontmatter.title ?? frontmatter.name;
  if (typeof declared === 'string' && declared.trim() !== '') return declared.trim();
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/i, '');
}

/** Merge frontmatter tags with inline `#tags` found in the body. */
function collectTags(frontmatter: Record<string, unknown>, body: string): string[] {
  const tags = new Set<string>();

  const declared = frontmatter.tags;
  if (Array.isArray(declared)) {
    for (const value of declared) {
      if (typeof value === 'string') {
        for (const tag of splitTagString(value)) tags.add(tag);
      }
    }
  } else if (typeof declared === 'string') {
    for (const tag of splitTagString(declared)) tags.add(tag);
  }

  for (const ref of extractTags(body)) tags.add(ref.tag);

  return [...tags].sort();
}

function splitTagString(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((tag) => tag.replace(/^#/, '').trim())
    .filter((tag) => tag !== '' && /^[\p{L}\p{N}_/-]+$/u.test(tag));
}

function stringifyValues(data: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    parts.push(key);
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) parts.push(...value.map((v) => String(v)));
    else if (typeof value === 'object') parts.push(JSON.stringify(value));
    else parts.push(String(value));
  }
  return parts.join(' ');
}

/** Stable sort key so the UI ordering does not depend on load order. */
export function sortNotesByTitle(notes: readonly NoteRecord[]): NoteRecord[] {
  return [...notes].sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
}

const BINARY_PATH = /\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|avi|mkv|mp3|wav|ogg|pdf)$/i;
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  bmp: 'image/bmp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  m4v: 'video/x-m4v', avi: 'video/x-msvideo', mkv: 'video/x-matroska', mp3: 'audio/mpeg',
  wav: 'audio/wav', ogg: 'audio/ogg', pdf: 'application/pdf',
};

function normalizeFolderPath(raw: string): string {
  const parts = raw.replace(/\\/g, '/').split('/').map((part) => part.trim()).filter(Boolean);
  if (parts.some((part) => part === '.' || part === '..' || part.startsWith('.'))) throw new Error('Недопустимое имя папки');
  return parts.join('/');
}

function deriveParentFolders(paths: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    let index = path.lastIndexOf('/');
    while (index > 0) {
      const folder = path.slice(0, index);
      if (folder.split('/').some((part) => part.startsWith('.'))) break;
      folders.add(folder);
      index = folder.lastIndexOf('/');
    }
  }
  return [...folders];
}

function isBinaryAttachmentPath(path: string): boolean {
  return path.startsWith('attachments/') || BINARY_PATH.test(path);
}

function mimeForPath(path: string): string {
  const ext = (path.split('.').pop() ?? '').toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return new TextEncoder().encode(dataUrl);
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!meta.includes(';base64')) return new TextEncoder().encode(decodeURIComponent(payload));
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export { normalizeLinkPath };
