/**
 * Plugin manager: discovery, enable/disable, and the registry of commands and
 * sidebar views contributed by plugins.
 *
 * Failures are contained — a plugin that throws during load is recorded as an
 * error status and never takes the app with it.
 */

import { type PluginArea, type PluginAreaDecision,
  activatePlugin,
  createPluginApi,
  extractHeadings,
  HOST_VERSION,
  MetadataBus,
  type PluginApi,
  type PluginCommand,
  type PluginHostHooks,
  type PluginView,
} from '../core/pluginHost';
import { checkPluginCompatibility, parsePluginManifest } from '../core/pluginManifest';
import {
  normalizeFileDecoration,
  type FileDecoration,
  type FileDecorationKind,
  type FileDecorationProvider,
} from '../core/fileDecoration';
import type { NoteStore } from './noteStore';

export type PluginState = 'loaded' | 'error' | 'disabled' | 'invalid';

export interface PluginStatus {
  id: string;
  name: string;
  version: string;
  description: string;
  state: PluginState;
  error: string | null;
  warnings: string[];
  durationMs: number;
  enabled: boolean;
}

export interface PluginManagerState {
  statuses: PluginStatus[];
  commands: PluginCommand[];
  views: PluginView[];
  scanning: boolean;
  error: string | null;
}

const PLUGIN_ROOT = '.open-obsidian/plugins';

export class PluginManager {
  private statuses = new Map<string, PluginStatus>();
  private commands = new Map<string, PluginCommand>();
  private views = new Map<string, PluginView>();
  /** Registration order is the decoration priority: first registered wins. */
  private fileDecorationProviders = new Map<string, FileDecorationProvider>();
  readonly metadataBus = new MetadataBus();
  private listeners = new Set<() => void>();
  private disabled = new Set<string>();
  private areaRequester: ((pluginId: string, area: PluginArea, reason?: string) => Promise<PluginAreaDecision>) | null = null;
  private securityBarrier: (() => boolean) | null = null;
  private readyCallbacks: (() => void)[] = [];

  private state: PluginManagerState = {
    statuses: [],
    commands: [],
    views: [],
    scanning: false,
    error: null,
  };

  constructor(private readonly store: NoteStore) {
    // Forward vault changes to every plugin subscribed through metadataCache.
    store.onVaultEvent = (name, path) => {
      this.metadataBus.emit(name, path);
    };
  }

  setAreaRequester(fn: ((pluginId: string, area: PluginArea, reason?: string) => Promise<PluginAreaDecision>) | null): void { this.areaRequester = fn; }

  /**
   * Host-owned fail-closed guard called synchronously BEFORE any plugin code
   * runs (including scan/autoEnable and setEnabled). Returning false aborts
   * activation. Placed in PluginManager, not in React effects, so plugin
   * onload cannot race a UI lock.
   */
  setSecurityBarrier(fn: (() => boolean) | null): void {
    this.securityBarrier = fn;
  }

  private runSecurityBarrier(): boolean {
    if (!this.securityBarrier) return true;
    try {
      return this.securityBarrier() !== false;
    } catch {
      return false; // fail closed if the guard throws
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): PluginManagerState => this.state;

  /**
   * Resolve a note/folder decoration from the registered providers. Providers
   * are queried in registration order; the first valid decoration wins.
   * Throwing providers, null/undefined and invalid values are skipped.
   */
  getFileDecoration(path: string, kind: FileDecorationKind): FileDecoration | null {
    for (const [id, provider] of this.fileDecorationProviders) {
      try {
        const decoration = normalizeFileDecoration(provider(path, kind));
        if (decoration) return decoration;
      } catch (error) {
        console.warn(`[open-obsidian] file decoration provider "${id}" failed:`, error);
      }
    }
    return null;
  }

  private commit(): void {
    this.state = {
      statuses: [...this.statuses.values()].sort((a, b) => a.name.localeCompare(b.name)),
      commands: [...this.commands.values()],
      // Lava: отдаём наружу тот же namespaced-id, под которым view лежит в
      // реестре, чтобы мобильный хост группировал экраны по плагину.
      views: [...this.views.entries()].map(([id, view]) => ({ ...view, id })),
      scanning: this.state.scanning,
      error: this.state.error,
    };
    for (const listener of this.listeners) listener();
  }

  /** Host capabilities handed to each plugin. */
  private createHooks(id: string): PluginHostHooks {
    const store = this.store;
    const viewRegistry = this.views;
    const commandRegistry = this.commands;

    return {
      vaultName: () => store.getAdapter().name,

      listNotes: async () =>
        store
          .getState()
          .notes.map((note) => ({ path: note.path, name: note.path.split('/').pop() ?? note.path })),

      readNote: async (path) => {
        const note = store.getNote(path);
        if (note) return note.content;
        return store.getAdapter().read(path);
      },

      writeNote: async (path, content) => {
        await store.saveNote(path, content);
      },

      createNote: async (path, content) => {
        const record = await store.createNote(path, content);
        return record.path;
      },

      openNote: (path) => {
        if (store.getNote(path)) store.setActive(path);
      },

      getFileCache: (path) => {
        const note = store.getNote(path);
        if (!note) return null;
        return {
          path: note.path,
          frontmatter: note.frontmatter,
          tags: note.tags,
          links: note.links.map((link) => ({ target: link.target, alias: link.alias })),
          headings: extractHeadings(note.body),
          words: note.words,
          characters: note.characters,
        };
      },

      resolveLink: (target) => {
        const note = store.resolve(target);
        return note ? { path: note.path, title: note.title } : null;
      },

      registerCommand: (command) => {
        commandRegistry.set(command.id, command);
      },

      registerView: (view) => {
        viewRegistry.set(`${id}:${view.id}`, view);
      },

      registerFileDecorationProvider: (provider) => {
        if (typeof provider === 'function') this.fileDecorationProviders.set(id, provider);
      },

      metadataBus: this.metadataBus,

      getActiveFile: () => store.getState().activePath,

      onLayoutReady: (callback) => {
        this.readyCallbacks.push(callback);
      },

      requestArea: async (area, reason) => {
        if (!this.areaRequester) return { granted: false, area: 'window', reason: 'Ядро ещё не готово: обработчик области не подключён — переделывай расширение.' };
        try { return await this.areaRequester(id, area, reason); } catch (e) { return { granted: false, area: 'window', reason: 'Ядро не смогло проверить область: ' + (e instanceof Error ? e.message : String(e)) + ' — переделывай расширение.' }; }
      },

      logger: {
        log: (...args) => console.info(`[plugin:${id}]`, ...args),
        warn: (...args) => console.warn(`[plugin:${id}]`, ...args),
        error: (...args) => console.error(`[plugin:${id}]`, ...args),
        debug: (...args) => console.debug(`[plugin:${id}]`, ...args),
      },
    };
  }

  /** Scan the vault for plugins and activate every enabled one. */
  async scan(options: { autoEnable?: boolean } = {}): Promise<void> {
    const { autoEnable = true } = options;
    this.state = { ...this.state, scanning: true, error: null };
    // A rescan rebuilds every enabled plugin's registrations from scratch.
    this.fileDecorationProviders.clear();
    this.commit();

    try {
      const found = await this.store.listPlugins();
      const previous = new Map(this.statuses);
      this.statuses.clear();

      for (const record of found) {
        const parsed = parsePluginManifest(record.manifestJson, record.id);
        const previousStatus = previous.get(record.id);
        const enabled = previousStatus?.enabled ?? autoEnable;

        if (!parsed.manifest) {
          this.statuses.set(record.id, {
            id: record.id,
            name: record.id,
            version: '0.0.0',
            description: '',
            state: 'invalid',
            error: record.error ?? parsed.errors.join('; '),
            warnings: parsed.warnings,
            durationMs: 0,
            enabled: false,
          });
          continue;
        }

        const manifest = parsed.manifest;
        const base: PluginStatus = {
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          description: manifest.description,
          state: enabled ? 'loaded' : 'disabled',
          error: record.error,
          warnings: parsed.warnings,
          durationMs: 0,
          enabled,
        };

        if (!enabled) {
          this.statuses.set(record.id, base);
          continue;
        }

        const result = await this.activate(record.id, record.mainJs, record.manifestJson, parsed.warnings);
        this.statuses.set(record.id, result);
      }

      this.commit();
      this.flushLayoutReady();
    } catch (error) {
      this.state = { ...this.state, scanning: false, error: (error as Error).message };
      this.commit();
    } finally {
      this.state = { ...this.state, scanning: false };
      this.commit();
    }
  }

  private async activate(
    id: string,
    mainJs: string | null,
    manifestJson: unknown,
    warnings: string[],
  ): Promise<PluginStatus> {
    const fallback: PluginStatus = {
      id,
      name: id,
      version: '0.0.0',
      description: '',
      state: 'error',
      error: null,
      warnings,
      durationMs: 0,
      enabled: true,
    };

    if (!this.runSecurityBarrier()) {
      return { ...fallback, error: 'Плагин не активирован: защищённый сейф не удалось заблокировать', enabled: false };
    }

    if (!mainJs) {
      return { ...fallback, error: 'plugin directory has no main.js' };
    }

    const parsed = parsePluginManifest(manifestJson, id);
    if (!parsed.manifest) {
      return { ...fallback, state: 'invalid', enabled: false, error: parsed.errors.join('; ') };
    }
    const incompatible = checkPluginCompatibility(parsed.manifest.minAppVersion);
    if (incompatible) {
      return {
        ...fallback,
        id: parsed.manifest.id,
        name: parsed.manifest.name,
        version: parsed.manifest.version,
        description: parsed.manifest.description,
        error: incompatible,
        enabled: false,
      };
    }
    const desktopHost = typeof window !== 'undefined'
      && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
    if (parsed.manifest.isDesktopOnly && !desktopHost) {
      return {
        ...fallback,
        id: parsed.manifest.id,
        name: parsed.manifest.name,
        version: parsed.manifest.version,
        description: parsed.manifest.description,
        error: 'Плагин доступен только в настольной версии Lava',
        enabled: false,
      };
    }

    const hooks = this.createHooks(id);
    const result = await activatePlugin(mainJs, manifestJson, hooks, id);
    if (!result.ok) this.fileDecorationProviders.delete(id);

    return {
      id: parsed.manifest.id,
      name: parsed.manifest.name,
      version: parsed.manifest.version,
      description: parsed.manifest.description,
      state: result.ok ? 'loaded' : 'error',
      error: result.error,
      warnings: [...warnings, ...result.warnings],
      durationMs: result.durationMs,
      enabled: result.ok,
    };
  }

  /** Enable or disable a plugin by id and refresh the registry. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (enabled) this.disabled.delete(id);
    else this.disabled.add(id);

    if (enabled) {
      const records = await this.store.listPlugins();
      const record = records.find((r) => r.id === id);
      const status = record
        ? await this.activate(id, record.mainJs, record.manifestJson, [])
        : { ...this.statuses.get(id)!, state: 'error' as const, error: 'plugin not found' };
      this.statuses.set(id, { ...status, enabled: status.state === 'loaded' });
    } else {
      const existing = this.statuses.get(id);
      if (existing) this.statuses.set(id, { ...existing, enabled: false, state: 'disabled' });
      this.unregisterByPlugin(id);
    }

    this.commit();
  }

  private unregisterByPlugin(id: string): void {
    for (const key of [...this.commands.keys()]) if (key.startsWith(`${id}:`)) this.commands.delete(key);
    for (const key of [...this.views.keys()]) if (key.startsWith(`${id}:`)) this.views.delete(key);
    this.fileDecorationProviders.delete(id);
  }

  /** Tell plugins that the workspace is ready. */
  flushLayoutReady(): void {
    const pending = this.readyCallbacks;
    this.readyCallbacks = [];
    for (const callback of pending) {
      try {
        callback();
      } catch (error) {
        console.warn('[open-obsidian] plugin layout callback failed:', error);
      }
    }
  }

  /** Run a registered command by id. */
  async runCommand(id: string): Promise<unknown> {
    const command = this.commands.get(id);
    if (!command) return undefined;
    return command.callback();
  }

  reset(): void {
    this.statuses.clear();
    this.commands.clear();
    this.views.clear();
    this.fileDecorationProviders.clear();
    this.commit();
  }
}

/** Build an API object for a plugin outside the manager (used by tests/tools). */
export function buildStandaloneApi(store: NoteStore): PluginApi {
  const hooks: PluginHostHooks = {
    vaultName: () => store.getAdapter().name,
    listNotes: async () => store.getState().notes.map((n) => ({ path: n.path, name: n.path.split('/').pop() ?? n.path })),
    readNote: async (path) => store.getNote(path)?.content ?? store.getAdapter().read(path),
    writeNote: async (path, content) => {
      await store.saveNote(path, content);
    },
    createNote: async (path, content) => (await store.createNote(path, content)).path,
    openNote: (path) => store.setActive(path),
    getFileCache: (path) => {
      const note = store.getNote(path);
      return note
        ? {
            path: note.path,
            frontmatter: note.frontmatter,
            tags: note.tags,
            links: note.links.map((l) => ({ target: l.target, alias: l.alias })),
            headings: extractHeadings(note.body),
            words: note.words,
            characters: note.characters,
          }
        : null;
    },
    resolveLink: (target) => {
      const note = store.resolve(target);
      return note ? { path: note.path, title: note.title } : null;
    },
    registerCommand: () => undefined,
    registerView: () => undefined,
    metadataBus: new MetadataBus(),
    getActiveFile: () => store.getState().activePath,
    onLayoutReady: () => undefined,
    logger: console,
  };

  return createPluginApi(
    { id: 'standalone', name: 'Standalone', version: '0.0.0', description: '', author: '', minAppVersion: HOST_VERSION, isDesktopOnly: false },
    hooks,
  );
}

export { PLUGIN_ROOT };
