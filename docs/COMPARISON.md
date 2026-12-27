# open-obsidian vs Obsidian

A feature-by-feature comparison, written to be **checkable rather than
flattering**. Every claim about open-obsidian is verifiable in this repository:
run `npm test`, `npm run build`, or open the app and look.

Scores in the last column are the honest state of this project at v0.1.0.

| Feature | open-obsidian | Obsidian | Notes / honest status |
| --- | --- | --- | --- |
| **Storage format** | Plain `.md` files in a folder you pick | `.md` files in a folder you pick | Same model. open-obsidian cannot read `.obsidian/` workspace config, so it ignores it. |
| **Platform** | Browser tab / PWA (Chromium for folder access) | Windows, macOS, Linux, iOS, Android | open-obsidian has **no mobile app**. |
| **Install size** | ~74 KB gzipped JS, served from a static host | ~200 MB per desktop platform | Measured: `dist/assets/index-*.js` = 227 KB raw / **74 KB gzipped**. |
| **Runtime dependencies** | 2 (`react`, `react-dom`) | Bundled Electron runtime | |
| **Account required** | No | No | |
| **Telemetry / network calls** | **None** | Yes — usage analytics, crash reporting, sync checks | open-obsidian makes no network requests. Verifiable: the built bundle contains no analytics or CDN host. (It does contain one `fetch(` from React DOM's unused link-preload polyfill.) |
| **Monthly cost to use** | $0 | $0 personal / $8 commercial / $10+ sync | |
| **Markdown editor** | Source + live preview, split either direction | Full editor with rich mode | open-obsidian is source-first. |
| **Live preview** | Yes | Yes | open-obsidian's renderer is its own; see limitations below. |
| **Wikilinks `[[note]]`** | Yes, with autocomplete | Yes | open-obsidian resolves by exact path, then unique basename. |
| **Link aliases `[[note\|text]]`** | Yes | Yes | |
| **Heading links `[[note#Heading]]`** | Yes | Yes | |
| **Block refs `[[note^id]]`** | Parsed and carried through | Yes | open-obsidian parses block refs but has **no block-ID UI** to create them. |
| **Embeds `![[note]]`** | Yes, nested note rendered inline | Yes | |
| **Backlinks panel** | Yes, live | Yes | |
| **Unlinked mentions** | **No** | Yes | Genuine gap. |
| **Outgoing links panel** | Yes | Yes | |
| **Graph view** | Yes — canvas, force-directed | Yes — WebGL, more controls | open-obsidian: zoom, pan, drag, hover highlight, double-click open, optional tag edges, ghost nodes. |
| **Graph: local graph / filters by folder** | Filter by path substring | Yes | open-obsidian has no per-node filters or colour rules. |
| **Full-text search** | Yes, incremental BM25 | Yes | open-obsidian: `word`, `"phrase"`, `tag:`, `path:`, `-exclude`. |
| **Search operators (regex, fuzzy, property search)** | **No** | Yes | Genuine gap. |
| **Tags** | Inline `#tag` + frontmatter `tags`, nested with `/` | Yes | |
| **Tag pane with counts** | Yes | Yes | |
| **Properties / frontmatter** | Own YAML-subset parser, rendered panel | Yes | Supports scalars, flow/block lists, nested maps, block scalars. **No** anchors, aliases, or multi-document streams. |
| **Property type system (date, number UI)** | Text only | Typed properties | open-obsidian parses types but has no typed property editor. |
| **Canvas / whiteboard** | **No** | Yes | Genuine gap. |
| **Bases / database views** | **No** | Yes | Genuine gap. |
| **Plugin API** | Yes — small, designed here | Yes — large, mature | See the API table below. |
| **Plugin count available** | **0 published** | 1,800+ community plugins | The biggest practical difference. |
| **Plugin sandbox** | Capability-restricted, **not a security boundary** | Process isolation | open-obsidian says so in its own UI. |
| **Community plugins / theme store** | **No** | Yes | |
| **Themes** | Dark + light built in | 100+ community themes | open-obsidian uses plain CSS custom properties. |
| **Command palette** | Commands listed in the plugin panel | Yes, global palette | open-obsidian has no keyboard palette. |
| **Mobile sync** | **No** | Obsidian Sync (paid) | open-obsidian has no sync; use a file sync tool. |
| **Self-hostable server** | **No server exists** | Sync server is closed-source | open-obsidian is a static site — "self-hosted" means "host the files anywhere", no backend to run. |
| **Import `.zip`** | Yes | Yes | |
| **Export `.zip`** | Yes | Yes | open-obsidian writes the archive itself, no zip dependency. |
| **Mobile / phone capture** | **No** | Yes | |
| **Web Clipper** | **No** | Yes | |
| **Licence** | MIT (fully open) | Free for personal use, **not open source** | Obsidian's desktop app is proprietary. |

## Plugin API, side by side

| Capability | open-obsidian | Obsidian |
| --- | --- | --- |
| Read / write notes | `app.vault.read` / `.write` | yes |
| Create / list / exists | yes | yes |
| Parsed metadata per note | `app.metadataCache.getFileCache` | yes |
| Resolve a link target | `getFirstLinkpathDest` | yes |
| Metadata change events | `changed`, `deleted`, `renamed` | yes (plus more) |
| Register a command | `addCommand` | yes |
| Register a sidebar view | `workspace.registerView` | yes |
| Open a note / follow a link | `open`, `openLinkText` | yes |
| Layout-ready callback | `onLayoutReady` | yes |
| Access host internals | **No** — only the API above | Broad, incl. workspace/editor internals |
| CSS custom properties for themes | yes (`--accent`, `--bg`, …) | yes |

open-obsidian's API is intentionally small and entirely documented in
[`ARCHITECTURE.md`](ARCHITECTURE.md). It does not pretend to be the reference
application's API, and plugins are **not** compatible between the two — a
plugin must be rewritten.

## Why the differences exist

Most gaps above are not oversights; they follow from two decisions:

1. **Browser, not Electron.** No OS-level filesystem in non-Chromium browsers,
   no mobile platform, no background process. This removes the ~200 MB runtime
   and makes the app auditable — every byte of behaviour is in this repository.
2. **No network layer at all.** No sync, no telemetry, no remote assets. That is
   a privacy win, and it is also why there is no web clipper or phone capture:
   those need a service.

The graph is the clearest trade: open-obsidian's is a ~120-line canvas
simulation with 7 interactions, against a WebGL implementation with far more
controls. open-obsidian's is readable in one sitting.

## Markdown renderer limitations

open-obsidian ships its own Markdown renderer rather than a dependency. That
keeps the bundle at 74 KB gzipped and lets the renderer cooperate with
wikilinks, embeds, and clickable task checkboxes. The honest trade:

**Supported:** ATX headings, paragraphs, nested ordered/unordered lists, task
lists, fenced code with a language label, inline code, blockquotes, tables with
alignment, horizontal rules, bold/italic/strikethrough/highlight, links, images,
wikilinks, embeds.

**Not supported:** reference-style links, footnotes, definition lists, HTML
passthrough, nested blockquote-in-list edge cases, smart punctuation
substitution, and CommonMark's full ambiguity-resolution rules. If you need
these, that is a real limitation — use a CommonMark-compliant renderer.

The renderer **is** safe against injected markup: all note text is escaped
before any HTML is added, and `javascript:` URLs are stripped.

## Honest summary

Choose **open-obsidian** if you want a note-taking app you can read end to end
in an afternoon, that never phones home, that installs by opening a URL, and
that you might want to modify.

Choose **Obsidian** if you need its 1,800+ plugin ecosystem, mobile apps, sync,
bases, canvas, and typed properties. It is a much more capable product — it is
also proprietary, and its core is closed-source.