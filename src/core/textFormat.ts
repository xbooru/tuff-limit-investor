/** Pure Markdown edits used by the core selection formatting bar. */

export type TextFormatKind = 'bold' | 'italic' | 'link' | 'bullet-list' | 'ordered-list';

export interface TextFormatChange {
  from: number;
  to: number;
  insert: string;
  anchor: number;
  head: number;
}

const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_RE = /^(\s*)\d+[.)]\s+(.*)$/;

/**
 * Returns the CodeMirror-compatible replacement for the selected range, or
 * null when the selection cannot be formatted. Offsets are document offsets.
 */
export function applyTextFormat(
  doc: string,
  from: number,
  to: number,
  kind: TextFormatKind,
): TextFormatChange | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > doc.length || from >= to) return null;
  const selected = doc.slice(from, to);

  if (kind === 'bold' || kind === 'italic') {
    const mark = kind === 'bold' ? '**' : '*';
    const wrapped = selected.length > mark.length * 2 && selected.startsWith(mark) && selected.endsWith(mark);
    // Do not treat **bold** as an italic selection and strip only one star.
    if (wrapped && !(kind === 'italic' && selected.startsWith('**'))) {
      const inner = selected.slice(mark.length, -mark.length);
      return { from, to, insert: inner, anchor: from, head: from + inner.length };
    }
    const before = doc.slice(Math.max(0, from - mark.length), from);
    const after = doc.slice(to, to + mark.length);
    const italicInsideBold = kind === 'italic' && (doc.slice(Math.max(0, from - 2), from) === '**' || doc.slice(to, to + 2) === '**');
    if (before === mark && after === mark && !italicInsideBold) {
      return { from: from - mark.length, to: to + mark.length, insert: selected, anchor: from - mark.length, head: from - mark.length + selected.length };
    }
    const insert = `${mark}${selected}${mark}`;
    return { from, to, insert, anchor: from + mark.length, head: from + mark.length + selected.length };
  }

  if (kind === 'link') {
    // Put the caret inside the empty URL parentheses so the user can type/paste it.
    const insert = `[${selected}]()`;
    const caret = from + selected.length + 3;
    return { from, to, insert, anchor: caret, head: caret };
  }

  const blockFrom = doc.lastIndexOf('\n', from - 1) + 1;
  let blockTo = doc.indexOf('\n', to - 1);
  if (blockTo === -1) blockTo = doc.length;
  const lines = doc.slice(blockFrom, blockTo).split('\n');
  const contentLines = lines.filter((line) => line.trim() !== '');
  if (contentLines.length === 0) return null;

  const allBullets = contentLines.every((line) => BULLET_RE.test(line));
  const allOrdered = contentLines.every((line) => ORDERED_RE.test(line));
  let number = 1;
  const insert = lines.map((line) => {
    if (line.trim() === '') return line;
    const bullet = line.match(BULLET_RE);
    const ordered = line.match(ORDERED_RE);
    if (kind === 'bullet-list') {
      if (allBullets && bullet) return `${bullet[1]}${bullet[2]}`;
      if (bullet) return `${bullet[1]}- ${bullet[2]}`;
      if (ordered) return `${ordered[1]}- ${ordered[2]}`;
      const indent = line.match(/^\s*/)?.[0] ?? '';
      return `${indent}- ${line.slice(indent.length)}`;
    }
    if (allOrdered && ordered) return `${ordered[1]}${ordered[2]}`;
    if (bullet) return `${bullet[1]}${number++}. ${bullet[2]}`;
    if (ordered) return `${ordered[1]}${number++}. ${ordered[2]}`;
    const indent = line.match(/^\s*/)?.[0] ?? '';
    return `${indent}${number++}. ${line.slice(indent.length)}`;
  }).join('\n');
  return { from: blockFrom, to: blockTo, insert, anchor: blockFrom, head: blockFrom + insert.length };
}
