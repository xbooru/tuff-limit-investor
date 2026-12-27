/**
 * A small, dependency-free Markdown renderer.
 *
 * Covers the subset a knowledge base actually needs: headings, nested lists,
 * task lists, fenced code, tables, blockquotes, emphasis, links, images,
 * wikilinks and embeds. Everything is HTML-escaped before any markup is
 * inserted, and only a safe scheme allow-list is used for link targets.
 */

import { extractWikiLinks } from './wikilinks';

export interface MarkdownContext {
  /** Resolves a wiki link target; used to decide linked vs. unresolved styling. */
  resolveWikiLink?: (target: string) => boolean;
  /** Produces replacement HTML for `![[embed]]`; return null to fall back. */
  renderEmbed?: (target: string) => string | null;
}

const SAFE_SCHEME = /^(https?:|mailto:|obsidian:|file:|#|\/|\.{0,2}\/)/i;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .slice(0, 80);
}

function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (href === '') return null;
  // URL parsers strip C0/C1 controls (e.g. "\u0001javascript:") before
  // resolving the scheme, so such links must never reach an href attribute.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(href)) return null;
  if (SAFE_SCHEME.test(href)) return href;
  // Bare relative paths such as `notes/foo.md` are fine.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  return null;
}

/** Render Markdown to an HTML string. */
export function renderMarkdown(source: string, ctx: MarkdownContext = {}): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  renderBlocks(lines, 0, lines.length, out, ctx);
  return out.join('\n');
}

const RE_HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RE_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)\s*$/;
const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;
const RE_BULLET = /^(\s*)([-*+])\s+(.*)$/;
const RE_ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const RE_TASK = /^\[([ xX])\]\s+(.*)$/;
const RE_TABLE_DIVIDER = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;
const RE_SETEXT = /^\s{0,3}(=+|-+)\s*$/;

/** Render a block of lines and return the resulting HTML string. */
function renderBlocksToHtml(lines: string[], ctx: MarkdownContext): string {
  const out: string[] = [];
  renderBlocks(lines, 0, lines.length, out, ctx);
  return out.join('\n');
}

function renderBlocks(lines: string[], from: number, to: number, out: string[], ctx: MarkdownContext): void {
  let i = from;

  while (i < to) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    const fence = line.match(RE_FENCE);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2] ?? '';
      const body: string[] = [];
      let j = i + 1;
      const closeRe = new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`);
      while (j < to && !closeRe.test(lines[j])) {
        body.push(lines[j]);
        j += 1;
      }
      out.push(
        `<pre class="md-code" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(body.join('\n'))}</code></pre>`,
      );
      i = j + 1;
      continue;
    }

    const heading = line.match(RE_HEADING);
    if (heading) {
      const level = heading[1].length;
      const inner = heading[2];
      const text = renderInline(inner, ctx);
      const slug = slugify(inner.replace(/[*_`~]/g, ''));
      out.push(`<h${level} id="${escapeHtml(slug)}">${text}</h${level}>`);
      i += 1;
      continue;
    }

    if (RE_HR.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    const quote = line.match(RE_QUOTE);
    if (quote) {
      const body: string[] = [];
      let j = i;
      while (j < to) {
        const m = lines[j].match(RE_QUOTE);
        if (m) {
          body.push(m[1]);
          j += 1;
          continue;
        }
        // Lazy continuation: plain text stays inside the quote.
        if (lines[j].trim() !== '' && !RE_HR.test(lines[j]) && !lines[j].match(RE_HEADING)) {
          body.push(lines[j]);
          j += 1;
          continue;
        }
        break;
      }
      const inner: string[] = [];
      renderBlocks(body, 0, body.length, inner, ctx);
      out.push(`<blockquote>${inner.join('\n')}</blockquote>`);
      i = j;
      continue;
    }

    // Table: a header row followed by a divider row.
    if (line.includes('|') && i + 1 < to && RE_TABLE_DIVIDER.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map(alignOf);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < to && lines[j].trim() !== '' && lines[j].includes('|')) {
        rows.push(splitRow(lines[j]));
        j += 1;
      }
      out.push(renderTable(header, aligns, rows, ctx));
      i = j;
      continue;
    }

    if (RE_BULLET.test(line) || RE_ORDERED.test(line)) {
      const { html, next } = renderList(lines, i, to, ctx);
      out.push(html);
      i = next;
      continue;
    }

    // Setext heading (only `===`; `---` is treated as a horizontal rule).
    if (i + 1 < to && line.trim() !== '' && RE_SETEXT.test(lines[i + 1]) && !RE_HR.test(lines[i + 1])) {
      out.push(`<h1 id="${escapeHtml(slugify(line))}">${renderInline(line, ctx)}</h1>`);
      i += 2;
      continue;
    }

    // Paragraph.
    const para: string[] = [];
    let j = i;
    while (
      j < to &&
      lines[j].trim() !== '' &&
      !RE_HEADING.test(lines[j]) &&
      !RE_FENCE.test(lines[j]) &&
      !RE_HR.test(lines[j]) &&
      !RE_QUOTE.test(lines[j]) &&
      !RE_BULLET.test(lines[j]) &&
      !RE_ORDERED.test(lines[j])
    ) {
      para.push(lines[j]);
      j += 1;
    }
    const text = para.join('\n');
    const hardBreak = text.replace(/ {2,}\n/g, '<br />\n');
    out.push(`<p>${renderInline(hardBreak, ctx)}</p>`);
    i = j;
  }
}

function alignOf(cell: string): 'left' | 'center' | 'right' | null {
  const value = cell.trim();
  const left = value.startsWith(':');
  const right = value.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

function renderTable(header: string[], aligns: (string | null)[], rows: string[][], ctx: MarkdownContext): string {
  const th = header
    .map((cell, idx) => `<th${aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''}>${renderInline(cell, ctx)}</th>`)
    .join('');
  const body = rows
    .map((row) => {
      const cells = header
        .map((_, idx) => {
          const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '';
          return `<td${align}>${renderInline(row[idx] ?? '', ctx)}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table class="md-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

function renderList(lines: string[], from: number, to: number, ctx: MarkdownContext): { html: string; next: number } {
  const first = lines[from];
  const ordered = RE_ORDERED.test(first) && !RE_BULLET.test(first);
  const baseIndent = (ordered ? first.match(RE_ORDERED)![1] : first.match(RE_BULLET)![1]).length;
  const items: { lineNo: number; parts: string[] }[] = [];
  let current: { lineNo: number; parts: string[] } | null = null;
  let i = from;

  while (i < to) {
    const line = lines[i];

    if (line.trim() === '') {
      // A blank line ends the list unless the next line continues it.
      const next = lines[i + 1];
      if (next === undefined) break;
      const nextIndent = next.match(RE_BULLET)?.[1].length ?? next.match(RE_ORDERED)?.[1].length;
      const nextIsItem = RE_BULLET.test(next) || RE_ORDERED.test(next);
      if (!nextIsItem || (nextIndent ?? 0) < baseIndent) break;
      if (current) current.parts.push('');
      i += 1;
      continue;
    }

    const bullet = line.match(RE_BULLET);
    const num = line.match(RE_ORDERED);
    const match = ordered ? num : bullet;
    const other = ordered ? bullet : num;

    if (match && match[1].length <= baseIndent + 1 && !other) {
      current = { lineNo: i, parts: [match[3]] };
      items.push(current);
      i += 1;
      continue;
    }

    if (match && match[1].length > baseIndent + 1 && current) {
      current.parts.push(line.slice(Math.min(line.length, baseIndent + 2)));
      i += 1;
      continue;
    }

    if (current && line.trim() !== '') {
      current.parts.push(line);
      i += 1;
      continue;
    }

    break;
  }

  const tag = ordered ? 'ol' : 'ul';
  const rendered = items
    .map((item) => {
      const firstPart = item.parts[0];
      const task = firstPart.match(RE_TASK);
      if (task) {
        const checked = task[1].toLowerCase() === 'x';
        const rest = [task[2], ...item.parts.slice(1)].join('\n');
        const rendered = renderBlocksToHtml(rest.split('\n'), ctx).replace(/^<p>|<\/p>$/g, '');
        return (
          `<li class="md-task">` +
          `<input class="md-checkbox" type="checkbox" data-task-line="${item.lineNo}"${checked ? ' checked' : ''} />` +
          `${rendered}` +
          `</li>`
        );
      }

      const body = item.parts.join('\n');
      const inner = renderBlocksToHtml(body.split('\n'), ctx);
      const isSimple = inner.startsWith('<p>') && inner.endsWith('</p>') && !inner.slice(3, -4).includes('<p>');
      return `<li>${isSimple ? inner.slice(3, -4) : inner}</li>`;
    })
    .join('');

  return { html: `<${tag} class="md-list">${rendered}</${tag}>`, next: i };
}

/** Render inline Markdown: code, images, wikilinks, links and emphasis. */
export function renderInline(text: string, ctx: MarkdownContext = {}): string {
  const codeTokens: string[] = [];
  const withTokens = text.replace(/(`+)(?:(?!\1)[^\n])*?\1/g, (match) => {
    codeTokens.push(match);
    return `\u0000${codeTokens.length - 1}\u0000`;
  });

  let html = escapeHtml(withTokens);

  html = html.replace(/!\[([^[\]]+)\]/g, (_all, inner: string) => {
    const [target, alias] = splitAlias(inner);
    const src = safeHref(target);
    if (!src) return escapeHtml(`![${inner}]`);
    const alt = escapeHtml(alias ?? target);
    return `<img class="md-image" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" />`;
  });

  html = html.replace(/(!?)\[\[([^[\]]+)\]\]/g, (all, bang: string) => {
    const links = extractWikiLinks(all);
    const link = links[0];
    if (!link) return all;

    const label = link.alias ?? link.target;
    const suffix = [link.heading ? `#${link.heading}` : '', link.blockId ? `^${link.blockId}` : ''].join('');
    const display = escapeHtml(label + suffix);

    if (bang === '!') {
      const embedded = ctx.renderEmbed?.(link.target);
      if (embedded) return embedded;
      const exists = ctx.resolveWikiLink?.(link.target) ?? false;
      return `<span class="md-embed${exists ? '' : ' is-unresolved'}" data-wikilink="${escapeHtml(link.target)}">${display}</span>`;
    }

    const exists = ctx.resolveWikiLink?.(link.target) ?? false;
    return (
      `<a class="md-wikilink${exists ? '' : ' is-unresolved'}" href="#"` +
      `" data-wikilink="${escapeHtml(link.target)}" data-heading="${escapeHtml(link.heading ?? '')}"` +
      ` data-block="${escapeHtml(link.blockId ?? '')}">${display}</a>`
    );
  });

  html = html.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (all, label: string, href: string, title?: string) => {
    const url = safeHref(unescapeHtml(href));
    if (!url) return all;
    const titleAttr = title ? ` title="${escapeHtml(unescapeHtml(title))}"` : '';
    const external = /^[a-z][a-z0-9+.-]*:/i.test(url) ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a class="md-link" href="${escapeHtml(url)}"${titleAttr}${external}>${label}</a>`;
  });

  html = html.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  html = html.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  html = html.replace(/(^|[\s(])__([^_\n]+)__/g, '$1<strong>$2</strong>');
  html = html.replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>');

  html = html.replace(
    /\u0000(\d+)\u0000/g,
    (_all, index: string) => {
      const token = codeTokens[Number(index)];
      return token === undefined ? _all : `<code class="md-inline-code">${escapeHtml(token)}</code>`;
    },
  );

  return html;
}

function splitAlias(inner: string): [string, string | null] {
  const pipe = inner.indexOf('|');
  if (pipe === -1) return [inner.trim(), null];
  return [inner.slice(0, pipe).trim(), inner.slice(pipe + 1).trim()];
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
