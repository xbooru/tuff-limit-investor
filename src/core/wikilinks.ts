/**
 * Wiki link, embed and tag extraction, plus resolution and backlink indexing.
 *
 * All offsets reported by this module refer to the string passed in, which is
 * why masked code (fences + inline spans) keeps its length: we blank out code
 * instead of deleting it.
 */

/** Minimal note shape needed to resolve links. */
export interface LinkableNote {
  /** Vault-relative path, e.g. `projects/roadmap.md`. */
  path: string;
  /** Display title, usually the file basename without extension. */
  title: string;
}

export interface WikiLink {
  /** Link text before any `|` alias or `#heading` suffix. */
  target: string;
  /** Display text after `|`, when present. */
  alias: string | null;
  /** `#heading` fragment, when present. */
  heading: string | null;
  /** `^block-id` fragment, when present. */
  blockId: string | null;
  /** `![[...]]` embed links are reported separately from normal links. */
  embed: boolean;
  /** Exact source text of the link, including brackets. */
  raw: string;
  /** Inclusive start offset in the source string. */
  start: number;
  /** Exclusive end offset in the source string. */
  end: number;
}

export interface TagRef {
  /** Tag without the leading `#`. May contain `/` for nested tags. */
  tag: string;
  start: number;
  end: number;
}

const FENCE = /(^|\n)( {0,3})(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(?:\n\2\3[^\n]*(?=\n|$)|$)/g;
// Inline code must stay on one line, otherwise a pair of backticks in
// separate spans would blank out everything between them.
const INLINE_CODE = /(`+)(?:(?!\1)[^\n])*?\1/g;

/**
 * Replace every code span and fenced block with spaces of the same length so
 * that character offsets into the result still match the original string.
 */
export function maskCode(source: string): string {
  let out = source;

  out = out.replace(FENCE, (match) => {
    const blanked = match.replace(/[^\n]/g, ' ');
    return blanked;
  });

  out = out.replace(INLINE_CODE, (match) => match.replace(/[^\n]/g, ' '));
  return out;
}

const WIKILINK = /(!?)\[\[([^\[\]]+)\]\]/g;

/** Extract `[[note]]`, `[[note|alias]]`, `[[note#heading]]` and `![[embed]]`. */
export function extractWikiLinks(source: string): WikiLink[] {
  const masked = maskCode(source);
  const links: WikiLink[] = [];
  let match: RegExpExecArray | null;

  WIKILINK.lastIndex = 0;
  while ((match = WIKILINK.exec(masked)) !== null) {
    const [raw, bang, inner] = match;

    // A wiki link must start at a token boundary, otherwise `foo[[bar]]baz`
    // style text and stray brackets produce noise.
    const before = match.index === 0 ? '' : source[match.index - 1];
    if (before && !/[\s([{,]/.test(before)) continue;

    const pipe = inner.indexOf('|');
    const head = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
    const alias = pipe === -1 ? null : inner.slice(pipe + 1).trim() || null;

    let target = head;
    let heading: string | null = null;
    let blockId: string | null = null;

    const caret = target.indexOf('^');
    if (caret !== -1) {
      blockId = target.slice(caret + 1).trim() || null;
      target = target.slice(0, caret);
    }

    const hash = target.indexOf('#');
    if (hash !== -1) {
      heading = target.slice(hash + 1).trim() || null;
      target = target.slice(0, hash);
    }

    links.push({
      target: target.trim(),
      alias,
      heading,
      blockId,
      embed: bang === '!',
      raw,
      start: match.index,
      end: match.index + raw.length,
    });
  }

  return links;
}

// A tag must begin at the start of the text or after whitespace / an opening
// bracket, and must not be preceded by `#` (which would make it `##`).
const TAG = /(?:^|[\s([{,])#([^\s#[\](){}<>,.;:!?'"`]+)/g;

/** Extract `#tag` references, ignoring headings, code, and punctuation runs. */
export function extractTags(source: string): TagRef[] {
  const masked = maskCode(source);
  const tags: TagRef[] = [];
  let match: RegExpExecArray | null;

  TAG.lastIndex = 0;
  while ((match = TAG.exec(masked)) !== null) {
    const value = match[1];
    // Leading `/` is invalid; drop it and remember the offset shift.
    const cleaned = value.replace(/^\/+/, '');
    if (!cleaned) continue;
    // Tags must contain at least one character that is not a separator.
    if (!/[\p{L}\p{N}_]/u.test(cleaned)) continue;

    const offsetInMatch = match[0].length - value.length;
    tags.push({
      tag: cleaned.replace(/\/+$/, ''),
      start: match.index + offsetInMatch,
      end: match.index + match[0].length,
    });
  }

  return tags;
}

/** Drop the extension and normalise separators for comparison. */
export function normalizeLinkPath(target: string): string {
  return target
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\.md$/i, '')
    .replace(/\/+$/, '');
}

export interface Resolution {
  /** Resolved note, or null when the target does not exist yet. */
  note: LinkableNote | null;
  /** True when several notes share the same basename. */
  ambiguous: boolean;
  /** Every candidate that matched, for UI hints. */
  candidates: LinkableNote[];
}

/**
 * Resolve a wiki link target against the known notes.
 * Order: exact path, then unique basename, then case-insensitive match.
 */
export function resolveLink(target: string, notes: readonly LinkableNote[]): Resolution {
  const wanted = normalizeLinkPath(target);
  if (!wanted) return { note: null, ambiguous: false, candidates: [] };

  const exact = notes.filter((n) => normalizeLinkPath(n.path) === wanted);
  if (exact.length === 1) return { note: exact[0], ambiguous: false, candidates: exact };
  if (exact.length > 1) return { note: exact[0], ambiguous: true, candidates: exact };

  const basename = wanted.split('/').pop()!.toLowerCase();
  const byTitle = notes.filter((n) => n.title.toLowerCase() === basename);
  if (byTitle.length === 1) return { note: byTitle[0], ambiguous: false, candidates: byTitle };
  if (byTitle.length > 1) return { note: byTitle[0], ambiguous: true, candidates: byTitle };

  const loose = notes.filter((n) => n.path.toLowerCase().includes(basename));
  if (loose.length === 1) return { note: loose[0], ambiguous: false, candidates: loose };
  if (loose.length > 1) return { note: null, ambiguous: true, candidates: loose };

  return { note: null, ambiguous: false, candidates: [] };
}

export interface NoteIndexEntry extends LinkableNote {
  /** Wiki links found in the note body. */
  links: WikiLink[];
  /** Tags found in the note body. */
  tags: string[];
}

export interface BacklinkIndex {
  /** target path -> notes that link to it. */
  byTarget: Map<string, Set<string>>;
  /** target path -> link instances (for "unlinked mentions" style display). */
  occurrences: Map<string, { from: string; link: WikiLink }[]>;
  /** Targets that no note resolves to, for the graph's ghost nodes. */
  unresolved: Set<string>;
}

/**
 * Build the reverse-link index for a set of notes.
 * Resolution is done once per note so the graph and panels stay in sync.
 */
export function buildBacklinkIndex(entries: readonly NoteIndexEntry[]): BacklinkIndex {
  const byTarget = new Map<string, Set<string>>();
  const occurrences = new Map<string, { from: string; link: WikiLink }[]>();
  const unresolved = new Set<string>();
  const linkables: LinkableNote[] = entries.map((e) => ({ path: e.path, title: e.title }));

  for (const entry of entries) {
    for (const link of entry.links) {
      const wanted = normalizeLinkPath(link.target);
      if (!wanted) continue;

      const resolution = resolveLink(wanted, linkables);
      if (!resolution.note) {
        unresolved.add(wanted);
        continue;
      }

      const key = normalizeLinkPath(resolution.note.path);
      if (key === normalizeLinkPath(entry.path)) continue;

      if (!byTarget.has(key)) byTarget.set(key, new Set());
      byTarget.get(key)!.add(entry.path);

      if (!occurrences.has(key)) occurrences.set(key, []);
      occurrences.get(key)!.push({ from: entry.path, link });
    }
  }

  return { byTarget, occurrences, unresolved };
}

/** Notes linking to `path`, excluding itself. */
export function backlinksFor(index: BacklinkIndex, path: string): string[] {
  const key = normalizeLinkPath(path);
  const sources = index.byTarget.get(key);
  if (!sources) return [];
  return [...sources].filter((p) => normalizeLinkPath(p) !== key).sort();
}

/** Notes that `path` links out to, de-duplicated. */
export function outgoingFor(index: BacklinkIndex, path: string): string[] {
  const key = normalizeLinkPath(path);
  const list = index.occurrences.get(key);
  if (!list) return [];
  return [...new Set(list.map((o) => normalizeLinkPath(o.from)))].sort();
}

/**
 * Suggest completions for a partially typed wiki link.
 * Ranking prefers prefix matches, then shorter paths, then alphabetical.
 */
export function suggestLinks(
  query: string,
  notes: readonly LinkableNote[],
  limit = 20,
): LinkableNote[] {
  const q = normalizeLinkPath(query).toLowerCase();
  const scored: { note: LinkableNote; score: number }[] = [];

  for (const note of notes) {
    const path = normalizeLinkPath(note.path);
    const title = note.title.toLowerCase();
    const full = path.toLowerCase();

    let score = -1;
    if (!q) score = 0;
    else if (title === q) score = 100;
    else if (title.startsWith(q)) score = 80 - Math.min(title.length, 40);
    else if (full.startsWith(q)) score = 60 - Math.min(full.length, 40);
    else if (title.includes(q)) score = 40 - Math.min(title.length, 40);
    else if (full.includes(q)) score = 20 - Math.min(full.length, 40);

    if (score >= 0) scored.push({ note, score });
  }

  scored.sort((a, b) => b.score - a.score || a.note.path.localeCompare(b.note.path));
  return scored.slice(0, limit).map((s) => s.note);
}