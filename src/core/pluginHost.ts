/**
 * Plugin runtime.
 *
 * A plugin is a CommonJS-style `main.js` inside
 * `<vault>/.open-obsidian/plugins/<id>/`. The host builds an API object, calls
 * the plugin's `onload`, and keeps whatever the plugin registers.
 *
 * ## On the sandbox
 * Plugin code is compiled with a function whose parameters shadow every global
 * the host does not want to hand over (`window`, `document`, `fetch`,
 * `localStorage`, `Function`, …). That removes the accidental-footgun and
 * casual-escape cases. It is **not a security boundary**: a determined script
 * can still reach the real global object, and activation runs on the main
 * thread. Plugins are treated as trusted code that the vault owner installed —
 * the same trust model as any local application. `sandboxNotes()` returns the
 * user-facing wording for this, and the README repeats it.
 */

import type { PluginManifest } from './pluginManifest';
import { parsePluginManifest } from './pluginManifest';
import type { LinkableNote } from './wikilinks';
import type { FileDecorationProvider } from './fileDecoration';

export type { FileDecoration, FileDecorationKind, FileDecorationProvider, FileDecorationValue } from './fileDecoration';

export const HOST_VERSION = '0.2.0';

export interface PluginCommand {
  /** Command id, namespaced by the plugin when registered. */
  id: string;
  name: string;
  callback: () => unknown | Promise<unknown>;
}

/** An action contributed by a plugin to a core-rendered view menu. */
export interface PluginViewAction {
  id: string;
  label: string;
  icon?: string;
  onSelect: () => void | Promise<void>;
}

export interface PluginView {
  id: string;
  name: string;
  icon?: string;
  render: (container: HTMLElement) => void | Promise<void>;
  /**
   * Actions for the core-rendered "+" menu in this view. The host owns chip
   * layout, colors, animation and the FAB; the plugin only supplies content
   * and the click handler. An empty/omitted list hides "+" in this view.
   */
  actions?: PluginViewAction[] | (() => PluginViewAction[]);
  /**
   * Actions for the core-rendered top-right "⋮" menu of this view. The host
   * owns the button and bottom sheet; the plugin only supplies labels, icons
   * and handlers (for example, open its own settings inside the container).
   */
  menu?: PluginViewAction[] | (() => PluginViewAction[]);
}

export type MetadataEvent = 'changed' | 'resolve' | 'deleted' | 'renamed';

/**
 * Shared event bus for `metadataCache` notifications.
 * One bus is owned by the host, so every plugin subscribing through the API
 * receives the same notifications.
 */
export class MetadataBus {
  private listeners = new Map<MetadataEvent, Set<(path: string) => void>>();

  on(name: MetadataEvent, callback: (path: string) => void): () => void {
    const set = this.listeners.get(name) ?? new Set();
    set.add(callback);
    this.listeners.set(name, set);
    return () => this.off(name, callback);
  }

  off(name: MetadataEvent, callback: (path: string) => void): void {
    this.listeners.get(name)?.delete(callback);
  }

  emit(name: MetadataEvent, path: string): void {
    for (const callback of this.listeners.get(name) ?? []) {
      try {
        callback(path);
      } catch (error) {
        console.warn('[open-obsidian] a metadataCache listener threw:', error);
      }
    }
  }

  get listenerCount(): number {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

export interface VaultFileApi {
  path: string;
  name: string;
}

export type PluginArea = 'window' | 'workspace';
export interface PluginAreaDecision { granted: boolean; area: PluginArea; reason: string; }

export interface PluginApi {
  version: string;
  /** Read, write, list and search note files. */
  vault: {
    getName(): string;
    list(): Promise<VaultFileApi[]>;
    read(path: string): Promise<string>;
    write(path: string, content: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    /** Open a note in the main editor. */
    open(path: string): Promise<void>;
    /** Create a new note and return its path. */
    create(path: string, content?: string): Promise<string>;
  };
  /** Parsed properties, links and tags, with change events. */
  metadataCache: {
    getFileCache(path: string): PluginFileCache | null;
    getFirstLinkpathDest(target: string, sourcePath?: string): LinkableNote | null;
    on(name: MetadataEvent, callback: (path: string) => void): () => void;
    off(name: MetadataEvent, callback: (path: string) => void): void;
  };
  /** Commands, sidebar views and layout helpers. */
  workspace: {
    addCommand(command: Omit<PluginCommand, 'id'> & { id?: string }): string;
    registerView(view: PluginView): void;
    /**
     * Register one synchronous provider for note/folder decorations in the
     * core file tree. A second call from the same plugin replaces its provider.
     * Returned icon/color values are validated by the host.
     */
    registerFileDecorationProvider(provider: FileDecorationProvider): void;
    getActiveFile(): string | null;
    openLinkText(target: string): Promise<void>;
    onLayoutReady(callback: () => void): void;
    /** Попросить ядро показать текущий экран в окне или во всей рабочей области. Решение окончательное — за ядром. */
    requestArea(area: PluginArea, reason?: string): Promise<PluginAreaDecision>;
  };
  /** Небольшое личное хранилище плагина (настройки, позиция чтения).
   *  Ключи изолированы по id плагина; значения — JSON-сериализуемые. */
  storage: {
    get<T = unknown>(key: string): T | null;
    set(key: string, value: unknown): void;
    remove(key: string): void;
  };
  /** Plugin-scoped console, prefixed with the plugin id. */
  console: Pick<Console, 'log' | 'warn' | 'error' | 'debug'>;
}

export interface PluginFileCache {
  path: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: { target: string; alias: string | null }[];
  headings: { text: string; level: number }[];
  /** Whitespace-separated word count of the note body. */
  words: number;
  /** Character count of the note body. */
  characters: number;
}

export interface PluginModule {
  onload?: () => unknown;
  onunload?: () => unknown;
}

/** Everything the host provides so a plugin can act on the app. */
export interface PluginHostHooks {
  vaultName(): string;
  listNotes(): Promise<VaultFileApi[]>;
  readNote(path: string): Promise<string>;
  writeNote(path: string, content: string): Promise<void>;
  createNote(path: string, content: string): Promise<string>;
  openNote(path: string): void;
  getFileCache(path: string): PluginFileCache | null;
  resolveLink(target: string): LinkableNote | null;
  registerCommand(command: PluginCommand): void;
  registerView(view: PluginView): void;
  /** Optional so standalone/test API hosts can omit the file-tree registry. */
  registerFileDecorationProvider?(provider: FileDecorationProvider): void;
  /** Shared bus used to deliver `metadataCache` events to this plugin. */
  metadataBus: MetadataBus;
  getActiveFile(): string | null;
  onLayoutReady(callback: () => void): void;
  requestArea?(area: PluginArea, reason?: string): Promise<PluginAreaDecision>;
  logger: Pick<Console, 'log' | 'warn' | 'error' | 'debug'>;
}

export interface ActivationResult {
  ok: boolean;
  manifest: PluginManifest | null;
  error: string | null;
  warnings: string[];
  /** Seconds spent inside `onload`. */
  durationMs: number;
}

const ACTIVATION_TIMEOUT_MS = 5000;
const GLOBALS_TO_SHADOW = [
  'window',
  'document',
  'globalThis',
  'self',
  'top',
  'parent',
  'frames',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'Worker',
  'SharedWorker',
  'navigator',
  'location',
  'Notification',
  'eval',
  'Function',
  'importScripts',
  'postMessage',
  'open',
];

/** Human-readable sandbox disclosure, reused by the UI and the docs. */
export function sandboxNotes(): string {
  return (
    'Plugins run in a capability-restricted scope: no DOM, network, or storage globals are passed in. ' +
    'This is not a security boundary — install only plugins you trust.'
  );
}

/** Build the API object handed to a plugin. */
export function createPluginApi(manifest: PluginManifest, hooks: PluginHostHooks): PluginApi {
  const commands = new Map<string, string>();
  const prefix = (id: string): string => `${manifest.id}:${id}`;
  const storagePrefix = `lava-plugin:${manifest.id}:`;
  const memoryStorage = new Map<string, string>();
  const hostStorage = (): Storage | null => {
    try {
      return (globalThis as { localStorage?: Storage }).localStorage ?? null;
    } catch {
      return null;
    }
  };
  const storageGet = <T = unknown>(key: string): T | null => {
    const k = storagePrefix + key;
    let raw: string | null = null;
    try {
      raw = hostStorage()?.getItem(k) ?? memoryStorage.get(k) ?? null;
    } catch {
      raw = memoryStorage.get(k) ?? null;
    }
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };
  const storageSet = (key: string, value: unknown): void => {
    const k = storagePrefix + key;
    let raw: string;
    try {
      raw = JSON.stringify(value) ?? 'null';
    } catch {
      return;
    }
    memoryStorage.set(k, raw);
    try {
      hostStorage()?.setItem(k, raw);
    } catch {
      /* хранилище может быть недоступно — остаётся память на сессию */
    }
  };
  const storageRemove = (key: string): void => {
    const k = storagePrefix + key;
    memoryStorage.delete(k);
    try {
      hostStorage()?.removeItem(k);
    } catch {
      /* ignore */
    }
  };

  return {
    version: HOST_VERSION,

    vault: {
      getName: () => hooks.vaultName(),
      list: () => hooks.listNotes(),
      read: (path) => hooks.readNote(path),
      write: (path, content) => hooks.writeNote(path, content),
      exists: async (path) => {
        const files = await hooks.listNotes();
        return files.some((f) => f.path === path);
      },
      open: async (path) => hooks.openNote(path),
      create: (path, content = '') => hooks.createNote(path, content),
    },

    metadataCache: {
      getFileCache: (path) => hooks.getFileCache(path),
      getFirstLinkpathDest: (target) => hooks.resolveLink(target),
      on: (name, callback) => {
        hooks.logger.debug?.(`[${manifest.id}] subscribed to metadataCache.${name}`);
        return hooks.metadataBus.on(name, callback);
      },
      off: (name, callback) => hooks.metadataBus.off(name, callback),
    },

    storage: {
      get: storageGet,
      set: storageSet,
      remove: storageRemove,
    },

    workspace: {
      addCommand: (command) => {
        const id = prefix(command.id ?? command.name);
        commands.set(id, command.name);
        hooks.registerCommand({
          id,
          name: command.name,
          callback: async () => command.callback(),
        });
        return id;
      },
      registerView: (view) => hooks.registerView(view),
      registerFileDecorationProvider: (provider) => {
        if (typeof provider === 'function') hooks.registerFileDecorationProvider?.(provider);
      },
      getActiveFile: () => hooks.getActiveFile(),
      openLinkText: async (target) => {
        const resolved = hooks.resolveLink(target);
        if (resolved) hooks.openNote(resolved.path);
      },
      onLayoutReady: (callback) => hooks.onLayoutReady(callback),
      requestArea: async (area, reason) => hooks.requestArea ? hooks.requestArea(area, reason) : { granted: false, area: 'window', reason: 'Ядро не подключило обработчик области.' },
    },

    console: {
      log: (...args: unknown[]) => hooks.logger.log(`[${manifest.id}]`, ...args),
      warn: (...args: unknown[]) => hooks.logger.warn(`[${manifest.id}]`, ...args),
      error: (...args: unknown[]) => hooks.logger.error(`[${manifest.id}]`, ...args),
      debug: (...args: unknown[]) => hooks.logger.debug?.(`[${manifest.id}]`, ...args),
    },
  };
}

/**
 * Compile and run a plugin's `main.js`.
 * Returns a result object instead of throwing, so a broken plugin degrades to a
 * red error card in the plugin panel rather than taking the app down.
 */
export async function activatePlugin(
  source: string,
  manifestJson: unknown,
  hooks: PluginHostHooks,
  directoryId?: string,
): Promise<ActivationResult> {
  const started = Date.now();
  const parsed = parsePluginManifest(manifestJson, directoryId);

  if (!parsed.manifest) {
    return {
      ok: false,
      manifest: null,
      error: parsed.errors.join('; '),
      warnings: parsed.warnings,
      durationMs: Date.now() - started,
    };
  }

  const manifest = parsed.manifest;
  const api = createPluginApi(manifest, hooks);
  const warnings = [...parsed.warnings];

  const names = GLOBALS_TO_SHADOW;
  const shadowValues = names.map(() => undefined);

  let exports: PluginModule | (() => unknown) | undefined;
  const moduleShim: { exports: unknown } = { exports: {} };

  const requireShim = (specifier: string): never => {
    throw new Error(`open-obsidian plugins cannot require("${specifier}")`);
  };

  try {
    // eslint-disable-next-line no-new-func
    const factory = new Function(
      'module',
      'exports',
      'require',
      'app',
      'addCommand',
      'console',
      ...names,
      `${source}\n//# sourceURL=open-obsidian-plugin:${manifest.id}/main.js`,
    );

    factory(
      moduleShim,
      moduleShim.exports,
      requireShim,
      api,
      api.workspace.addCommand,
      api.console,
      ...shadowValues,
    );

    exports = moduleShim.exports as PluginModule | (() => unknown) | undefined;
  } catch (error) {
    return {
      ok: false,
      manifest,
      error: `plugin failed to load: ${(error as Error).message}`,
      warnings,
      durationMs: Date.now() - started,
    };
  }

  if (!exports || (typeof exports !== 'object' && typeof exports !== 'function')) {
    return {
      ok: false,
      manifest,
      error: 'plugin main.js did not export a module object or a function',
      warnings,
      durationMs: Date.now() - started,
    };
  }

  const entry = typeof exports === 'function' ? ({ onload: exports } as PluginModule) : (exports as PluginModule);

  try {
    await withTimeout(
      Promise.resolve(typeof entry.onload === 'function' ? entry.onload() : undefined),
      ACTIVATION_TIMEOUT_MS,
      `onload did not settle within ${ACTIVATION_TIMEOUT_MS}ms`,
    );
  } catch (error) {
    return {
      ok: false,
      manifest,
      error: `plugin onload failed: ${(error as Error).message}`,
      warnings,
      durationMs: Date.now() - started,
    };
  }

  return { ok: true, manifest, error: null, warnings, durationMs: Date.now() - started };
}

/** Run a plugin's `onunload`, swallowing errors — unloading must never throw. */
export function deactivatePlugin(exports: unknown): string | null {
  if (!exports || typeof exports !== 'object') return null;
  const onunload = (exports as PluginModule).onunload;
  if (typeof onunload !== 'function') return null;
  try {
    onunload();
    return null;
  } catch (error) {
    return `plugin onunload failed: ${(error as Error).message}`;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Extract headings for the outline and for `metadataCache`. */
export function extractHeadings(source: string): { text: string; level: number }[] {
  const headings: { text: string; level: number }[] = [];
  const withoutCode = source.replace(/^\s{0,3}(`{3,}|~{3,})[\s\S]*?^\s{0,3}\1\s*$/gm, '');
  for (const line of withoutCode.split('\n')) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match) headings.push({ text: match[2], level: match[1].length });
  }
  return headings;
}
