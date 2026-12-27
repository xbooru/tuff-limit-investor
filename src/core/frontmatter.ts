/**
 * Frontmatter (a small, dependency-free YAML subset) reader/writer.
 *
 * open-obsidian deliberately ships its own parser instead of pulling in a full
 * YAML implementation: knowledge-base frontmatter only uses a narrow slice of
 * YAML (scalars, block/flow sequences, one level of nested maps and block
 * scalars), and a hand-written parser keeps the bundle small and lets us
 * report precise, human-readable errors instead of throwing.
 *
 * Supported:
 *   key: value                     scalars, quoted strings, numbers, booleans, null
 *   key: [a, b, c]                 flow sequences
 *   key:                           block sequences
 *     - a
 *     - b
 *   key:                           nested maps
 *     nested: 1
 *   key: |                         literal block scalars
 *     line one
 *   key: >                         folded block scalars
 *     folded text
 *
 * Not supported (parsed leniently as strings / recorded as errors): anchors,
 * aliases, tags, multi-document streams, flow maps with nested collections.
 */

export interface FrontmatterResult {
  /** Parsed properties. Empty object when the note has no frontmatter. */
  data: Record<string, unknown>;
  /** Note content with the frontmatter block removed. */
  body: string;
  /** Raw frontmatter text (without the `---` fences), or null when absent. */
  raw: string | null;
  /** Zero-based index of the first body line in the original source. */
  bodyStartLine: number;
  /** Non-fatal problems found while parsing. Empty when the block is valid. */
  errors: string[];
}

const DELIMITER = /^---+\s*$/;
const CLOSING = /^(?:---|\.\.\.)\s*$/;

/** Split a note into its frontmatter block and body. Never throws. */
export function parseFrontmatter(source: string): FrontmatterResult {
  const errors: string[] = [];
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;

  // Line start offsets let the body be sliced verbatim, so CRLF files keep
  // their original endings instead of being silently rewritten to LF.
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));

  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start += 1;

  if (start >= lines.length || !DELIMITER.test(lines[start])) {
    return { data: {}, body: text, raw: null, bodyStartLine: 0, errors };
  }

  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (DELIMITER.test(lines[i]) || CLOSING.test(lines[i])) {
      end = i;
      break;
    }
  }

  if (end === -1) {
    errors.push('frontmatter opened with `---` but never closed');
    return { data: {}, body: text, raw: null, bodyStartLine: 0, errors };
  }

  const rawLines = lines.slice(start + 1, end);
  const data = parseBlock(toIndented(rawLines), 0, errors);

  const rawBody = text.slice(lineStarts[end + 1] ?? text.length);
  // Drop the single newline that separates the closing fence from the body,
  // and report the first line that actually carries content.
  const skipped = rawBody.startsWith('\n') ? 1 : 0;
  const body = skipped ? rawBody.slice(1) : rawBody;
  const bodyStartLine = end + 1 + skipped;

  return { data, body, raw: rawLines.join('\n'), bodyStartLine, errors };
}

interface IndentedLine {
  indent: number;
  content: string;
  lineNo: number;
}

function toIndented(lines: string[]): IndentedLine[] {
  const out: IndentedLine[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    out.push({ indent: raw.length - raw.trimStart().length, content: trimmed, lineNo: i + 1 });
  }
  return out;
}

/** Parse a run of YAML lines that all belong to the same indentation level. */
function parseBlock(lines: IndentedLine[], start: number, errors: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    const colon = line.content.indexOf(':');
    if (colon <= 0) {
      errors.push(`line ${line.lineNo}: expected \`key: value\`, found \`${line.content}\``);
      i += 1;
      continue;
    }

    const key = unquote(line.content.slice(0, colon).trim());
    const rest = line.content.slice(colon + 1).trim();
    i += 1;

    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
      const { value, next } = readBlockScalar(lines, i, line.indent, rest.startsWith('>'));
      result[key] = value;
      i = next;
      continue;
    }

    if (rest === '') {
      // Either a nested block or an explicit empty value.
      const childStart = i;
      let j = i;
      while (j < lines.length && lines[j].indent > line.indent) j += 1;
      if (j > childStart) {
        const child = lines.slice(childStart, j);
        if (child[0].content.startsWith('- ') || child[0].content === '-') {
          result[key] = readSequence(child, child[0].indent, errors);
        } else {
          result[key] = parseBlock(child, 0, errors);
        }
        i = j;
      } else {
        result[key] = null;
      }
      continue;
    }

    result[key] = parseScalar(rest, errors, line.lineNo);
  }

  return result;
}

function readSequence(lines: IndentedLine[], indent: number, errors: string[]): unknown[] {
  const items: unknown[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;
    if (!line.content.startsWith('- ') && line.content !== '-') break;

    const rest = line.content === '-' ? '' : line.content.slice(2).trim();
    i += 1;

    // Collect any deeper lines belonging to this item.
    const nested: IndentedLine[] = [];
    let j = i;
    while (j < lines.length && lines[j].indent > indent) {
      nested.push(lines[j]);
      j += 1;
    }

    if (rest === '') {
      if (nested.length === 0) {
        items.push(null);
      } else if (nested[0].content.startsWith('- ') || nested[0].content === '-') {
        items.push(readSequence(nested, nested[0].indent, errors));
      } else {
        items.push(parseBlock(nested, 0, errors));
      }
    } else {
      const colon = findMapColon(rest);
      if (colon > 0 && nested.length === 0) {
        // `- key: value` — an inline mapping that may continue on deeper lines.
        const synthetic: IndentedLine[] = [
          { indent: 0, content: rest, lineNo: line.lineNo },
          ...nested,
        ];
        items.push(parseBlock(synthetic, 0, errors));
      } else if (nested.length > 0) {
        const synthetic: IndentedLine[] = [
          { indent: 0, content: rest, lineNo: line.lineNo },
          ...nested.map((n) => ({ ...n, indent: 0 })),
        ];
        items.push(parseBlock(synthetic, 0, errors));
      } else {
        items.push(parseScalar(rest, errors, line.lineNo));
      }
    }
    i = j;
  }

  return items;
}

/** Locate the `key:` separator in a flow-mapping style scalar. */
function findMapColon(text: string): number {
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === ':' && depth === 0 && (i + 1 >= text.length || text[i + 1] === ' ')) return i;
  }
  return -1;
}

function readBlockScalar(
  lines: IndentedLine[],
  start: number,
  parentIndent: number,
  folded: boolean,
): { value: string; next: number } {
  const collected: string[] = [];
  let i = start;
  let blockIndent = -1;

  while (i < lines.length && lines[i].indent > parentIndent) {
    if (blockIndent === -1) blockIndent = lines[i].indent;
    collected.push(' '.repeat(Math.max(0, lines[i].indent - blockIndent)) + lines[i].content);
    i += 1;
  }

  return { value: folded ? collected.join(' ') : collected.join('\n'), next: i };
}

function parseScalar(text: string, errors: string[], lineNo: number): unknown {
  const value = text.trim();
  if (value === '') return null;

  if (value.startsWith('[') && value.endsWith(']')) {
    return splitFlow(value.slice(1, -1)).map((part) => parseScalar(part, errors, lineNo));
  }

  if (value.startsWith('{') && value.endsWith('}')) {
    const map: Record<string, unknown> = {};
    for (const entry of splitFlow(value.slice(1, -1))) {
      const colon = findMapColon(entry);
      if (colon <= 0) continue;
      map[unquote(entry.slice(0, colon).trim())] = parseScalar(entry.slice(colon + 1), errors, lineNo);
    }
    return map;
  }

  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return value
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }

  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }

  const lowered = value.toLowerCase();
  if (lowered === 'true' || lowered === 'yes' || lowered === 'on') return true;
  if (lowered === 'false' || lowered === 'no' || lowered === 'off') return false;
  if (lowered === 'null' || lowered === '~') return null;

  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value)) {
    const num = Number(value);
    if (!Number.isNaN(num)) return num;
  }

  if (/^&|^!|^\*/.test(value)) {
    errors.push(`line ${lineNo}: unsupported YAML feature \`${value.slice(0, 12)}\``);
  }

  return value;
}

/** Split on commas that are not inside quotes or nested collections. */
function splitFlow(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      current += ch;
      if (ch === quote && input[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    if (ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      if (current.trim() !== '') parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

function unquote(text: string): string {
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1);
  }
  return text;
}

/** Serialise a properties object back into a frontmatter block. */
export function stringifyFrontmatter(data: Record<string, unknown>): string {
  const lines: string[] = [];
  emitEntries(data, 0, lines);
  return ['---', ...lines, '---', ''].join('\n');
}

function emitEntries(data: Record<string, unknown>, depth: number, lines: string[]): void {
  const pad = '  '.repeat(depth);

  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;

    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${pad}${key}: []`);
        continue;
      }
      lines.push(`${pad}${key}:`);
      for (const item of value) {
        lines.push(`${pad}  - ${formatScalar(item)}`);
      }
      continue;
    }

    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, v]) => v !== undefined);
      if (entries.length === 0) {
        lines.push(`${pad}${key}: {}`);
        continue;
      }
      lines.push(`${pad}${key}:`);
      emitEntries(value as Record<string, unknown>, depth + 1, lines);
      continue;
    }

    lines.push(`${pad}${key}: ${formatScalar(value)}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return `[${value.map(formatScalar).join(', ')}]`;
  if (isPlainObject(value)) return `{ ${Object.entries(value).map(([k, v]) => `${k}: ${formatScalar(v)}`).join(', ')} }`;

  const text = String(value);
  // Quote anything that YAML would otherwise reinterpret.
  const needsQuotes =
    text === '' ||
    /^[\s]|[\s]$/.test(text) ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(text) ||
    /:\s/.test(text) ||
    /^(true|false|null|yes|no|on|off)$/i.test(text) ||
    /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text);
  return needsQuotes ? JSON.stringify(text) : text;
}

/**
 * Turn a raw properties value into something safe to render.
 * Arrays are flattened to a list, objects are exposed key by key.
 */
export function normalizePropertyValue(value: unknown): { kind: 'list' | 'scalar'; items: string[] } {
  if (Array.isArray(value)) {
    return { kind: 'list', items: value.map((v) => stringifyScalar(v)).filter((v) => v !== '') };
  }
  if (isPlainObject(value)) {
    return {
      kind: 'list',
      items: Object.entries(value).map(([k, v]) => `${k}: ${stringifyScalar(v)}`),
    };
  }
  const text = stringifyScalar(value);
  return { kind: 'scalar', items: text === '' ? [] : [text] };
}

function stringifyScalar(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}