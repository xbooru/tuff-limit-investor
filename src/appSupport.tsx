import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  ArrowDownAZ, ArrowLeft, ArrowRight, BookOpen, Bookmark, Check, ChevronDown, ChevronsDownUp,
  Download, FileText, Folder, FolderPlus, Image, Link, Menu, MoreVertical, Network, PanelLeft,
  PanelRight, Pencil, Pin, Plus, Search, Settings, SlidersHorizontal, Tag, Trash2, Upload, Video, X,
  type LucideIcon,
} from 'lucide-react';
import { type NoteRecord } from './services/noteStore';

export type ViewMode = 'edit' | 'read';
export type FolderSort = 'name-asc' | 'name-desc' | 'mtime-desc';
export type DrawerMode = 'files' | 'search' | 'bookmarks' | 'tags' | 'properties';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AccentName = 'slate' | 'violet' | 'green' | 'amber';

export interface FolderNode {
  path: string;
  name: string;
  folders: FolderNode[];
  notes: NoteRecord[];
}

export const ATTACHMENT_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|avi|mkv)$/i;

export function extractAttachmentPaths(body: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const path = raw.trim().replace(/^["']|["']$/g, '');
    if (!path || /^[a-z]+:/i.test(path) || seen.has(path)) return;
    if (!path.startsWith('attachments/') && !ATTACHMENT_EXT.test(path)) return;
    seen.add(path);
    found.push(path);
  };
  for (const match of body.matchAll(/!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g)) add(match[1]);
  for (const match of body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) add(match[1]);
  return found;
}

export type NoteBlock =
  | { kind: 'text'; text: string }
  | { kind: 'attachment'; path: string };

export const ATTACHMENT_LINE = /^\s*(?:!\[\[(attachments\/[^\]|#]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\((attachments\/[^)\s]+)\))\s*$/;

/** Split markdown into editable text blocks and inline attachment blocks. */
export function parseNoteBlocks(body: string): NoteBlock[] {
  if (!body.split('\n').some((line) => ATTACHMENT_LINE.test(line))) {
    return [{ kind: 'text', text: body }];
  }
  const blocks: NoteBlock[] = [];
  let buffer: string[] = [];
  const flush = (): void => {
    const text = buffer.join('\n').replace(/^\n+|\n+$/g, '');
    buffer = [];
    if (text.length > 0) blocks.push({ kind: 'text', text });
  };
  for (const line of body.split('\n')) {
    const match = line.match(ATTACHMENT_LINE);
    if (match) {
      flush();
      const path = match[1] ?? match[2];
      if (path) blocks.push({ kind: 'attachment', path });
    } else {
      buffer.push(line);
    }
  }
  flush();
  return blocks.length > 0 ? blocks : [{ kind: 'text', text: body }];
}

/** Add empty text blocks at the edges so the user can type before/after media. */
export function displayNoteBlocks(body: string): NoteBlock[] {
  const blocks = parseNoteBlocks(body);
  if (!blocks.some((block) => block.kind === 'attachment')) return blocks;
  const display = [...blocks];
  if (display.length === 0 || display[0].kind !== 'text') display.unshift({ kind: 'text', text: '' });
  if (display[display.length - 1].kind !== 'text') display.push({ kind: 'text', text: '' });
  return display;
}

export function serializeNoteBlocks(blocks: NoteBlock[]): string {
  if (!blocks.some((block) => block.kind === 'attachment')) {
    return blocks.filter((block): block is { kind: 'text'; text: string } => block.kind === 'text').map((block) => block.text).join('');
  }
  return blocks
    .map((block) => block.kind === 'text' ? block.text.replace(/^\n+|\n+$/g, '') : `![[${block.path}]]`)
    .filter((part) => part.length > 0)
    .join('\n\n');
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

export type SheetKind =
  | 'note'
  | 'backlinks'
  | 'quick'
  | 'commands'
  | 'tabs'
  | 'modes'
  | 'settings'
  | 'appearance'
  | 'snippets'
  | 'editor'
  | 'vault'
  | 'about'
  | 'graph-settings'
  | 'move'
  | 'merge'
  | 'property'
  | 'plugins'
  | 'home'
  | 'delete'
  | 'secrets'
  | null;

export interface HistoryState {
  stack: string[];
  index: number;
}

export interface TabState {
  id: string;
  path: string | null;
  stack: string[];
  index: number;
}

export interface ToastState {
  message: string;
  tone: 'info' | 'error';
}

export interface CommandItem {
  id: string;
  label: string;
  hint: string;
  icon: IconName;
  run: () => void | Promise<void>;
}

export type IconName =
  | 'sidebar'
  | 'sidebarRight'
  | 'book'
  | 'pen'
  | 'dots'
  | 'search'
  | 'plus'
  | 'menu'
  | 'back'
  | 'forward'
  | 'file'
  | 'settings'
  | 'close'
  | 'trash'
  | 'graph'
  | 'link'
  | 'download'
  | 'upload'
  | 'check'
  | 'chevron'
  | 'sliders'
  | 'pin'
  | 'bookmark'
  | 'tag'
  | 'folder'
  | 'folderPlus'
  | 'sort'
  | 'collapse'
  | 'image'
  | 'video';

export const ICONS: Record<IconName, LucideIcon> = {
  sidebar: PanelLeft,
  sidebarRight: PanelRight,
  book: BookOpen,
  pen: Pencil,
  dots: MoreVertical,
  search: Search,
  plus: Plus,
  menu: Menu,
  back: ArrowLeft,
  forward: ArrowRight,
  file: FileText,
  settings: Settings,
  close: X,
  trash: Trash2,
  graph: Network,
  link: Link,
  download: Download,
  upload: Upload,
  check: Check,
  chevron: ChevronDown,
  sliders: SlidersHorizontal,
  pin: Pin,
  bookmark: Bookmark,
  tag: Tag,
  folder: Folder,
  folderPlus: FolderPlus,
  sort: ArrowDownAZ,
  collapse: ChevronsDownUp,
  image: Image,
  video: Video,
};

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  const Component = ICONS[name] ?? SlidersHorizontal;
  return (
    <Component
      className="icon"
      size={size}
      strokeWidth={1.8}
      aria-hidden="true"
      focusable="false"
    />
  );
}

/** Plugin-supplied icon names are optional; unknown names fall back to a generic icon. */
export function pluginIcon(name?: string): IconName {
  return name && name in ICONS ? (name as IconName) : 'sliders';
}

export const ACCENTS: { id: AccentName; label: string; color: string }[] = [
  { id: 'slate', label: 'Серо-синий', color: '#7992a0' },
  { id: 'violet', label: 'Лавандовый', color: '#b09cff' },
  { id: 'green', label: 'Зелёный', color: '#8fd3a6' },
  { id: 'amber', label: 'Янтарный', color: '#e5b567' },
];

export function sanitizeTitle(value: string): string {
  return value
    .replace(/[\\/:*?"<>|#^\[\]]/g, ' ')
    .replace(/[.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
}

export function plural(count: number, one: string, few: string, many: string): string {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
  return many;
}

export function propertyText(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => propertyText(item)).join(', ');
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function parsePropertyValue(raw: string): unknown {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('[') && value.endsWith(']')) || (value.startsWith('{') && value.endsWith('}'))) {
    try {
      return JSON.parse(value);
    } catch {
      // Not valid JSON — keep the text as a normal string property.
    }
  }
  return value;
}

export function sheetTitle(sheet: SheetKind): string {
  switch (sheet) {
    case 'note':
      return 'Запись';
    case 'backlinks':
      return 'Обратные ссылки';
    case 'quick':
      return 'Найти или создать';
    case 'commands':
      return 'Команды';
    case 'tabs':
      return 'Вкладки';
    case 'modes':
      return 'Что показать';
    case 'settings':
      return 'Настройки';
    case 'appearance':
      return 'Оформление';
    case 'snippets':
      return 'Темы и CSS-сниппеты';
    case 'editor':
      return 'Редактор';
    case 'vault':
      return 'Хранилище';
    case 'about':
      return 'О Lava';
    case 'graph-settings':
      return 'Настройки графа';
    case 'move':
      return 'Переместить заметку';
    case 'merge':
      return 'Слить с другой заметкой';
    case 'property':
      return 'Добавить свойство';
    case 'plugins':
      return 'Плагины';
    case 'home':
      return 'Home';
    case 'secrets':
      return 'Секретные заметки';
    case 'delete':
      return 'Удалить запись?';
    default:
      return '';
  }
}

/** Подсветка совпадений в сниппете поиска. */
export function Snippet({ text, ranges }: { text: string; ranges: { start: number; end: number }[] }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    if (range.start > text.length) break;
    parts.push(text.slice(cursor, Math.min(range.start, text.length)));
    parts.push(<mark key={`${range.start}-${range.end}`}>{text.slice(range.start, Math.min(range.end, text.length))}</mark>);
    cursor = Math.min(range.end, text.length);
  }
  parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function InlineTitle({
  note,
  editing,
  onRename,
  inputRef,
}: {
  note: NoteRecord;
  editing: boolean;
  onRename: (title: string) => Promise<void>;
  inputRef: RefObject<HTMLInputElement>;
}) {
  const [value, setValue] = useState(note.title);
  const cancelledRef = useRef(false);

  useEffect(() => {
    setValue(note.title);
  }, [note.path, note.title]);

  if (!editing) {
    return <h1 className="lava-inline-title">{note.title}</h1>;
  }

  return (
    <input
      ref={inputRef}
      className="lava-inline-title-input"
      value={value}
      aria-label="Название записи"
      spellCheck={false}
      onChange={(event) => {
        cancelledRef.current = false;
        setValue(event.target.value);
      }}
      onBlur={() => {
        if (cancelledRef.current) {
          cancelledRef.current = false;
          setValue(note.title);
          return;
        }
        if (value.trim() && value.trim() !== note.title) void onRename(value);
        else setValue(note.title);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === 'Escape') {
          cancelledRef.current = true;
          setValue(note.title);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  description?: string;
  zip: string;
  /** SHA-256 of the zip, pinned in Core before installation. */
  sha256?: string;
  /** Zip byte length, pinned in Core before installation. */
  size?: number;
  pricing?: 'free' | 'optional' | 'paid';
  available?: boolean;
  screenshot?: string;
  installs?: number;
  stars?: number;
}
