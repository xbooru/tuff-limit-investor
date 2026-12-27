# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [0.1.0] — 2026-10-14

First public release. Everything listed here is implemented and covered by the
test suite; nothing in this release is a stub.

### Added

**Vault**
- Open a local folder as a vault through the File System Access API, with a
  recursive walk that skips `.git`, `node_modules`, `.obsidian` and `.trash`.
- In-memory vault used for the built-in demo and as the fallback when the File
  System Access API is unavailable (Firefox, Safari).
- Read-only mode when the browser denies write permission.
- Create, rename and delete notes.

**Markdown**
- Split source/preview editor with a switchable split axis and preview toggle.
- Hand-written Markdown renderer with no third-party dependency: ATX headings
  with slug ids, paragraphs, nested lists, task lists, fenced code with language
  labels, inline code, blockquotes, tables with column alignment, horizontal
  rules, emphasis, strikethrough, highlight, links, images, wikilinks, embeds.
- Clickable task-list checkboxes in the preview that write back to the source.
- HTML escaping before markup insertion and a URL scheme allow-list.

**Links**
- `[[wikilink]]` autocomplete triggered by `[[`, with prefix ranking.
- Aliases, heading fragments, block references and embeds.
- Resolution by exact path, then unique basename, then unique substring, with
  ambiguity reporting.
- Live backlinks panel and outgoing-links panel.
- Unresolved links rendered distinctly rather than dropped.

**Tags and properties**
- Inline `#tag` extraction with nested tags, excluding headings, `C#`, and tags
  in code.
- Hand-written YAML-subset frontmatter parser: scalars, flow and block
  sequences, nested maps, literal and folded block scalars, comments.
- CRLF and BOM handling; the body is preserved verbatim by character offset.
- Properties panel rendering lists and nested values.
- Tag index grouped by root tag with usage counts and per-tag note lists.

**Search**
- Incremental inverted index with BM25 ranking (`k1 = 1.2`, `b = 0.75`).
- CJK-aware tokenizer emitting characters and bigrams.
- Query language: terms (ANDed), `"phrases"`, `tag:`, `path:`, `-exclusions`.
- Snippets with highlight ranges, and result limits.

**Graph**
- Force-directed canvas graph with repulsion, springs, central pull and damping.
- 260 warm-up iterations so the layout is readable on first paint.
- Pan, cursor-anchored zoom, node dragging, hover highlighting, double-click to
  open.
- Dashed ghost nodes for unresolved links; optional tag-based edges.
- Live statistics overlay.

**Plugins**
- Discovery of `<vault>/.open-obsidian/plugins/<id>/`.
- Manifest validation that reports human-readable errors and never throws.
- Capability-restricted execution with `window`, `document`, `fetch`,
  `localStorage`, `Function` and 20 other globals shadowed.
- `onload()` guarded by a 5-second timeout.
- API surface: `app.vault`, `app.metadataCache` (with `changed`, `deleted` and
  `renamed` events), `app.workspace` (`addCommand`, `registerView`,
  `getActiveFile`, `openLinkText`, `onLayoutReady`), and `addCommand`.
- Plugin panel with enable/disable, rescan, registered commands and live sidebar
  views.
- Graceful degradation: a failing plugin shows its error and does not affect the
  app.

**Portability**
- Zip export of the whole vault including plugin directories.
- Zip import with common-root stripping, checksum verification, and rejection of
  absolute paths and `..` traversal.
- Hand-written ZIP reader/writer using the native `CompressionStream`, with a
  stored fallback and no third-party dependency.

**Storage**
- Thin IndexedDB wrapper for preferences that degrades to an in-memory map when
  the database is unavailable, blocked, or slow to open.

**Interface**
- Light and dark themes.
- Status bar with note count, tag count, backlink count and loaded plugin count.
- Debounced autosave with a flush on tab hide and unload.

### Documentation
- README with SEO/GEO structure, feature comparison, roadmap and 12 FAQ entries.
- Chinese README mirror.
- Architecture, comparison, FAQ and reverse-engineering documents.
- `llms.txt` and `llms-full.md` for machine readers.
- Screenshot tooling that drives headless Chrome over the DevTools Protocol.

### Known limitations
Documented rather than hidden: no mobile app, no sync, no canvas, no bases, no
unlinked mentions, no regex or fuzzy search, no read-only property editor, and a
Markdown renderer that is a deliberate subset rather than CommonMark-complete.
The plugin sandbox is a capability restriction, not a security boundary.

[Unreleased]: https://github.com/your-org/open-obsidian/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/your-org/open-obsidian/releases/tag/v0.1.0