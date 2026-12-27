import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ChangeEvent as ReactChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { IMPORT_LIMITS, NoteStore, type NoteRecord } from './services/noteStore';
import { MemoryVault } from './services/vaultAdapter';
import { PersistentVault } from './services/persistentVault';
import { SecretVault } from './services/secretVault';
import { SAMPLE_VAULT, SAMPLE_VAULT_NAME } from './core/sampleVault';
import { IdbStore, loadPreferences, savePreferences, type CssSnippet, type Preferences } from './core/idb';
import { readBlobBytesLimited } from './core/fileRead';
import { stringifyFrontmatter } from './core/frontmatter';
import { legendGreeting } from './core/greeting';
import { attachmentIngestBlockedMessage, AttachmentVerificationUnavailableError } from './core/attachmentPolicy';
import { AppSheets } from './components/AppSheets';
import { FileDecorationIcon } from './components/FileDecorationIcon';
import { SelectionFormatBar } from './components/SelectionFormatBar';
import { AtomicCodeMirrorEditor, wikiLinks } from '@atomic-editor/editor';
import { PluginManager } from './services/pluginManager';
import { PluginViewHost } from './components/PluginPanel';
import { parsePluginManifest } from './core/pluginManifest';
import {
  readResponseBytesLimited,
  verifyCatalogArtifactBytes,
  verifyCatalogArtifactMetadata,
} from './core/pluginIntegrity';
import { DEFAULT_ZIP_LIMITS, readZip, sanitizeArchivePath, stripCommonRoot } from './core/zip';
import { type PluginView, type PluginViewAction, type PluginArea, type PluginAreaDecision } from './core/pluginHost';

import {
  type ViewMode,
  type FolderSort,
  type DrawerMode,
  type ThemeMode,
  type AccentName,
  type FolderNode,
  type NoteBlock,
  type SheetKind,
  type HistoryState,
  type TabState,
  type ToastState,
  type CommandItem,
  type IconName,
  type CatalogEntry,
  extractAttachmentPaths,
  displayNoteBlocks,
  serializeNoteBlocks,
  fileToDataUrl,
  Icon,
  pluginIcon,
  ACCENTS,
  sanitizeTitle,
  plural,
  propertyText,
  parsePropertyValue,
  sheetTitle,
  Snippet,
  InlineTitle,
} from './appSupport';

export default function App() {
  const idb = useMemo(() => new IdbStore({ dbName: 'lava' }), []);
  const store = useMemo(() => new NoteStore(new MemoryVault('(empty)')), []);
  const plugins = useMemo(() => new PluginManager(store), [store]);
  const safeMode = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('safe') === 'secrets';
    } catch {
      return false;
    }
  }, []);
  const vaultState = useSyncExternalStore(store.subscribe, store.getState);
  const pluginState = useSyncExternalStore(plugins.subscribe, plugins.getState);
  const secretVault = useMemo(() => {
    const vault = new SecretVault(idb, {
      hasLegacyPlugins: () => !safeMode && plugins.getState().statuses.length > 0,
    });
    void vault.initialize();
    return vault;
  }, [idb, plugins, safeMode]);
  const secretState = useSyncExternalStore(secretVault.subscribe, secretVault.getState);
  const enterSafeMode = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('safe', 'secrets');
    window.location.assign(url.toString());
  }, []);
  const exitSafeMode = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete('safe');
    window.location.assign(url.toString());
  }, []);
  // Core-level fail-closed barrier: BEFORE any plugin activation (including
  // scan/autoEnable and install flows) synchronously lock the secret vault.
  // This runs inside PluginManager.activate, not merely in a React effect
  // after plugin code could already have executed.
  useEffect(() => {
    plugins.setSecurityBarrier(() => {
      secretVault.lock();
      return secretVault.getState().status !== 'unlocked';
    });
    return () => plugins.setSecurityBarrier(null);
  }, [plugins, secretVault]);

  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<{ phase: 'reading' | 'writing'; completed: number; total: number } | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('files');
  const [drawerQuery, setDrawerQuery] = useState('');
  const [fileFilter, setFileFilter] = useState('');
  const [showFileFilter, setShowFileFilter] = useState(false);
  const [autoReveal, setAutoReveal] = useState(true);
  const [drawerMenuOpen, setDrawerMenuOpen] = useState(false);
  const [modeChipsOpen, setModeChipsOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [selectedProperty, setSelectedProperty] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState<string[]>([]);
  const [pinned, setPinned] = useState<string[]>([]);
  const [folderSort, setFolderSort] = useState<FolderSort>('name-asc');
  const [collapsedFolders, setCollapsedFolders] = useState<string[]>([]);
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const [attachmentUrls, setAttachmentUrls] = useState<Record<string, string>>({});
  const [attachmentAccept, setAttachmentAccept] = useState('image/*,video/*');
  const [view, setView] = useState<ViewMode>('edit');
  const [chromeHidden, setChromeHidden] = useState(false);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [quickQuery, setQuickQuery] = useState('');
  const [quickIndex, setQuickIndex] = useState(0);
  const [commandQuery, setCommandQuery] = useState('');
  const [commandIndex, setCommandIndex] = useState(0);
  const [graphOpen, setGraphOpen] = useState(false);
  const [linkByTags, setLinkByTags] = useState(false);
  const [showUnresolved, setShowUnresolved] = useState(true);
  const [themeMode, setThemeMode] = useState<ThemeMode>('dark');
  const [accent, setAccent] = useState<AccentName>('slate');
  const [cssSnippets, setCssSnippets] = useState<CssSnippet[]>([]);
  const [editorFontSize, setEditorFontSize] = useState(18);
  const [showProperties, setShowProperties] = useState(true);
  const [moveFolder, setMoveFolder] = useState('');
  const [propertyKey, setPropertyKey] = useState('');
  const [propertyValue, setPropertyValue] = useState('');
  const [pluginStates, setPluginStates] = useState<Record<string, 'enabled' | 'disabled'>>({});
  const [pluginCatalog, setPluginCatalog] = useState<CatalogEntry[]>([]);
  const [pluginCatalogLoading, setPluginCatalogLoading] = useState(false);
  const [pluginCatalogError, setPluginCatalogError] = useState<string | null>(null);
  const [pluginViewId, setPluginViewId] = useState<string | null>(null);
  const [homeViewId, setHomeViewId] = useState<string>('');
  const [systemDark, setSystemDark] = useState(
    () => typeof window === 'undefined' || !window.matchMedia('(prefers-color-scheme: light)').matches,
  );
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const [toast, setToast] = useState<ToastState | null>(null);
  const [nav, setNav] = useState<HistoryState>({ stack: [], index: -1 });
  const [inactiveTabs, setInactiveTabs] = useState<TabState[]>([]);
  const [activeTabId, setActiveTabId] = useState('tab-main');

  const prefsRef = useRef<Preferences>({});
  const pendingSaves = useRef(new Map<string, string>());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const commandInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const chromeHiddenRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const downScrollRef = useRef(0);
  const pendingImmersiveRef = useRef(false);
  const gestureActiveRef = useRef(false);
  const pullStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  const activeNote = vaultState.activePath ? store.getNote(vaultState.activePath) ?? null : null;
  const readOnly = !vaultState.writable;
  const theme: 'dark' | 'light' = themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode;
  const attachmentLinks = useMemo(() => extractAttachmentPaths(activeNote?.body ?? ''), [activeNote?.body]);
  const noteBlocks = useMemo(() => displayNoteBlocks(activeNote?.body ?? ''), [activeNote?.body]);
  const [activeTextBlock, setActiveTextBlock] = useState<number | null>(null);
  useEffect(() => {
    setActiveTextBlock(null);
  }, [activeNote?.path]);

  useEffect(() => {
    let cancelled = false;
    if (attachmentLinks.length === 0) {
      setAttachmentUrls({});
      return;
    }
    void (async () => {
      const next: Record<string, string> = {};
      const adapter = store.getAdapter();
      for (const path of attachmentLinks) {
        try {
          const value = await adapter.read(path);
          if (value.startsWith('data:')) next[path] = value;
        } catch {
          // A missing attachment must not break the note.
        }
      }
      if (!cancelled) setAttachmentUrls(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [attachmentLinks, store, vaultState.revision]);

  /* ----------------------------------------------------------------- toast */

  const showToast = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ message, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  // Obsidian Mobile 1.11+ скрывает навигацию при прокрутке вниз и возвращает её
  // при прокрутке вверх или касании. В полноэкранном режиме (1.11.7) скрывается
  // и системная строка состояния. Для веба последнее доступно только через
  // Fullscreen API: запрос разрешён лишь из пользовательского жеста (pointerup/
  // touchend), поэтому ставим его в очередь при скрытии панелей.
  const enterImmersive = useCallback(() => {
    if (typeof document === 'undefined' || document.fullscreenElement || !document.fullscreenEnabled) return;
    if (typeof window === 'undefined' || !window.matchMedia?.('(pointer: coarse)').matches) return;
    const root = document.documentElement;
    if (typeof root.requestFullscreen !== 'function') return;
    try {
      const result = root.requestFullscreen({ navigationUI: 'hide' });
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
    } catch {
      /* браузер без Fullscreen API — панели Lava всё равно скрыты */
    }
  }, []);

  const hideChrome = useCallback(() => {
    if (chromeHiddenRef.current) return;
    chromeHiddenRef.current = true;
    setChromeHidden(true);
    downScrollRef.current = 0;
    pendingImmersiveRef.current = gestureActiveRef.current;
  }, []);

  const showChrome = useCallback(() => {
    chromeHiddenRef.current = false;
    pendingImmersiveRef.current = false;
    downScrollRef.current = 0;
    setChromeHidden(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    }
  }, []);

  const handleNoteScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const y = Math.max(0, el.scrollTop);
    const delta = y - lastScrollTopRef.current;
    lastScrollTopRef.current = y;
    if (!activeNote || sheet || drawerOpen || graphOpen || pluginViewId) return;
    if (y <= 0) {
      if (chromeHiddenRef.current) showChrome();
      downScrollRef.current = 0;
      return;
    }
    if (delta > 0.5) {
      downScrollRef.current += delta;
      if (downScrollRef.current >= 8 && !chromeHiddenRef.current) hideChrome();
    } else if (delta < -0.5) {
      downScrollRef.current = 0;
      if (chromeHiddenRef.current) showChrome();
    }
  }, [activeNote, sheet, drawerOpen, graphOpen, pluginViewId, hideChrome, showChrome]);

  const handleContentClick = useCallback(() => {
    if (chromeHiddenRef.current) showChrome();
  }, [showChrome]);

  // Pull-down в самом начале заметки открывает палитру команд — как в Obsidian.
  const handleContentTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    pullStartRef.current = null;
    if (!activeNote || sheet || drawerOpen || graphOpen || pluginViewId || event.touches.length !== 1) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) return;
    const touch = event.touches[0];
    pullStartRef.current = { x: touch.clientX, y: touch.clientY };
  }, [activeNote, sheet, drawerOpen, graphOpen, pluginViewId]);

  const handleContentTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    const start = pullStartRef.current;
    if (!start) return;
    const el = scrollRef.current;
    if (!el) { pullStartRef.current = null; return; }
    const touch = event.touches[0];
    if (!touch) return;
    const dy = touch.clientY - start.y;
    const dx = touch.clientX - start.x;
    if (el.scrollTop > 0 || dy < -6 || Math.abs(dx) > Math.abs(dy)) {
      pullStartRef.current = null;
      return;
    }
    if (dy >= 72) {
      pullStartRef.current = null;
      try { navigator.vibrate?.(8); } catch { /* вибрация не обязательна */ }
      setSheet('commands');
    }
  }, []);

  const handleContentTouchCancel = useCallback(() => {
    pullStartRef.current = null;
  }, []);

  useEffect(() => {
    const onGestureStart = () => { gestureActiveRef.current = true; };
    const onGestureEnd = () => {
      const shouldEnter = pendingImmersiveRef.current && chromeHiddenRef.current;
      pendingImmersiveRef.current = false;
      gestureActiveRef.current = false;
      if (shouldEnter) enterImmersive();
    };
    const options: AddEventListenerOptions = { passive: true };
    window.addEventListener('pointerdown', onGestureStart, options);
    window.addEventListener('touchstart', onGestureStart, options);
    window.addEventListener('pointerup', onGestureEnd, options);
    window.addEventListener('touchend', onGestureEnd, options);
    window.addEventListener('touchcancel', onGestureEnd, options);
    window.addEventListener('keyup', onGestureEnd, options);
    return () => {
      window.removeEventListener('pointerdown', onGestureStart, options);
      window.removeEventListener('touchstart', onGestureStart, options);
      window.removeEventListener('pointerup', onGestureEnd, options);
      window.removeEventListener('touchend', onGestureEnd, options);
      window.removeEventListener('touchcancel', onGestureEnd, options);
      window.removeEventListener('keyup', onGestureEnd, options);
    };
  }, [enterImmersive]);

  useEffect(() => {
    const onFullscreenChange = () => {
      // Пользователь вышел из полноэкранного режима (например, кнопкой «Назад») —
      // возвращаем навигацию, чтобы экран не остался без выхода.
      if (!document.fullscreenElement && chromeHiddenRef.current) {
        chromeHiddenRef.current = false;
        pendingImmersiveRef.current = false;
        downScrollRef.current = 0;
        setChromeHidden(false);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  /* ---------------------------------------------------------------- saving */

  const flushSaves = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const batch = [...pendingSaves.current.entries()];
    pendingSaves.current.clear();
    for (const [path, content] of batch) {
      try {
        await store.saveNote(path, content);
      } catch (err) {
        showToast(`Не удалось сохранить: ${(err as Error).message}`, 'error');
      }
    }
  }, [store, showToast]);

  const handleChange = useCallback(
    (path: string, content: string) => {
      pendingSaves.current.set(path, content);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void flushSaves();
      }, 350);
    },
    [flushSaves],
  );

  // В редакторе показываем только тело заметки без YAML-шапки: свойства
  // выводятся отдельным блоком, как в Obsidian. При сохранении шапка
  // прикрепляется обратно без изменений.
  const handleEditorChange = useCallback(
    (path: string, nextBody: string) => {
      const note = store.getNote(path);
      if (!note) return;
      const prefix = note.content.slice(0, note.content.length - note.body.length);
      handleChange(path, prefix + nextBody);
    },
    [store, handleChange],
  );

  useEffect(() => {
    const flush = (): void => {
      if (pendingSaves.current.size > 0) void flushSaves();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [flushSaves]);

  // Preview переключает чекбоксы задач через это событие.
  useEffect(() => {
    const onReplace = (event: Event): void => {
      const detail = (event as CustomEvent<{ path: string; content: string }>).detail;
      if (detail?.path) handleChange(detail.path, detail.content);
    };
    window.addEventListener('open-obsidian:replace-note', onReplace);
    return () => window.removeEventListener('open-obsidian:replace-note', onReplace);
  }, [handleChange]);

  /* -------------------------------------------------------------- bootstrap */

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const vault = new PersistentVault(
          idb,
          SAMPLE_VAULT_NAME,
          SAMPLE_VAULT.map((file) => [file.path, file.content] as [string, string]),
        );
        await vault.open();
        if (cancelled) return;
        await store.useAdapter(vault);
        const prefs = await loadPreferences(idb);
        if (cancelled) return;
        prefsRef.current = prefs;
        if (prefs.theme) setThemeMode(prefs.theme);
        else if (prefs.themeMode) setThemeMode(prefs.themeMode);
        if (prefs.accent) setAccent(prefs.accent);
        if (typeof prefs.editorFontSize === 'number') setEditorFontSize(prefs.editorFontSize);
        if (typeof prefs.showProperties === 'boolean') setShowProperties(prefs.showProperties);
        if (typeof prefs.showUnresolved === 'boolean') setShowUnresolved(prefs.showUnresolved);
        if (Array.isArray(prefs.bookmarkedPaths)) setBookmarks(prefs.bookmarkedPaths);
        if (Array.isArray(prefs.pinnedPaths)) setPinned(prefs.pinnedPaths);
        if (prefs.folderSort === 'name-asc' || prefs.folderSort === 'name-desc' || prefs.folderSort === 'mtime-desc') setFolderSort(prefs.folderSort);
        if (Array.isArray(prefs.collapsedFolders)) setCollapsedFolders(prefs.collapsedFolders);
        if (typeof prefs.homeViewId === 'string') setHomeViewId(prefs.homeViewId);
        if (Array.isArray(prefs.cssSnippets)) {
          setCssSnippets(prefs.cssSnippets
            .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.css === 'string')
            .map((item) => ({ id: item.id, name: item.name, enabled: Boolean(item.enabled), css: item.css })));
        }
        const pluginPrefs = prefs.pluginStates ?? {};
        setPluginStates(pluginPrefs);
        if (!safeMode) {
          await plugins.scan({ autoEnable: false });
          if (cancelled) return;
          for (const status of plugins.getState().statuses) {
            if (pluginPrefs[status.id] === 'enabled') await plugins.setEnabled(status.id, true);
          }
        }
        const startMode = new URLSearchParams(window.location.search).get('start');
        if (startMode === 'note') {
          // Explicit deep-link / automation mode: restore the last note (or the first note).
          if (prefs.lastNotePath && store.getNote(prefs.lastNotePath)) store.setActive(prefs.lastNotePath);
        } else {
          // Normal launch: the Legend opens on the greeting instead of a note.
          store.setActive(null);
        }
        const active = store.getState().activePath;
        setNav({ stack: active ? [active] : [], index: active ? 0 : -1 });
        setStarted(true);
        if (safeMode) setSheet('secrets');
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setStarted(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [idb, store, plugins, safeMode]);

  // Secret data is locked whenever the app goes to the background or unloads;
  // a reload also loses the in-memory key by construction.
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') secretVault.lock();
    };
    const onPageHide = (): void => secretVault.lock();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [secretVault]);

  // Legacy plugins run in the same realm and could read open secret data from
  // the page. Secret mode is therefore fail-closed while any plugin is installed.
  useEffect(() => {
    if (secretState.status === 'unlocked' && pluginState.statuses.length > 0) secretVault.lock();
  }, [secretState.status, pluginState.statuses.length, secretVault]);

  /* ----------------------------------------------------------- preferences */

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => setSystemDark(media.matches);
    setSystemDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = accent;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#262626' : '#fbfbfd');
  }, [theme, accent]);

  // The Legend greets using the phone's local clock; refresh on minute ticks and when returning to the tab.
  useEffect(() => {
    const update = (): void => setCurrentTime(new Date());
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, []);

  // User themes/snippets: plain CSS appended after the app's stylesheets.
  // They override public tokens; no JS is evaluated.
  useEffect(() => {
    const nodes: HTMLStyleElement[] = [];
    if (typeof document === 'undefined') return undefined;
    for (const snippet of cssSnippets) {
      if (!snippet.enabled) continue;
      const style = document.createElement('style');
      style.dataset.lavaSnippet = snippet.id;
      style.textContent = snippet.css;
      document.head.appendChild(style);
      nodes.push(style);
    }
    return () => {
      for (const node of nodes) node.remove();
    };
  }, [cssSnippets]);

  // Заголовок и текст заметки прокручиваются; навигация — плавающие панели
  // поверх полотна. При открытии другой заметки возвращаемся к началу
  // и показываем панели.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    lastScrollTopRef.current = 0;
    downScrollRef.current = 0;
    pendingImmersiveRef.current = false;
    chromeHiddenRef.current = false;
    setChromeHidden(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    }
  }, [vaultState.activePath]);

  // Любая панель/лист поверх заметки требует видимой навигации.
  useEffect(() => {
    if ((sheet || drawerOpen || graphOpen || pluginViewId) && chromeHiddenRef.current) showChrome();
  }, [sheet, drawerOpen, graphOpen, pluginViewId, showChrome]);

  useEffect(() => {
    setPlusOpen(false);
  }, [pluginViewId]);

  useEffect(() => {
    if (!activeNote) setPlusOpen(false);
  }, [activeNote?.path]);

  useEffect(() => {
  }, [activeNote?.path]);

  useEffect(() => {
    if (!started) return;
    prefsRef.current = {
      ...prefsRef.current,
      themeMode,
      accent,
      editorFontSize,
      showProperties,
      showUnresolved,
      lastNotePath: vaultState.activePath ?? undefined,
      bookmarkedPaths: bookmarks,
      pinnedPaths: pinned,
      folderSort,
      collapsedFolders,
      pluginStates,
      cssSnippets,
      homeViewId,
    };
    void savePreferences(idb, prefsRef.current);
  }, [started, themeMode, accent, editorFontSize, showProperties, showUnresolved, vaultState.activePath, bookmarks, pinned, folderSort, collapsedFolders, pluginStates, cssSnippets, homeViewId, idb]);

  /* --------------------------------------------------------------- navigation */

  const pushHistory = useCallback((path: string) => {
    setNav((prev) => {
      const base = prev.index >= 0 ? prev.stack.slice(0, prev.index + 1) : [];
      if (base[base.length - 1] === path) return prev;
      const stack = [...base, path];
      return { stack, index: stack.length - 1 };
    });
  }, []);

  const openNote = useCallback(
    (path: string) => {
      if (!store.getNote(path)) return;
      setDrawerOpen(false);
      setSheet(null);
      setGraphOpen(false);
      if (store.getState().activePath === path) return;
      void flushSaves();
      store.setActive(path);
      pushHistory(path);
    },
    [store, flushSaves, pushHistory],
  );

  const wikiExtension = useMemo(
    () =>
      wikiLinks({
        resolve: async (target) => {
          const note = store.resolve(target);
          return note
            ? { target, label: note.title, status: 'resolved' as const }
            : { target, label: target, status: 'missing' as const };
        },
        suggest: async (query) => {
          const needle = query.toLowerCase();
          return store
            .getState()
            .notes.filter((note) => note.title.toLowerCase().includes(needle))
            .slice(0, 8)
            .map((note) => ({ target: note.title, label: note.title, detail: note.path }));
        },
        onOpen: (target) => {
          const note = store.resolve(target);
          if (note) openNote(note.path);
          else showToast(`Заметка «${target}» не найдена`, 'error');
        },
      }),
    [store, openNote, showToast],
  );

  const goHistory = useCallback(
    (delta: number) => {
      const targetIndex = nav.index + delta;
      if (targetIndex < 0 || targetIndex >= nav.stack.length) return;
      const path = nav.stack[targetIndex];
      if (!store.getNote(path)) return;
      void flushSaves();
      store.setActive(path);
      setNav((prev) => ({ ...prev, index: targetIndex }));
      setDrawerOpen(false);
      setSheet(null);
    },
    [nav, store, flushSaves],
  );

  const openNewTab = useCallback(() => {
    const currentPath = store.getState().activePath;
    if (!currentPath) {
      showToast('Сначала открой или создай заметку', 'error');
      return;
    }
    setInactiveTabs((prev) => [
      { id: activeTabId, path: currentPath, stack: nav.stack, index: nav.index },
      ...prev,
    ]);
    setActiveTabId(`tab-${Date.now()}`);
    setNav({ stack: [currentPath], index: 0 });
    setSheet(null);
    showToast('Новая вкладка');
  }, [store, activeTabId, nav, showToast]);

  const switchTab = useCallback(
    (id: string) => {
      if (id === activeTabId) {
        setSheet(null);
        return;
      }
      const target = inactiveTabs.find((tab) => tab.id === id);
      if (!target) return;
      void flushSaves();
      const currentPath = store.getState().activePath;
      setInactiveTabs((prev) => [
        { id: activeTabId, path: currentPath, stack: nav.stack, index: nav.index },
        ...prev.filter((tab) => tab.id !== id),
      ]);
      let stack = target.stack.filter((path) => store.getNote(path));
      let path = target.path && store.getNote(target.path) ? target.path : stack[target.index] ?? stack[0] ?? null;
      if (!path) path = store.getState().notes[0]?.path ?? null;
      if (path && !stack.includes(path)) stack = [path];
      if (path) store.setActive(path);
      setNav({ stack: path ? stack : [], index: path ? stack.indexOf(path) : -1 });
      setActiveTabId(id);
      setSheet(null);
    },
    [activeTabId, inactiveTabs, nav, store, flushSaves],
  );

  const closeTab = useCallback(
    (id: string) => {
      if (id !== activeTabId) {
        setInactiveTabs((prev) => prev.filter((tab) => tab.id !== id));
        return;
      }
      if (inactiveTabs.length === 0) {
        showToast('Последняя вкладка остаётся открытой');
        return;
      }
      void flushSaves();
      const [target, ...rest] = inactiveTabs;
      let stack = target.stack.filter((path) => store.getNote(path));
      let path = target.path && store.getNote(target.path) ? target.path : stack[target.index] ?? stack[0] ?? null;
      if (!path) path = store.getState().notes[0]?.path ?? null;
      if (path && !stack.includes(path)) stack = [path];
      if (path) store.setActive(path);
      setNav({ stack: path ? stack : [], index: path ? stack.indexOf(path) : -1 });
      setActiveTabId(target.id);
      setInactiveTabs(rest);
    },
    [activeTabId, inactiveTabs, store, flushSaves, showToast],
  );

  const toggleView = useCallback(async () => {
    setSheet(null);
    if (view === 'edit') {
      await flushSaves();
      setView('read');
    } else {
      setView('edit');
    }
  }, [view, flushSaves]);

  // Двойной тап в режиме чтения переключает в редактор (Obsidian 1.11.4+).
  const handleContentTouchEnd = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    pullStartRef.current = null;
    if (!activeNote || view !== 'read' || sheet || drawerOpen || graphOpen || pluginViewId) {
      lastTapRef.current = null;
      return;
    }
    const touch = event.changedTouches[0];
    if (!touch) return;
    const now = Date.now();
    const last = lastTapRef.current;
    if (last && now - last.t < 320 && Math.hypot(touch.clientX - last.x, touch.clientY - last.y) < 26) {
      lastTapRef.current = null;
      try { navigator.vibrate?.(6); } catch { /* вибрация не обязательна */ }
      void toggleView();
    } else {
      lastTapRef.current = { t: now, x: touch.clientX, y: touch.clientY };
    }
  }, [activeNote, view, sheet, drawerOpen, graphOpen, pluginViewId, toggleView]);

  const handleContentDoubleClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!activeNote || view !== 'read') return;
    // На сенсорных устройствах уже работает двойной тап выше; dblclick не дублируем.
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, textarea, select, label')) return;
    void toggleView();
  }, [activeNote, view, toggleView]);

  const renameActive = useCallback(
    async (rawTitle: string) => {
      if (!activeNote) return;
      const clean = sanitizeTitle(rawTitle);
      if (!clean || clean === activeNote.title) return;
      await flushSaves();
      const slash = activeNote.path.lastIndexOf('/');
      const dir = slash >= 0 ? activeNote.path.slice(0, slash + 1) : '';
      const target = `${dir}${clean}.md`;
      if (target === activeNote.path) return;
      if (store.getState().notes.some((note) => note.path.toLowerCase() === target.toLowerCase())) {
        showToast('Запись с таким названием уже есть', 'error');
        return;
      }
      try {
        await store.renameNote(activeNote.path, target);
        setNav((prev) => ({ ...prev, stack: prev.stack.map((path) => (path === activeNote.path ? target : path)) }));
        setBookmarks((prev) => prev.map((path) => (path === activeNote.path ? target : path)));
        setPinned((prev) => prev.map((path) => (path === activeNote.path ? target : path)));
      } catch (err) {
        showToast(`Не удалось переименовать: ${(err as Error).message}`, 'error');
      }
    },
    [activeNote, store, flushSaves, showToast],
  );

  const createNote = useCallback(
    async (rawTitle?: string, folder = '') => {
      await flushSaves();
      const clean = sanitizeTitle(rawTitle ?? '') || 'Новая запись';
      const dir = folder.split('/').map((part) => sanitizeTitle(part)).filter(Boolean).join('/');
      let candidate = dir ? `${dir}/${clean}.md` : `${clean}.md`;
      let counter = 2;
      while (store.getState().notes.some((note) => note.path.toLowerCase() === candidate.toLowerCase())) {
        candidate = dir ? `${dir}/${clean} ${counter}.md` : `${clean} ${counter}.md`;
        counter += 1;
      }
      try {
        const record = await store.createNote(candidate, '');
        pushHistory(record.path);
        setView('edit');
        setDrawerOpen(false);
        setSheet(null);
        setQuickQuery('');
      } catch (err) {
        showToast(`Не удалось создать запись: ${(err as Error).message}`, 'error');
      }
    },
    [store, flushSaves, pushHistory, showToast],
  );

  const createFolderFlow = useCallback(async () => {
    const raw = window.prompt('Название папки (можно вложенную: Рецепты/Супы)');
    if (raw === null) return;
    const clean = raw.split('/').map((part) => sanitizeTitle(part)).filter(Boolean).join('/');
    if (!clean) {
      showToast('Введите название папки', 'error');
      return;
    }
    try {
      await store.createFolder(clean);
      setCollapsedFolders((prev) => prev.filter((folder) => folder !== clean && !clean.startsWith(`${folder}/`)));
      setDrawerMode('files');
      showToast(`Папка «${clean}» создана`);
    } catch (err) {
      showToast(`Не удалось создать папку: ${(err as Error).message}`, 'error');
    }
  }, [store, showToast]);

  const toggleFolder = useCallback((path: string) => {
    setCollapsedFolders((prev) => (prev.includes(path) ? prev.filter((folder) => folder !== path) : [...prev, path]));
  }, []);

  const chooseDrawerMode = useCallback((mode: DrawerMode) => {
    setDrawerMode(mode);
    setSelectedTag(null);
    setSelectedProperty(null);
    setDrawerQuery('');
    setFileFilter('');
    setShowFileFilter(false);
    setModeChipsOpen(false);
  }, []);

  useEffect(() => {
    if (!drawerOpen) setModeChipsOpen(false);
  }, [drawerOpen]);

  const renameFolderFlow = useCallback(
    async (path: string) => {
      setFolderMenu(null);
      const currentName = path.split('/').pop() ?? path;
      const raw = window.prompt('Новое название папки', currentName);
      if (raw === null) return;
      const newName = sanitizeTitle(raw);
      if (!newName || newName === currentName) return;
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      const target = parent ? `${parent}/${newName}` : newName;
      try {
        const oldActive = store.getState().activePath;
        const moved = await store.renameFolder(path, target);
        const mapPath = (item: string): string => {
          if (item === path || item.startsWith(`${path}/`)) return target + item.slice(path.length);
          return moved.find((entry) => entry.from === item)?.to ?? item;
        };
        setNav((prev) => ({ ...prev, stack: prev.stack.map(mapPath) }));
        setInactiveTabs((prev) => prev.map((tab) => ({
          ...tab,
          path: tab.path ? mapPath(tab.path) : null,
          stack: tab.stack.map(mapPath),
        })));
        setBookmarks((prev) => prev.map(mapPath));
        setPinned((prev) => prev.map(mapPath));
        if (oldActive) {
          const mapped = mapPath(oldActive);
          if (store.getNote(mapped)) store.setActive(mapped);
        }
        setCollapsedFolders((prev) => prev.map(mapPath));
        showToast('Папка переименована');
      } catch (err) {
        showToast(`Не удалось переименовать папку: ${(err as Error).message}`, 'error');
      }
    },
    [store, showToast],
  );

  const deleteFolderFlow = useCallback(
    async (path: string) => {
      setFolderMenu(null);
      try {
        await store.deleteFolder(path);
        setCollapsedFolders((prev) => prev.filter((folder) => folder !== path && !folder.startsWith(`${path}/`)));
        showToast('Папка удалена');
      } catch (err) {
        showToast((err as Error).message, 'error');
      }
    },
    [store, showToast],
  );

  const toggleCssSnippet = useCallback((id: string) => {
    setCssSnippets((prev) => prev.map((snippet) => snippet.id === id ? { ...snippet, enabled: !snippet.enabled } : snippet));
  }, []);

  const removeCssSnippet = useCallback((id: string) => {
    setCssSnippets((prev) => prev.filter((snippet) => snippet.id !== id));
  }, []);

  const handleSnippetFiles = useCallback(async (event: ReactChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (files.length === 0) return;
    const accepted: CssSnippet[] = [];
    let rejected = 0;
    for (const file of files) {
      if (!/\.css$/i.test(file.name) || file.size > 256 * 1024) {
        rejected += 1;
        continue;
      }
      const css = await file.text();
      const name = file.name.replace(/\.css$/i, '').trim() || 'Без названия';
      accepted.push({
        id: `css-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        enabled: true,
        css,
      });
    }
    if (accepted.length === 0) {
      showToast('Нужен файл .css до 256 КБ', 'error');
      return;
    }
    setCssSnippets((prev) => {
      const next = [...prev];
      for (const item of accepted) {
        const existing = next.findIndex((snippet) => snippet.name === item.name);
        if (existing >= 0) next[existing] = { ...item, id: next[existing].id };
        else next.push(item);
      }
      return next;
    });
    showToast(rejected > 0 ? `Добавлено тем/сниппетов: ${accepted.length}, пропущено: ${rejected}` : `Добавлено тем/сниппетов: ${accepted.length}`);
  }, [showToast]);

  const openPluginView = useCallback((id: string) => {
    setDrawerOpen(false);
    setSheet(null);
    setPlusOpen(false);
    setPluginViewId(id);
  }, []);

  // Ядро решает, можно ли экрану расширения занять всю рабочую область.
  // Плагин лишь просит; при отказе остаётся в окне Home и получает причину.
  useEffect(() => {
    plugins.setAreaRequester(async (pluginId: string, area: PluginArea, reason?: string): Promise<PluginAreaDecision> => {
      if (area !== 'workspace') return { granted: true, area: 'window', reason: 'Окно Home — штатный режим.' };
      const activeId = pluginViewId ?? homeViewId;
      if (!activeId || !activeId.startsWith(`${pluginId}:`)) return { granted: false, area: 'window', reason: 'LAYOUT_DENIED: экран расширения сейчас не активен — переделывай расширение.' };
      if (pluginViewId === activeId) return { granted: true, area: 'workspace', reason: 'Экран уже открыт во всей рабочей области.' };
      const container = document.querySelector('.lava-home-frame.has-view .plugin-view') as HTMLElement | null;
      const root = container?.firstElementChild as HTMLElement | null;
      if (!container || !root) return { granted: false, area: 'window', reason: 'LAYOUT_DENIED: у расширения нет корневого элемента — переделывай расширение.' };
      const issues: string[] = [];
      const cr = container.getBoundingClientRect(), rr = root.getBoundingClientRect();
      if (cr.width < 160 || cr.height < 160) issues.push('окно Home слишком маленькое');
      if (rr.width > cr.width + 2 || rr.height > cr.height + 2) issues.push('корень выходит за границы окна');
      if (rr.width < cr.width - 2 || rr.height < cr.height - 2) issues.push('корень не заполняет окно');
      if (container.scrollWidth > container.clientWidth + 2 || container.scrollHeight > container.clientHeight + 2) issues.push('контент переполняет окно');
      const visit = (el: Element): void => {
        const cs = window.getComputedStyle(el);
        if (cs.position === 'fixed' || cs.position === 'sticky') issues.push(`position:${cs.position}`);
        if (el === root && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') issues.push('свой фон окна');
        if (el.shadowRoot) for (const child of el.shadowRoot.children) visit(child);
        for (const child of el.children) visit(child);
      };
      visit(root);
      if (issues.length) {
        const decision = `LAYOUT_DENIED: ${issues.slice(0, 3).join('; ')} — переделывай расширение (${reason || 'workspace'}).`;
        console.warn('[lava layout]', pluginId, decision);
        return { granted: false, area: 'window', reason: decision };
      }
      const granted = { granted: true, area: 'workspace' as const, reason: 'Ядро разрешило: экран заполняет окно, не ломает оболочку и не задаёт свой фон.' };
      console.info('[lava layout]', pluginId, granted, reason || '');
      openPluginView(activeId);
      return granted;
    });
    return () => plugins.setAreaRequester(null);
  }, [plugins, pluginViewId, homeViewId, openPluginView]);

  const handlePluginAction = useCallback((action: PluginViewAction) => {
    setPlusOpen(false);
    try {
      const result = action.onSelect();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch((err: unknown) => {
          showToast(`Ошибка действия: ${err instanceof Error ? err.message : String(err)}`, 'error');
        });
      }
    } catch (err) {
      showToast(`Ошибка действия: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [showToast]);

  const openAttachmentPicker = useCallback((kind: 'image' | 'video' | 'file') => {
    const accept = kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : '';
    setAttachmentAccept(accept);
    setPlusOpen(false);
    const input = attachmentInputRef.current;
    if (input) {
      input.accept = accept;
      input.click();
    }
  }, []);

  const updateNoteBlock = useCallback(
    (blockIndex: number, text: string) => {
      const notePath = store.getState().activePath;
      const current = notePath ? store.getNote(notePath) : undefined;
      if (!current) return;
      const blocks = displayNoteBlocks(current.body);
      if (blocks[blockIndex]?.kind !== 'text') return;
      const next = blocks.map((block, index) => index === blockIndex ? { kind: 'text' as const, text } : block);
      handleEditorChange(current.path, serializeNoteBlocks(next));
    },
    [store, handleEditorChange],
  );

  const handleAttachmentPicked = useCallback(
    async (event: ReactChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      // Local photo/video/file attachments are allowed and are not scanned.
      // This hook stays for the future sharing gate; it currently returns null.
      // Paste/drop paths, when added, should use the same hook and NoteStore.saveAttachment.
      const blockedMessage = attachmentIngestBlockedMessage();
      if (blockedMessage) {
        showToast(blockedMessage, 'error');
        return;
      }
      const notePath = store.getState().activePath;
      const note = notePath ? store.getNote(notePath) : undefined;
      if (!note) return;
      const mime = file.type || '';
      const isImage = mime.startsWith('image/');
      const isVideo = mime.startsWith('video/');
      const originalExt = (file.name.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
      const ext = /^\.[a-z0-9]{1,8}$/i.test(originalExt)
        ? originalExt
        : mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'video/webm' ? '.webm' : mime.startsWith('video/') ? '.mp4' : mime.startsWith('image/') ? '.jpg' : '.bin';
      const base = sanitizeTitle(file.name.replace(/\.[^.]+$/, '')) || 'вложение';
      let path = `attachments/${base}${ext}`;
      let counter = 2;
      while (await store.getAdapter().exists(path)) {
        path = `attachments/${base} ${counter}${ext}`;
        counter += 1;
      }
      try {
        const dataUrl = await fileToDataUrl(file);
        await flushSaves();
        await store.saveAttachment(path, dataUrl);
        const fresh = store.getNote(note.path);
        if (!fresh) throw new Error('Заметка не найдена');
        // Insert into the active text block, so media lands where the user is typing.
        const currentBlocks = displayNoteBlocks(fresh.body);
        let targetIndex = activeTextBlock;
        if (targetIndex == null || currentBlocks[targetIndex]?.kind !== 'text') {
          targetIndex = -1;
          for (let index = currentBlocks.length - 1; index >= 0; index -= 1) {
            if (currentBlocks[index].kind === 'text') {
              targetIndex = index;
              break;
            }
          }
        }
        if (targetIndex < 0) {
          currentBlocks.push({ kind: 'text', text: '' });
          targetIndex = currentBlocks.length - 1;
        }
        const nextBlocks: NoteBlock[] = [...currentBlocks];
        nextBlocks.splice(targetIndex + 1, 0, { kind: 'attachment', path }, { kind: 'text', text: '' });
        const nextTextIndex = targetIndex + 2;
        setView('edit');
        handleEditorChange(fresh.path, serializeNoteBlocks(nextBlocks));
        await flushSaves();
        setAttachmentUrls((prev) => ({ ...prev, [path]: dataUrl }));
        setActiveTextBlock(nextTextIndex);
        window.setTimeout(() => {
          const editable = document.querySelector(`.lava-note-flow [data-block-index="${nextTextIndex}"] .cm-content`) as HTMLElement | null;
          if (editable) {
            editable.focus({ preventScroll: true });
            editable.scrollIntoView({ block: 'center' });
            // The new media made the note longer; keep the controls available
            // after the automatic scroll instead of auto-hiding them.
            window.setTimeout(() => showChrome(), 140);
          }
        }, 80);
        showToast(isVideo ? 'Видео добавлено' : isImage ? 'Фото добавлено' : 'Файл добавлен');
      } catch (err) {
        showToast(err instanceof AttachmentVerificationUnavailableError ? err.message : `Не удалось добавить вложение: ${(err as Error).message}`, 'error');
      }
    },
    [store, flushSaves, handleEditorChange, showToast, activeTextBlock, showChrome],
  );

  // Opening the text-selection toolbar must also close the "+" chips state:
  // CSS hides them while the bar is visible, and closing plusOpen here keeps
  // them closed after the selection is cleared instead of popping back open.
  const handleSelectionFormatBarActive = useCallback((active: boolean) => {
    if (active) setPlusOpen(false);
  }, []);

  const deleteActive = useCallback(async () => {
    if (!activeNote) return;
    await flushSaves();
    try {
      const removedPath = activeNote.path;
      await store.deleteNote(activeNote.path);
      setBookmarks((prev) => prev.filter((path) => path !== removedPath));
      setPinned((prev) => prev.filter((path) => path !== removedPath));
      const next = store.getState().activePath;
      setNav({ stack: next ? [next] : [], index: next ? 0 : -1 });
      setSheet(null);
      setView('edit');
      showToast('Запись удалена');
    } catch (err) {
      showToast(`Не удалось удалить: ${(err as Error).message}`, 'error');
    }
  }, [activeNote, store, flushSaves, showToast]);

  const moveActive = useCallback(async () => {
    if (!activeNote) return;
    const folder = moveFolder
      .split('/')
      .map((part) => sanitizeTitle(part))
      .filter(Boolean)
      .join('/');
    const baseName = activeNote.path.split('/').pop() ?? `${activeNote.title}.md`;
    const target = folder ? `${folder}/${baseName}` : baseName;
    if (target === activeNote.path) {
      setSheet(null);
      return;
    }
    if (store.getState().notes.some((note) => note.path.toLowerCase() === target.toLowerCase())) {
      showToast('В этой папке уже есть заметка с таким названием', 'error');
      return;
    }
    await flushSaves();
    try {
      const oldPath = activeNote.path;
      await store.renameNote(oldPath, target);
      setNav((prev) => ({ ...prev, stack: prev.stack.map((path) => (path === oldPath ? target : path)) }));
      setBookmarks((prev) => prev.map((path) => (path === oldPath ? target : path)));
      setPinned((prev) => prev.map((path) => (path === oldPath ? target : path)));
      setSheet(null);
      showToast('Заметка перемещена');
    } catch (err) {
      showToast(`Не удалось переместить: ${(err as Error).message}`, 'error');
    }
  }, [activeNote, moveFolder, store, flushSaves, showToast]);

  const mergeInto = useCallback(
    async (targetPath: string) => {
      if (!activeNote || targetPath === activeNote.path) return;
      const target = store.getNote(targetPath);
      if (!target) return;
      await flushSaves();
      try {
        const oldPath = activeNote.path;
        const merged = `${target.content.replace(/\s+$/g, '')}\n\n---\n\n${activeNote.body.trim()}\n`;
        await store.saveNote(target.path, merged);
        await store.deleteNote(oldPath);
        store.setActive(target.path);
        setBookmarks((prev) => prev.filter((path) => path !== oldPath));
        setPinned((prev) => prev.filter((path) => path !== oldPath));
        setNav({ stack: [target.path], index: 0 });
        setSheet(null);
        setView('edit');
        showToast(`Слито в «${target.title}»`);
      } catch (err) {
        showToast(`Не удалось слить: ${(err as Error).message}`, 'error');
      }
    },
    [activeNote, store, flushSaves, showToast],
  );

  const addProperty = useCallback(async () => {
    if (!activeNote) return;
    const key = propertyKey.trim();
    if (!key) {
      showToast('Введи название свойства', 'error');
      return;
    }
    await flushSaves();
    try {
      const nextFrontmatter = { ...activeNote.frontmatter, [key]: parsePropertyValue(propertyValue) };
      const nextContent = stringifyFrontmatter(nextFrontmatter) + activeNote.body;
      await store.saveNote(activeNote.path, nextContent);
      setSheet(null);
      setPropertyKey('');
      setPropertyValue('');
      showToast('Свойство добавлено');
    } catch (err) {
      showToast(`Не удалось добавить свойство: ${(err as Error).message}`, 'error');
    }
  }, [activeNote, propertyKey, propertyValue, store, flushSaves, showToast]);

  /* ---------------------------------------------------------- export/import */

  const exportVault = useCallback(async () => {
    setBusy(true);
    try {
      await flushSaves();
      const zip = await store.exportZip('Lava');
      const blob = new Blob([zip as BlobPart], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Lava.zip';
      link.click();
      URL.revokeObjectURL(url);
      showToast('Архив Lava.zip сохранён');
    } catch (err) {
      showToast(`Не удалось экспортировать: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  }, [store, flushSaves, showToast]);

  const importVault = useCallback(
    async (file: File) => {
      if (importAbortRef.current) {
        showToast('Импорт уже идёт', 'error');
        return;
      }
      if (file.size > DEFAULT_ZIP_LIMITS.maxArchiveBytes) {
        showToast(
          `Импорт отклонён: архив больше ${Math.round(DEFAULT_ZIP_LIMITS.maxArchiveBytes / (1024 * 1024))} МБ`,
          'error',
        );
        return;
      }
      const controller = new AbortController();
      importAbortRef.current = controller;
      setBusy(true);
      setImportProgress({ phase: 'reading', completed: 0, total: file.size });
      try {
        await flushSaves();
        const buffer = await readBlobBytesLimited(file, DEFAULT_ZIP_LIMITS.maxArchiveBytes, {
          signal: controller.signal,
          onProgress: (completed, total) => setImportProgress({ phase: 'reading', completed, total }),
        });
        setImportProgress({ phase: 'writing', completed: 0, total: 0 });
        const result = await store.importZip(buffer, {
          signal: controller.signal,
          limits: IMPORT_LIMITS,
          onProgress: (completed, total) => setImportProgress({ phase: 'writing', completed, total }),
        });
        const active = store.getState().activePath;
        setNav({ stack: active ? [active] : [], index: active ? 0 : -1 });
        const conflicts = result.conflicts.length;
        showToast(
          conflicts > 0
            ? `Импортировано файлов: ${result.imported.length}. Уже существующие пропущены: ${conflicts}`
            : `Импортировано файлов: ${result.imported.length}`,
        );
      } catch (err) {
        if ((err as Error).name === 'AbortError') showToast('Импорт отменён');
        else showToast(`Не удалось импортировать: ${(err as Error).message}`, 'error');
      } finally {
        importAbortRef.current = null;
        setImportProgress(null);
        setBusy(false);
      }
    },
    [store, flushSaves, showToast],
  );

  const cancelImport = useCallback(() => {
    importAbortRef.current?.abort();
  }, []);

  /* ---------------------------------------------------------------- plugins */

  const applyPluginStates = useCallback(
    async (states: Record<string, 'enabled' | 'disabled'>) => {
      if (safeMode) return;
      await plugins.scan({ autoEnable: false });
      for (const status of plugins.getState().statuses) {
        const desired = states[status.id] === 'enabled';
        if (status.enabled !== desired) await plugins.setEnabled(status.id, desired);
      }
    },
    [plugins],
  );

  const togglePlugin = useCallback(
    async (id: string, enabled: boolean) => {
      if (safeMode) {
        showToast('В безопасном режиме плагины отключены', 'error');
        return;
      }
      const next = { ...pluginStates, [id]: enabled ? 'enabled' : 'disabled' } as Record<string, 'enabled' | 'disabled'>;
      setPluginStates(next);
      try {
        await plugins.setEnabled(id, enabled);
      } catch (err) {
        showToast(`Плагин: ${(err as Error).message}`, 'error');
      }
    },
    [pluginStates, plugins, showToast],
  );

  const installPlugin = useCallback(
    async (file: File) => {
      if (safeMode) {
        showToast('В безопасном режиме плагины отключены', 'error');
        return;
      }
      setBusy(true);
      try {
        const entries = stripCommonRoot(await readZip(new Uint8Array(await file.arrayBuffer())));
        const manifestEntry = entries.find((entry) => entry.path === 'manifest.json');
        const mainEntry = entries.find((entry) => entry.path === 'main.js');
        if (!manifestEntry || !mainEntry) {
          showToast('В архиве плагина нужны manifest.json и main.js', 'error');
          return;
        }
        const parsed = parsePluginManifest(new TextDecoder().decode(manifestEntry.data));
        if (!parsed.manifest) throw new Error(parsed.errors.join('; ') || 'некорректный manifest.json');
        const id = parsed.manifest.id;
        const adapter = store.getAdapter();
        let installed = 0;
        for (const entry of entries) {
          const clean = sanitizeArchivePath(entry.path);
          if (!clean || !/\.(json|js|css|txt|md)$/i.test(clean)) continue;
          await adapter.write(`.open-obsidian/plugins/${id}/${clean}`, new TextDecoder().decode(entry.data));
          installed += 1;
        }
        if (installed === 0) throw new Error('в архиве нет файлов плагина');
        const next = { ...pluginStates, [id]: 'enabled' as const } as Record<string, 'enabled' | 'disabled'>;
        setPluginStates(next);
        await applyPluginStates(next);
        // Приёмка ядром: ошибка активации/контракта = расширение не принято.
        // Откатываем файлы и состояние, чтобы в установленных ничего не осталось.
        const accepted = plugins.getState().statuses.find((status) => status.id === id);
        if (!accepted || accepted.state !== 'loaded' || !accepted.enabled) {
          const reason = accepted?.error || 'расширение не прошло проверку ядра';
          for (const path of await adapter.list()) {
            if (path.startsWith(`.open-obsidian/plugins/${id}/`)) await adapter.remove(path);
          }
          const rolledBack = { ...pluginStates };
          delete rolledBack[id];
          setPluginStates(rolledBack);
          await applyPluginStates(rolledBack);
          showToast(`Ядро отклонило расширение: ${reason}`, 'error');
          return;
        }
        showToast(`Плагин «${parsed.manifest.name}» установлен`);
      } catch (err) {
        showToast(`Не удалось установить плагин: ${(err as Error).message}`, 'error');
      } finally {
        setBusy(false);
      }
    },
    [store, pluginStates, applyPluginStates, showToast],
  );

  const loadPluginCatalog = useCallback(async () => {
    setPluginCatalogLoading(true);
    setPluginCatalogError(null);
    try {
      const response = await fetch(new URL('plugins/catalog.json', document.baseURI).toString(), { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { plugins?: CatalogEntry[] };
      const entries = Array.isArray(data?.plugins)
        ? data.plugins.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.zip === 'string')
        : [];
      setPluginCatalog(entries);
    } catch (err) {
      setPluginCatalogError((err as Error).message || 'каталог недоступен');
    } finally {
      setPluginCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (sheet === 'plugins') void loadPluginCatalog();
  }, [sheet, loadPluginCatalog]);

  const installCatalogPlugin = useCallback(
    async (entry: CatalogEntry) => {
      if (busy || entry.available === false || (entry.pricing ?? 'free') !== 'free') return;
      if (safeMode) {
        showToast('В безопасном режиме плагины отключены', 'error');
        return;
      }
      const metadata = verifyCatalogArtifactMetadata(entry, document.baseURI);
      if (!metadata.ok) {
        showToast(`Установка отклонена: ${metadata.reason}`, 'error');
        return;
      }
      setBusy(true);
      try {
        const response = await fetch(metadata.url, {
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let bytes: Uint8Array;
        try {
          bytes = await readResponseBytesLimited(response, metadata.pin.size);
        } catch (err) {
          showToast(`Установка отклонена: ${(err as Error).message}`, 'error');
          return;
        }
        const verified = await verifyCatalogArtifactBytes(entry, bytes, document.baseURI);
        if (!verified.ok) {
          showToast(`Установка отклонена: ${verified.reason}`, 'error');
          return;
        }
        const file = new File([new Uint8Array(bytes)], `${entry.id}.zip`, { type: 'application/zip' });
        await installPlugin(file);
      } catch (err) {
        showToast(`Не удалось скачать расширение: ${(err as Error).message}`, 'error');
      } finally {
        setBusy(false);
      }
    },
    [busy, installPlugin, showToast],
  );

  const uninstallPlugin = useCallback(
    async (id: string) => {
      if (safeMode) {
        showToast('В безопасном режиме плагины отключены', 'error');
        return;
      }
      setBusy(true);
      try {
        const adapter = store.getAdapter();
        const prefix = `.open-obsidian/plugins/${id}/`;
        for (const path of await adapter.list()) {
          if (path.startsWith(prefix)) await adapter.remove(path);
        }
        const next = { ...pluginStates };
        delete next[id];
        setPluginStates(next);
        await applyPluginStates(next);
        if (pluginViewId?.startsWith(`${id}:`)) setPluginViewId(null);
        showToast('Плагин удалён');
      } catch (err) {
        showToast(`Не удалось удалить плагин: ${(err as Error).message}`, 'error');
      } finally {
        setBusy(false);
      }
    },
    [store, pluginStates, applyPluginStates, pluginViewId, showToast],
  );

  /* ----------------------------------------------------------------- derived */

  const drawerSearchResults = useMemo(() => {
    if (drawerMode !== 'search') return [];
    const query = drawerQuery.trim();
    if (!query) return [];
    return store.search(query, { limit: 30 });
  }, [drawerMode, drawerQuery, store, vaultState.revision]);

  const quickResults = useMemo(() => {
    const query = quickQuery.trim().toLowerCase();
    const sorted = [...vaultState.notes].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    if (!query) return sorted.slice(0, 50);
    return sorted
      .filter((note) => note.title.toLowerCase().includes(query) || note.path.toLowerCase().includes(query))
      .slice(0, 50);
  }, [quickQuery, vaultState.notes]);

  const quickHasExact = useMemo(() => {
    const query = quickQuery.trim().toLowerCase();
    return Boolean(query) && vaultState.notes.some((note) => note.title.toLowerCase() === query);
  }, [quickQuery, vaultState.notes]);

  const graphData = useMemo(
    () => store.graphData({ linkByTags, includeUnresolved: true }),
    [store, vaultState.revision, linkByTags],
  );

  const backlinkNotes = useMemo(() => {
    if (!activeNote) return [];
    return store
      .backlinksFor(activeNote.path)
      .map((path) => store.getNote(path))
      .filter((note): note is NoteRecord => Boolean(note));
  }, [store, activeNote, vaultState.revision]);

  const tags = useMemo(() => store.tagIndex(), [store, vaultState.revision]);
  const taggedNotes = useMemo(
    () => (selectedTag ? store.notesWithTag(selectedTag) : []),
    [store, selectedTag, vaultState.revision],
  );
  const allProperties = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of vaultState.notes) {
      for (const key of Object.keys(note.frontmatter)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'));
  }, [vaultState.notes]);
  const propertyNotes = useMemo(
    () => (selectedProperty ? vaultState.notes.filter((note) => Object.prototype.hasOwnProperty.call(note.frontmatter, selectedProperty)) : []),
    [vaultState.notes, selectedProperty],
  );

  useEffect(() => {
    if (!autoReveal || !activeNote) return;
    const ancestors: string[] = [];
    let dir = activeNote.path;
    let slash = dir.lastIndexOf('/');
    while (slash > 0) {
      dir = dir.slice(0, slash);
      ancestors.push(dir);
      slash = dir.lastIndexOf('/');
    }
    if (ancestors.length === 0) return;
    setCollapsedFolders((prev) => {
      const next = prev.filter((folder) => !ancestors.includes(folder));
      return next.length === prev.length ? prev : next;
    });
  }, [activeNote?.path, autoReveal]);

  const orderedNotes = useMemo(() => {
    const pinnedSet = new Set(pinned);
    return [...vaultState.notes].sort((a, b) => {
      const pinA = pinnedSet.has(a.path) ? 0 : 1;
      const pinB = pinnedSet.has(b.path) ? 0 : 1;
      if (pinA !== pinB) return pinA - pinB;
      return a.title.localeCompare(b.title, 'ru');
    });
  }, [vaultState.notes, pinned]);

  const folderTree = useMemo(() => {
    const root: FolderNode = { path: '', name: '', folders: [], notes: [] };
    const byPath = new Map<string, FolderNode>([['', root]]);
    const ensure = (path: string): FolderNode => {
      const existing = byPath.get(path);
      if (existing) return existing;
      const slash = path.lastIndexOf('/');
      const parent = ensure(slash >= 0 ? path.slice(0, slash) : '');
      const node: FolderNode = { path, name: path.slice(slash + 1), folders: [], notes: [] };
      parent.folders.push(node);
      byPath.set(path, node);
      return node;
    };
    for (const folder of vaultState.folders) ensure(folder);
    const query = fileFilter.trim().toLowerCase();
    for (const note of orderedNotes) {
      if (query && !`${note.title} ${note.path}`.toLowerCase().includes(query)) continue;
      const slash = note.path.lastIndexOf('/');
      ensure(slash >= 0 ? note.path.slice(0, slash) : '').notes.push(note);
    }
    const pinnedSet = new Set(pinned);
    const compareNotes = (a: NoteRecord, b: NoteRecord): number => {
      const pinA = pinnedSet.has(a.path) ? 0 : 1;
      const pinB = pinnedSet.has(b.path) ? 0 : 1;
      if (pinA !== pinB) return pinA - pinB;
      if (folderSort === 'mtime-desc') return b.mtime - a.mtime || a.title.localeCompare(b.title, 'ru');
      const cmp = a.title.localeCompare(b.title, 'ru');
      return folderSort === 'name-desc' ? -cmp : cmp;
    };
    const sortNode = (node: FolderNode): void => {
      node.notes.sort(compareNotes);
      node.folders.sort((a, b) => {
        const cmp = a.name.localeCompare(b.name, 'ru');
        return folderSort === 'name-desc' ? -cmp : cmp;
      });
      node.folders.forEach(sortNode);
    };
    sortNode(root);
    if (query) {
      const prune = (node: FolderNode): boolean => {
        node.folders = node.folders.filter(prune);
        return node.folders.length > 0 || node.notes.length > 0 || node.name.toLowerCase().includes(query);
      };
      root.folders = root.folders.filter(prune);
    }
    return root;
  }, [vaultState.folders, orderedNotes, folderSort, pinned, fileFilter]);

  const bookmarkedNotes = useMemo(
    () => orderedNotes.filter((note) => bookmarks.includes(note.path)),
    [orderedNotes, bookmarks],
  );

  const toggleBookmark = useCallback(
    (path: string) => {
      const has = bookmarks.includes(path);
      setBookmarks(has ? bookmarks.filter((item) => item !== path) : [...bookmarks, path]);
      setSheet(null);
      showToast(has ? 'Убрано из закладок' : 'Добавлено в закладки');
    },
    [bookmarks, showToast],
  );

  const togglePin = useCallback(
    (path: string) => {
      const has = pinned.includes(path);
      setPinned(has ? pinned.filter((item) => item !== path) : [...pinned, path]);
      setSheet(null);
      showToast(has ? 'Откреплено' : 'Закреплено сверху');
    },
    [pinned, showToast],
  );

  /* ------------------------------------------------------------ sheet setups */

  useEffect(() => {
    if (sheet === 'quick') {
      setQuickQuery('');
      setQuickIndex(0);
    }
    if (sheet === 'commands') {
      setCommandQuery('');
      setCommandIndex(0);
    }
  }, [sheet]);

  useEffect(() => {
    if (sheet === 'move' && activeNote) {
      const slash = activeNote.path.lastIndexOf('/');
      setMoveFolder(slash >= 0 ? activeNote.path.slice(0, slash) : '');
    }
    if (sheet === 'property') {
      setPropertyKey('');
      setPropertyValue('');
    }
  }, [sheet, activeNote]);

  useEffect(() => {
    setQuickIndex(0);
  }, [quickQuery]);

  useEffect(() => {
    setCommandIndex(0);
  }, [commandQuery]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (sheet) setSheet(null);
      else if (graphOpen) setGraphOpen(false);
      else if (drawerOpen) setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheet, graphOpen, drawerOpen]);

  // Фокус в поле поиска при открытии шторки.
  useEffect(() => {
    if (sheet === 'quick') {
      const timer = setTimeout(() => quickInputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
    if (sheet === 'commands') {
      const timer = setTimeout(() => commandInputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [sheet]);

  /* --------------------------------------------------------------- commands */

  const openSearch = useCallback(() => {
    setDrawerMode('search');
    setDrawerQuery('');
    setSelectedTag(null);
    setRightDrawerOpen(false);
    setDrawerOpen(true);
    setSheet(null);
  }, []);

  const openSettings = useCallback(() => {
    setSheet('settings');
  }, []);

  const allCommands: CommandItem[] = [
    {
      id: 'quick',
      label: 'Быстрый переход',
      hint: 'Найти или создать заметку',
      icon: 'search',
      run: () => setSheet('quick'),
    },
    {
      id: 'new',
      label: 'Создать новую запись',
      hint: 'Новая заметка в хранилище',
      icon: 'plus',
      run: () => createNote(),
    },
    {
      id: 'view',
      label: view === 'edit' ? 'Перейти в режим чтения' : 'Перейти в режим редактирования',
      hint: 'Переключить вид заметки',
      icon: view === 'edit' ? 'book' : 'pen',
      run: () => {
        setSheet(null);
        void toggleView();
      },
    },
    {
      id: 'search',
      label: 'Поиск по тексту',
      hint: 'Найти слово или фразу в заметках',
      icon: 'search',
      run: openSearch,
    },
    {
      id: 'backlinks',
      label: 'Обратные ссылки',
      hint: 'Кто ссылается на эту заметку',
      icon: 'link',
      run: () => setSheet('backlinks'),
    },
    {
      id: 'back',
      label: 'Назад по истории',
      hint: 'Предыдущая открытая заметка',
      icon: 'back',
      run: () => goHistory(-1),
    },
    {
      id: 'forward',
      label: 'Вперёд по истории',
      hint: 'Следующая открытая заметка',
      icon: 'forward',
      run: () => goHistory(1),
    },
    {
      id: 'settings',
      label: 'Открыть настройки',
      hint: 'Lava, тема и хранилище',
      icon: 'settings',
      run: openSettings,
    },
    ...pluginState.commands.map((command) => ({
      id: `plugin:${command.id}`,
      label: command.name,
      hint: 'Команда плагина',
      icon: 'sliders' as IconName,
      run: async () => {
        await plugins.runCommand(command.id);
      },
    })),
  ];

  const filteredCommands = useMemo(() => {
    const query = commandQuery.trim().toLowerCase();
    if (!query) return allCommands;
    return allCommands.filter((command) => `${command.label} ${command.hint}`.toLowerCase().includes(query));
  }, [commandQuery, allCommands]);

  /* --------------------------------------------------------------- handlers */

  const runCommand = useCallback(
    (command: CommandItem | undefined) => {
      if (!command) return;
      setSheet(null);
      void command.run();
    },
    [],
  );

  const openNoteMenu = useCallback(() => {
    if (!activeNote) return;
    setSheet('note');
  }, [activeNote]);

  const focusTitleForRename = useCallback(() => {
    setSheet(null);
    setView('edit');
    setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 60);
  }, []);

  const closeSheet = useCallback(() => setSheet(null), []);

  /* ------------------------------------------------------------------ render */

  if (!started) {
    return (
      <div className="lava-boot" role="status" aria-live="polite">
        <div className="lava-boot__mark" aria-hidden="true">L</div>
        <p>Lava</p>
        <span>Загрузка…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="lava-boot" role="alert">
        <div className="lava-boot__mark" aria-hidden="true">!</div>
        <p>Lava не смогла открыть хранилище</p>
        <span>{error}</span>
        <button type="button" className="lava-button" onClick={() => window.location.reload()}>
          Повторить
        </button>
      </div>
    );
  }

  const dimmed = drawerOpen || sheet !== null;

  const themeLabel = themeMode === 'dark' ? 'Тёмная' : themeMode === 'light' ? 'Светлая' : 'Системная';
  const drawerTitle =
    drawerMode === 'files'
      ? vaultState.vaultName
      : drawerMode === 'search'
        ? 'Поиск по тексту'
        : drawerMode === 'bookmarks'
          ? 'Закладки'
          : drawerMode === 'properties'
            ? selectedProperty ?? 'Все свойства'
          : selectedTag
            ? `#${selectedTag}`
            : 'Теги';
  const drawerModeLabel =
    drawerMode === 'files'
      ? 'Файлы'
      : drawerMode === 'search'
      ? 'Поиск'
      : drawerMode === 'bookmarks'
      ? 'Закладки'
      : drawerMode === 'properties'
      ? 'Свойства'
      : 'Теги';
  const graphCount = graphData.nodes.length;
  const graphLinks = graphData.edges.length;
  const tabCount = 1 + inactiveTabs.length;
  const properties = activeNote ? Object.entries(activeNote.frontmatter) : [];
  const noteWord = plural(vaultState.notes.length, 'заметка', 'заметки', 'заметок');
  const folders = [...new Set(vaultState.notes.map((note) => (note.path.includes('/') ? note.path.slice(0, note.path.lastIndexOf('/')) : '')).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
  const accentInfo = ACCENTS.find((item) => item.id === accent) ?? ACCENTS[0];
  const appStyle = { '--editor-font-size': `${editorFontSize}px` } as CSSProperties;
  const activePluginView: PluginView | null = pluginViewId
    ? pluginState.views.find((view) => view.id === pluginViewId) ?? null
    : null;
  const pluginMenuViews = [...pluginState.views].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const activePluginActions: PluginViewAction[] = activePluginView
    ? (() => {
        try {
          const source = activePluginView.actions;
          const list = typeof source === 'function' ? source() : source ?? [];
          return list.filter((action) => action && typeof action.id === 'string' && typeof action.label === 'string' && typeof action.onSelect === 'function');
        } catch {
          return [];
        }
      })()
    : [];
  const activePluginMenuActions: PluginViewAction[] = activePluginView
    ? (() => {
        try {
          const source = activePluginView.menu;
          const list = typeof source === 'function' ? source() : source ?? [];
          return list.filter((action) => action && typeof action.id === 'string' && typeof action.label === 'string' && typeof action.onSelect === 'function');
        } catch {
          return [];
        }
      })()
    : [];
  const sheetTitleText = sheetTitle(sheet);
  const homeView = homeViewId ? pluginState.views.find((view) => view.id === homeViewId) : undefined;
  const searchOverlayOpen = sheet === 'quick' || sheet === 'commands';

  return (
    <div className={`lava-app${!activeNote && !activePluginView ? ' is-home' : ''}${dimmed ? ' is-dimmed' : ''}${chromeHidden ? ' is-chrome-hidden' : ''}${searchOverlayOpen ? ' is-search-open' : ''}${activePluginView ? ' has-plugin-view' : ''}`} style={appStyle}>
      <header className="lava-topbar">
        <button
          type="button"
          className="round-button"
          aria-label="Открыть файлы"
          aria-expanded={drawerOpen}
          onClick={() => { setRightDrawerOpen(false); setDrawerOpen(true); }}
        >
          <Icon name="sidebar" />
        </button>
        <div className="lava-topbar__group">
          {/* На главной ⋮ скрыта: её настройки дублируют правое меню. В заметке кнопка остаётся. */}
          {activeNote && (
            <button
              type="button"
              className="icon-button"
              aria-label="Меню записи"
              onClick={() => openNoteMenu()}
            >
              <Icon name="dots" />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Настройки"
            aria-expanded={rightDrawerOpen}
            onClick={() => { setDrawerOpen(false); setRightDrawerOpen(true); }}
          >
            <Icon name="sidebarRight" />
          </button>
        </div>
      </header>

      <div
        className="lava-scroll"
        ref={scrollRef}
        onScroll={handleNoteScroll}
        onClick={handleContentClick}
        onDoubleClick={handleContentDoubleClick}
        onTouchStart={handleContentTouchStart}
        onTouchMove={handleContentTouchMove}
        onTouchEnd={handleContentTouchEnd}
        onTouchCancel={handleContentTouchCancel}
      >
        <main className={`lava-main${!activeNote ? ' is-home' : ''}${view === 'read' ? ' is-reading' : ''}`}>
        {activeNote ? (
          <>
            <div className="lava-title-wrap">
              <InlineTitle
                note={activeNote}
                editing={view === 'edit' && !readOnly}
                onRename={renameActive}
                inputRef={titleInputRef}
              />
            </div>
            <div className={`lava-note-area${attachmentLinks.length > 0 ? ' has-attachments' : ''}`}>
              {showProperties && properties.length > 0 && (
                <dl className="lava-properties" aria-label="Свойства заметки">
                  {properties.map(([key, value]) => (
                    <div className="lava-property" key={key}>
                      <dt>{key}</dt>
                      <dd>
                        {Array.isArray(value) ? (
                          value.map((item, index) => (
                            <span className="lava-property-chip" key={`${key}-${index}`}>
                              {propertyText(item)}
                            </span>
                          ))
                        ) : (
                          propertyText(value)
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <input
                ref={attachmentInputRef}
                type="file"
                accept={attachmentAccept}
                className="lava-attachment-input"
                aria-label="Файл вложения"
                onChange={(event) => void handleAttachmentPicked(event)}
              />
              <div className={`lava-editor-host lava-note-flow${view === 'read' ? ' is-reading' : ''}${attachmentLinks.length > 0 ? ' has-media' : ''}`}>
                {noteBlocks.map((block, index) => {
                  if (block.kind === 'attachment') {
                    const path = block.path;
                    const url = attachmentUrls[path];
                    const fileName = path.split('/').pop() ?? path;
                    return (
                      <div key={`${activeNote.path}-media-${index}-${path}`} className="lava-attachment-block">
                        {!url ? (
                          <div className="lava-attachment-missing">Вложение: {fileName}</div>
                        ) : /\.(mp4|webm|mov|m4v|avi|mkv)$/i.test(path) ? (
                          <div className="lava-attachment-file lava-video-card" role="note" aria-label={`Видео: ${fileName}`}>
                            <Icon name="video" size={20} />
                            <span>{fileName}</span>
                          </div>
                        ) : /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(path) ? (
                          <img className="lava-attachment-image" src={url} alt={fileName} />
                        ) : (
                          <a className="lava-attachment-file" href={url} download={fileName}>
                            <Icon name="file" size={20} />
                            <span>{fileName}</span>
                          </a>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`${activeNote.path}-text-${index}`}
                      className="lava-editor-block"
                      data-block-index={index}
                      onFocus={() => setActiveTextBlock(index)}
                    >
                      <AtomicCodeMirrorEditor
                        documentId={`${activeNote.path}#note-block-${index}`}
                        markdownSource={block.text}
                        readOnly={view === 'read' || readOnly}
                        onMarkdownChange={(markdown) => updateNoteBlock(index, markdown)}
                        onLinkClick={(url) => window.open(url, '_blank', 'noopener,noreferrer')}
                        extensions={[wikiExtension]}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            <section className="lava-legend-greeting" aria-label="Легенда">
              <h1>{legendGreeting(currentTime)}</h1>
            </section>
            <div className={`lava-home-frame${homeView ? ' has-view' : ''}`}>
              {homeView ? <PluginViewHost key={homeView.id} view={homeView} /> : null}
            </div>
          </>
        )}
        </main>
      </div>

      {/* Нижняя капсула Obsidian 1.16. На главной скрыта по просьбе Андрея: на пустом экране
          вкладки и поиск не несут смысла, но код сохранён — пригодится, когда откроется заметка
          или плагин. Справа — FAB «+». */}
      {(activeNote || activePluginView) && (
        <nav className="lava-bottom-nav lava-bottom-nav--native" aria-label="Действия">
          <button type="button" className="nav-button" aria-label="Вкладки" onClick={() => setSheet('tabs')}>
            <span className="tab-badge">{tabCount}</span>
          </button>
          <button type="button" className="nav-button" aria-label="Быстрый переход" onClick={() => setSheet('quick')}>
            <Icon name="search" />
          </button>
        </nav>
      )}
      {(!activePluginView || activePluginActions.length > 0) && (
        <>
          <button
            type="button"
            className={`lava-action-fab${plusOpen ? ' is-open' : ''}`}
            aria-label={plusOpen ? 'Закрыть действия' : 'Добавить'}
            aria-expanded={plusOpen}
            onClick={() => setPlusOpen((prev) => !prev)}
          >
            <Icon name={plusOpen ? 'close' : 'plus'} />
          </button>
          {plusOpen && (
            <div className="note-add-chips" role="menu" aria-label={activePluginView ? `Действия: ${activePluginView.name}` : 'Добавить в заметку'}>
              {activePluginView ? activePluginActions.map((action, index) => (
                <button
                  key={`${activePluginView.id}:${action.id}:${index}`}
                  type="button"
                  role="menuitem"
                  className="drawer-chip"
                  onClick={() => handlePluginAction(action)}
                >
                  <Icon name={pluginIcon(action.icon)} size={18} />
                  <span>{action.label}</span>
                </button>
              )) : activeNote ? (
                <>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => openAttachmentPicker('image')}>
                    <Icon name="image" size={18} />
                    <span>Фото</span>
                  </button>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => openAttachmentPicker('video')}>
                    <Icon name="video" size={18} />
                    <span>Видео</span>
                  </button>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => openAttachmentPicker('file')}>
                    <Icon name="file" size={18} />
                    <span>Файл</span>
                  </button>
                </>
              ) : (
                <>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => { setPlusOpen(false); void createNote(); }}>
                    <Icon name="pen" size={18} />
                    <span>Заметка</span>
                  </button>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => { setPlusOpen(false); void createNote().then(() => openAttachmentPicker('image')); }}>
                    <Icon name="image" size={18} />
                    <span>Фото</span>
                  </button>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => { setPlusOpen(false); void createNote().then(() => openAttachmentPicker('video')); }}>
                    <Icon name="video" size={18} />
                    <span>Видео</span>
                  </button>
                  <button type="button" role="menuitem" className="drawer-chip" onClick={() => { setPlusOpen(false); void createNote().then(() => openAttachmentPicker('file')); }}>
                    <Icon name="file" size={18} />
                    <span>Файл</span>
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {/* Боковая панель с файлами / поиском */}
      {drawerOpen && (
        <div className="lava-layer drawer-layer">
          <button
            type="button"
            className="lava-scrim"
            aria-label="Закрыть боковую панель"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="lava-drawer" role="dialog" aria-modal="true" aria-label="Записи">
            <div className="drawer-head drawer-head--native">
              <button
                type="button"
                className="drawer-vault-switch"
                onClick={() => {
                  setDrawerMode('files');
                  setSelectedTag(null);
                  setSelectedProperty(null);
                }}
              >
                <span>{drawerMode === 'files' ? vaultState.vaultName : drawerTitle}</span>
                <Icon name="collapse" size={18} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Закрыть панель"
                onClick={() => setDrawerOpen(false)}
              >
                <Icon name="close" />
              </button>
            </div>

            {drawerMode === 'search' && (
              <div className="drawer-search">
                <label className="search-field">
                  <Icon name="search" size={19} />
                  <input
                    type="search"
                    value={drawerQuery}
                    placeholder="Найти в заметках"
                    aria-label="Поиск по тексту"
                    onChange={(event) => setDrawerQuery(event.target.value)}
                  />
                </label>
              </div>
            )}
            {drawerMode === 'files' && showFileFilter && (
              <div className="drawer-search drawer-search--filter">
                <label className="search-field">
                  <Icon name="search" size={19} />
                  <input
                    type="search"
                    value={fileFilter}
                    placeholder="Фильтр файлов"
                    aria-label="Фильтр файлов"
                    onChange={(event) => setFileFilter(event.target.value)}
                  />
                </label>
              </div>
            )}

            <div className="drawer-body">
              {drawerMode === 'files' && pluginMenuViews.length > 0 && (
                <div className="drawer-plugin-views" role="list" aria-label="Плагины">
                  <p className="drawer-plugin-views__title">Плагины</p>
                  {pluginMenuViews.map((view) => (
                    <button
                      key={view.id}
                      type="button"
                      role="listitem"
                      className="file-row drawer-plugin-view"
                      onClick={() => openPluginView(view.id)}
                    >
                      <Icon name={pluginIcon(view.icon)} size={19} />
                      <span>{view.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {drawerMode === 'files' ? (
                orderedNotes.length > 0 || vaultState.folders.length > 0 ? (
                  <div className="file-tree" role="tree" aria-label="Файлы и папки">
                    {(() => {
                      const renderNote = (note: NoteRecord, depth: number) => {
                        const decoration = plugins.getFileDecoration(note.path, 'note');
                        return (
                          <button
                            key={note.path}
                            type="button"
                            role="treeitem"
                            className={`file-row${note.path === activeNote?.path ? ' is-active' : ''}`}
                            style={{ '--depth': depth } as CSSProperties}
                            onClick={() => openNote(note.path)}
                          >
                            {decoration && <FileDecorationIcon decoration={decoration} />}
                            <span>{note.title}</span>
                          </button>
                        );
                      };
                      const renderFolder = (node: FolderNode, depth: number): ReactNode => {
                        const collapsed = collapsedFolders.includes(node.path);
                        const decoration = plugins.getFileDecoration(node.path, 'folder');
                        return (
                          <div key={node.path} className="folder-branch" role="treeitem" aria-expanded={!collapsed}>
                            <div className="folder-row" style={{ '--depth': depth } as CSSProperties}>
                              <button
                                type="button"
                                className={`folder-toggle${collapsed ? ' is-collapsed' : ''}`}
                                aria-label={collapsed ? `Развернуть папку ${node.name}` : `Свернуть папку ${node.name}`}
                                aria-expanded={!collapsed}
                                onClick={() => toggleFolder(node.path)}
                              >
                                <Icon name="chevron" size={18} />
                              </button>
                              <button type="button" className="folder-name" onClick={() => toggleFolder(node.path)}>
                                {decoration ? <FileDecorationIcon decoration={decoration} /> : <Icon name="folder" size={19} />}
                                <span>{node.name}</span>
                              </button>
                              <button
                                type="button"
                                className="icon-button folder-add"
                                aria-label={`Новая заметка в папке ${node.name}`}
                                onClick={() => void createNote(undefined, node.path)}
                              >
                                <Icon name="plus" size={18} />
                              </button>
                              <button
                                type="button"
                                className="icon-button folder-more"
                                aria-label={`Действия с папкой ${node.name}`}
                                onClick={() => setFolderMenu(folderMenu === node.path ? null : node.path)}
                              >
                                <Icon name="dots" size={18} />
                              </button>
                            </div>
                            {folderMenu === node.path && (
                              <div className="folder-menu" role="menu">
                                <button type="button" role="menuitem" onClick={() => { setFolderMenu(null); void createNote(undefined, node.path); }}>Новая заметка</button>
                                <button type="button" role="menuitem" onClick={() => void renameFolderFlow(node.path)}>Переименовать</button>
                                <button type="button" role="menuitem" onClick={() => void deleteFolderFlow(node.path)}>Удалить</button>
                              </div>
                            )}
                            {!collapsed && (
                              <div className="folder-children">
                                {node.folders.map((child) => renderFolder(child, depth + 1))}
                                {node.notes.map((note) => renderNote(note, depth + 1))}
                              </div>
                            )}
                          </div>
                        );
                      };
                      return (
                        <>
                          {folderTree.folders.map((folder) => renderFolder(folder, 0))}
                          {folderTree.notes.map((note) => renderNote(note, 0))}
                        </>
                      );
                    })()}
                  </div>
                ) : (
                  <p className="drawer-empty">Пока нет ни одной записи.</p>
                )
              ) : drawerMode === 'search' ? (
                drawerQuery.trim() ? (
                drawerSearchResults.length > 0 ? (
                  <div className="search-results">
                    {drawerSearchResults.map((result) => (
                      <button
                        key={result.path}
                        type="button"
                        className="search-result"
                        onClick={() => openNote(result.path)}
                      >
                        <span className="search-result__title">
                          <Icon name="file" size={18} />
                          {result.title}
                        </span>
                        <span className="search-result__snippet">
                          <Snippet text={result.snippet} ranges={result.highlights} />
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="drawer-empty">Ничего не нашлось. Попробуй другое слово.</p>
                )
                ) : (
                  <p className="drawer-empty">Введи слово или фразу — Lava ищет по тексту всех заметок.</p>
                )
              ) : drawerMode === 'bookmarks' ? (
                bookmarkedNotes.length > 0 ? (
                  <div className="file-list" role="list">
                    {bookmarkedNotes.map((note) => (
                      <button
                        key={note.path}
                        type="button"
                        role="listitem"
                        className={`file-row${note.path === activeNote?.path ? ' is-active' : ''}`}
                        onClick={() => openNote(note.path)}
                      >
                        <Icon name="file" size={20} />
                        <span>{note.title}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="drawer-empty">
                    Закладок пока нет. Открой заметку и добавь её в закладки через меню из трёх точек.
                  </p>
                )
                ) : drawerMode === 'properties' ? (
                  selectedProperty ? (
                    <>
                      <button type="button" className="tag-filter-head" onClick={() => setSelectedProperty(null)}>
                        <Icon name="back" size={18} />
                        <span>Все свойства</span>
                      </button>
                      {propertyNotes.length > 0 ? (
                        <div className="file-list" role="list">
                          {propertyNotes.map((note) => (
                            <button
                              key={note.path}
                              type="button"
                              role="listitem"
                              className={`file-row${note.path === activeNote?.path ? ' is-active' : ''}`}
                              onClick={() => openNote(note.path)}
                            >
                              <span>{note.title}</span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="drawer-empty">С этим свойством пока нет заметок.</p>
                      )}
                    </>
                  ) : allProperties.length > 0 ? (
                    <div className="tag-list property-list">
                      {allProperties.map(([key, count]) => (
                        <button key={key} type="button" className="tag-row property-row" onClick={() => setSelectedProperty(key)}>
                          <span>{key}</span>
                          <small>{count}</small>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="drawer-empty">Свойств пока нет. Добавь свойство в заметку.</p>
                  )
                ) : selectedTag ? (
                <>
                  <button type="button" className="tag-filter-head" onClick={() => setSelectedTag(null)}>
                    <Icon name="back" size={18} />
                    <span>Все теги</span>
                  </button>
                  {taggedNotes.length > 0 ? (
                    <div className="file-list" role="list">
                      {taggedNotes.map((note) => (
                        <button
                          key={note.path}
                          type="button"
                          role="listitem"
                          className={`file-row${note.path === activeNote?.path ? ' is-active' : ''}`}
                          onClick={() => openNote(note.path)}
                        >
                          <Icon name="file" size={20} />
                          <span>{note.title}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="drawer-empty">С этим тегом пока нет заметок.</p>
                  )}
                </>
              ) : tags.length > 0 ? (
                <div className="tag-list">
                  {tags.map((tag) => (
                    <button key={tag.tag} type="button" className="tag-row" onClick={() => setSelectedTag(tag.tag)}>
                      <span>#{tag.tag}</span>
                      <small>{tag.count}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="drawer-empty">Тегов пока нет. Добавь #тег в текст заметки или в её свойства.</p>
              )}
            </div>

            {modeChipsOpen && (
              <div className="drawer-quick-chips" role="menu" aria-label="Режимы панели">
                {drawerMode !== 'files' && (
                  <button
                    type="button"
                    role="menuitem"
                    className="drawer-chip"
                    onClick={() => chooseDrawerMode('files')}
                  >
                    <Icon name="folder" size={18} />
                    <span>Файлы</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="drawer-chip"
                  onClick={() => chooseDrawerMode('bookmarks')}
                >
                  <Icon name="bookmark" size={18} />
                  <span>Закладки</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="drawer-chip"
                  onClick={() => chooseDrawerMode('properties')}
                >
                  <Icon name="sliders" size={18} />
                  <span>Все свойства</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="drawer-chip"
                  onClick={() => chooseDrawerMode('tags')}
                >
                  <Icon name="tag" size={18} />
                  <span>Теги</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="drawer-chip"
                  onClick={() => chooseDrawerMode('search')}
                >
                  <Icon name="search" size={18} />
                  <span>Поиск</span>
                </button>
              </div>
            )}
            <div className="drawer-foot drawer-foot--native">
              <div className="drawer-foot__split">
              <button
                type="button"
                className={`drawer-mode-button${modeChipsOpen ? ' is-open' : ''}`}
                aria-expanded={modeChipsOpen}
                onClick={() => setModeChipsOpen((prev) => !prev)}
              >
                <Icon name="folder" size={20} />
                <span>{drawerModeLabel}</span>
                <Icon name="collapse" size={18} />
              </button>
              <button
                type="button"
                className="round-button drawer-more"
                aria-label="Меню файлового менеджера"
                onClick={() => {
                  setModeChipsOpen(false);
                  setDrawerMenuOpen(true);
                  setSortMenuOpen(false);
                }}
              >
                <Icon name="dots" size={22} />
              </button>
              </div>
              <button type="button" className="round-button drawer-settings-button" aria-label="Настройки" onClick={openSettings}>
                <Icon name="settings" size={22} />
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Правое меню — выдвигается справа, зеркально левой панели */}
      {rightDrawerOpen && (
        <div className="lava-layer right-drawer-layer">
          <button type="button" className="lava-scrim" aria-label="Закрыть правое меню" onClick={() => setRightDrawerOpen(false)} />
          <aside className="lava-drawer lava-drawer--right right-drawer" role="dialog" aria-modal="true" aria-label="Настройки">
            <div className="right-drawer__head">
              <h2>{activePluginView ? activePluginView.name : activeNote ? 'Настройки заметки' : 'Настройки'}</h2>
              <button type="button" className="icon-button" aria-label="Закрыть настройки" onClick={() => setRightDrawerOpen(false)}>
                <Icon name="close" size={22} />
              </button>
            </div>
            <div className="right-drawer__body">
              {activePluginView ? (
                <div className="sheet-list">
                  {activePluginMenuActions.map((action, index) => (
                    <button
                      key={`${activePluginView.id}:right-menu:${action.id}:${index}`}
                      type="button"
                      className="sheet-action"
                      onClick={() => { setRightDrawerOpen(false); handlePluginAction(action); }}
                    >
                      <Icon name={pluginIcon(action.icon)} size={20} />
                      <span>{action.label}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="sheet-action"
                    onClick={() => { setRightDrawerOpen(false); setPlusOpen(false); setPluginViewId(null); }}
                  >
                    <Icon name="back" size={20} />
                    <span>Закрыть экран плагина</span>
                  </button>
                </div>
              ) : activeNote ? (
                <div className="sheet-list">
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); void toggleView(); }}>
                    <Icon name={view === 'edit' ? 'book' : 'pen'} size={20} />
                    <span>{view === 'edit' ? 'Режим чтения' : 'Режим редактирования'}</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); togglePin(activeNote.path); }}>
                    <Icon name="pin" size={20} />
                    <span>{pinned.includes(activeNote.path) ? 'Открепить' : 'Закрепить сверху'}</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); toggleBookmark(activeNote.path); }}>
                    <Icon name="bookmark" size={20} />
                    <span>{bookmarks.includes(activeNote.path) ? 'Убрать из закладок' : 'Добавить в закладки'}</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); focusTitleForRename(); }}>
                    <Icon name="pen" size={20} />
                    <span>Переименовать</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); setSheet('backlinks'); }}>
                    <Icon name="link" size={20} />
                    <span>Обратные ссылки</span>
                    <span className="sheet-action__badge">{backlinkNotes.length}</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); setSheet('move'); }}>
                    <Icon name="file" size={20} />
                    <span>Переместить в папку…</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); setSheet('merge'); }}>
                    <Icon name="link" size={20} />
                    <span>Слить с другой заметкой…</span>
                  </button>
                  <button type="button" className="sheet-action" onClick={() => { setRightDrawerOpen(false); setSheet('property'); }}>
                    <Icon name="plus" size={20} />
                    <span>Добавить свойство…</span>
                  </button>
                  <button type="button" className="sheet-action sheet-action--danger" onClick={() => { setRightDrawerOpen(false); setSheet('delete'); }}>
                    <Icon name="trash" size={20} />
                    <span>Удалить запись</span>
                  </button>
                </div>
              ) : (
                <p className="right-drawer__empty">Открой заметку или плагин — здесь появятся настройки того, с чем работаешь.</p>
              )}
            </div>
          </aside>
        </div>
      )}

      {drawerMenuOpen && (
        <div className="lava-layer sheet-layer">
          <button
            type="button"
            className="lava-scrim"
            aria-label="Закрыть меню файлового менеджера"
            onClick={() => { setDrawerMenuOpen(false); setSortMenuOpen(false); }}
          />
          <section className="lava-sheet lava-sheet--menu drawer-menu-sheet" role="dialog" aria-modal="true" aria-label="Файловый менеджер">
            <div className="drawer-menu-list">
              <button type="button" className="drawer-menu-row" onClick={() => { setDrawerMenuOpen(false); setSortMenuOpen(false); }}>
                <Icon name="close" size={20} />
                <span>Закрыть</span>
              </button>
              <div className="drawer-menu-divider" />
              <button
                type="button"
                className="drawer-menu-row"
                onClick={() => {
                  setShowFileFilter((prev) => !prev);
                  setFileFilter('');
                  setDrawerMenuOpen(false);
                }}
              >
                <Icon name="search" size={20} />
                <span>{showFileFilter ? 'Скрыть фильтр поиска' : 'Показать фильтр поиска'}</span>
              </button>
              <button
                type="button"
                className="drawer-menu-row"
                onClick={() => { setDrawerMenuOpen(false); setSortMenuOpen(false); chooseDrawerMode('search'); }}
              >
                <Icon name="search" size={20} />
                <span>Поиск по заметкам</span>
              </button>
              <button
                type="button"
                className="drawer-menu-row"
                onClick={() => {
                  setCollapsedFolders(vaultState.folders.length > 0 && vaultState.folders.every((folder) => collapsedFolders.includes(folder)) ? [] : [...vaultState.folders]);
                  setDrawerMenuOpen(false);
                }}
              >
                <Icon name="collapse" size={20} />
                <span>{vaultState.folders.length > 0 && vaultState.folders.every((folder) => collapsedFolders.includes(folder)) ? 'Развернуть все' : 'Свернуть все'}</span>
              </button>
              <button
                type="button"
                className="drawer-menu-row"
                aria-pressed={autoReveal}
                onClick={() => { setAutoReveal((prev) => !prev); setDrawerMenuOpen(false); }}
              >
                <Icon name="file" size={20} />
                <span>Автоматическое отображение текущего файла</span>
                {autoReveal && <Icon name="check" size={18} />}
              </button>
              <button
                type="button"
                className="drawer-menu-row"
                aria-expanded={sortMenuOpen}
                onClick={() => setSortMenuOpen((prev) => !prev)}
              >
                <Icon name="sort" size={20} />
                <span>Сортировать</span>
                <Icon name={sortMenuOpen ? 'chevron' : 'forward'} size={18} />
              </button>
              {sortMenuOpen && (
                <div className="drawer-sort-options">
                  {([
                    ['name-asc', 'А → Я'],
                    ['name-desc', 'Я → А'],
                    ['mtime-desc', 'По изменению'],
                  ] as [FolderSort, string][]).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className="drawer-menu-row drawer-menu-row--sub"
                      onClick={() => { setFolderSort(mode); setDrawerMenuOpen(false); setSortMenuOpen(false); }}
                    >
                      <span>{label}</span>
                      {folderSort === mode && <Icon name="check" size={18} />}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" className="drawer-menu-row" onClick={() => { setDrawerMenuOpen(false); setSortMenuOpen(false); setDrawerOpen(false); setSheet('commands'); }}>
                <Icon name="menu" size={20} />
                <span>Команды</span>
              </button>
              <button type="button" className="drawer-menu-row" onClick={() => { setDrawerMenuOpen(false); void createFolderFlow(); }}>
                <Icon name="folderPlus" size={20} />
                <span>Новая папка</span>
              </button>
              <button type="button" className="drawer-menu-row" onClick={() => { setDrawerMenuOpen(false); void createNote(); }}>
                <Icon name="pen" size={20} />
                <span>Новая заметка</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Экран графа */}
      {/* Экран плагина */}
      {activePluginView && (
        <section className={`lava-plugin-screen${activePluginActions.length > 0 ? ' has-actions' : ''}`} role="dialog" aria-modal="true" aria-label={activePluginView.name}>
          <header className="lava-topbar lava-graph-topbar">
            <button type="button" className="round-button" aria-label="Закрыть экран плагина" onClick={() => { setPlusOpen(false); setPluginViewId(null); }}>
              <Icon name="back" />
            </button>
            <h1>{activePluginView.name}</h1>
            <button
              type="button"
              className="round-button"
              aria-label={`Настройки плагина: ${activePluginView.name}`}
              onClick={() => {
                setPlusOpen(false);
                setRightDrawerOpen(true);
              }}
            >
              <Icon name="sidebarRight" />
            </button>
          </header>
          <div className="lava-plugin-body">
            <PluginViewHost view={activePluginView} />
          </div>
        </section>
      )}

      {/* Быстрый переход и палитра команд — overlay поверх заметки, как в Obsidian */}
      {searchOverlayOpen && (
        <div className={`lava-layer lava-search-layer lava-search-overlay lava-search-layer--${sheet}`}>
          <button type="button" className="lava-scrim" aria-label="Закрыть" onClick={closeSheet} />
          <div className={`lava-search lava-search--${sheet}`} role="dialog" aria-modal="true" aria-label={sheetTitleText}>
            {sheet === 'quick' && (
              <>
                <label className="lava-search-field">
                  <Icon name="search" size={20} />
                  <input
                    ref={quickInputRef}
                    autoFocus
                    value={quickQuery}
                    placeholder="Название заметки"
                    aria-label="Название заметки"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setQuickQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        if (quickResults.length > 0) setQuickIndex((index) => Math.min(index + 1, quickResults.length - 1));
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        setQuickIndex((index) => Math.max(index - 1, 0));
                      } else if (event.key === 'Enter') {
                        event.preventDefault();
                        const target = quickResults[quickIndex];
                        if (target) openNote(target.path);
                        else if (quickQuery.trim()) void createNote(quickQuery.trim());
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        closeSheet();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="lava-search-clear"
                    aria-label={quickQuery ? 'Очистить' : 'Закрыть'}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (quickQuery) {
                        setQuickQuery('');
                        setQuickIndex(0);
                        quickInputRef.current?.focus();
                      } else {
                        closeSheet();
                      }
                    }}
                  >
                    <Icon name="close" size={18} />
                  </button>
                </label>
                <div className="quick-list lava-search-list" role="listbox" aria-label="Заметки">
                  {quickResults.map((note, index) => (
                    <button
                      key={note.path}
                      type="button"
                      role="option"
                      aria-selected={index === quickIndex}
                      className={`quick-row${index === quickIndex ? ' is-selected' : ''}`}
                      onMouseEnter={() => setQuickIndex(index)}
                      onClick={() => openNote(note.path)}
                    >
                      <span>{note.title}</span>
                      {note.path.includes('/') && note.path !== note.title && <small>{note.path}</small>}
                    </button>
                  ))}
                  {quickQuery.trim() !== '' && !quickHasExact && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="quick-row quick-row--create"
                      onClick={() => void createNote(quickQuery.trim())}
                    >
                      <Icon name="plus" size={19} />
                      <span>Создать «{quickQuery.trim()}»</span>
                    </button>
                  )}
                  {quickResults.length === 0 && quickQuery.trim() === '' && (
                    <p className="lava-search-hint">Начни вводить название — Lava найдёт заметку или создаст новую.</p>
                  )}
                </div>
              </>
            )}
            {sheet === 'commands' && (
              <>
                <div className="command-list lava-search-list" role="listbox" aria-label="Команды">
                  {filteredCommands.map((command, index) => (
                    <button
                      key={command.id}
                      type="button"
                      role="option"
                      aria-selected={index === commandIndex}
                      className={`command-row${index === commandIndex ? ' is-selected' : ''}`}
                      onMouseEnter={() => setCommandIndex(index)}
                      onClick={() => runCommand(command)}
                    >
                      <Icon name={command.icon} size={19} />
                      <span>
                        {command.label}
                        <small>{command.hint}</small>
                      </span>
                    </button>
                  ))}
                  {filteredCommands.length === 0 && <p className="lava-search-hint">Такой команды нет.</p>}
                </div>
                <label className="lava-search-field lava-palette-field">
                  <Icon name="search" size={20} />
                  <input
                    ref={commandInputRef}
                    autoFocus
                    value={commandQuery}
                    placeholder="Найти команду"
                    aria-label="Найти команду"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setCommandQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        if (filteredCommands.length > 0) setCommandIndex((index) => Math.min(index + 1, filteredCommands.length - 1));
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        setCommandIndex((index) => Math.max(index - 1, 0));
                      } else if (event.key === 'Enter') {
                        event.preventDefault();
                        runCommand(filteredCommands[commandIndex]);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        closeSheet();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="lava-search-clear"
                    aria-label={commandQuery ? 'Очистить' : 'Закрыть'}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (commandQuery) {
                        setCommandQuery('');
                        setCommandIndex(0);
                        commandInputRef.current?.focus();
                      } else {
                        closeSheet();
                      }
                    }}
                  >
                    <Icon name="close" size={18} />
                  </button>
                </label>
              </>
            )}
          </div>
        </div>
      )}

      {/* Шторки */}
      <AppSheets vm={{ accent, accentInfo, activeNote, activeTabId, addProperty, backlinkNotes, bookmarks, busy, closeSheet, closeTab, cssSnippets, deleteActive, drawerMode, editorFontSize, exportVault, focusTitleForRename, folders, graphCount, graphLinks, handleSnippetFiles, importVault, inactiveTabs, installCatalogPlugin, linkByTags, loadPluginCatalog, mergeInto, moveActive, moveFolder, noteWord, openNewTab, openNote, openPluginView, orderedNotes, pinned, pluginCatalog, pluginCatalogError, pluginCatalogLoading, pluginState, plugins, propertyKey, propertyValue, removeCssSnippet, searchOverlayOpen, setAccent, setDrawerMode, setDrawerQuery, setEditorFontSize, setLinkByTags, setMoveFolder, setPropertyKey, setPropertyValue, setSelectedTag, setSheet, setShowProperties, setShowUnresolved, setThemeMode, sheet, sheetTitleText, showProperties, showUnresolved, store, switchTab, themeLabel, themeMode, toggleBookmark, toggleCssSnippet, togglePin, togglePlugin, toggleView, uninstallPlugin, vaultState, view, homeViewId, setHomeViewId, secretVault, safeMode, enterSafeMode, exitSafeMode }} />

      <SelectionFormatBar active={!sheet && !searchOverlayOpen} onActiveChange={handleSelectionFormatBarActive} />

      {/* Уведомление */}
      {toast && (
        <div className={`lava-toast${toast.tone === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      )}
      {importProgress && (
        <div className="lava-import-progress" role="status" aria-live="polite">
          <span>
            {importProgress.phase === 'reading'
              ? `Чтение архива… ${Math.min(100, Math.round((importProgress.completed / Math.max(1, importProgress.total)) * 100))}%`
              : `Импорт… ${importProgress.completed} из ${Math.max(1, importProgress.total)}`}
          </span>
          <button
            type="button"
            className="lava-button lava-button--ghost lava-button--small"
            onClick={cancelImport}
          >
            Отмена
          </button>
        </div>
      )}
    </div>
  );
}
