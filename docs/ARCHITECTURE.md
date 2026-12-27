# Architecture

open-obsidian is a single-page React application with **no backend, no server,
and no native shell**. It runs in a browser tab, talks to the File System
Access API, and keeps everything else in memory or IndexedDB.

## Layer map

```
┌───────────────────────────────────────────────────────────────────┐
│  src/components/            React views                           │
│  Editor · Preview · FileTree · SearchPanel · TagPanel             │
│  GraphView · PluginPanel · NoteDetails · Welcome                  │
│  ── UI only; no parsing, no indexing, no storage logic            │
└───────────────────────────────┬───────────────────────────────────┘
                                │ useSyncExternalStore
┌───────────────────────────────▼───────────────────────────────────┐
│  src/services/              state + storage boundary             │
│  NoteStore        single source of truth, owns all indexes        │
│  PluginManager    plugin discovery, lifecycle, command registry   │
│  vaultAdapter     VaultAdapter ← FileSystemVault | MemoryVault    │
└───────────────────────────────┬───────────────────────────────────┘
                                │ pure calls
┌───────────────────────────────▼───────────────────────────────────┐
│  src/core/                  pure logic, zero DOM dependencies     │
│                                                                   │
│  markdown.ts   → HTML          wikilinks.ts → links/tags/backlinks│
│  frontmatter.ts→ properties    searchIndex.ts→ BM25 index          │
│  graph.ts      → graph model   pluginHost.ts  → plugin sandbox     │
│  pluginManifest.ts → validation  zip.ts   → archive I/O           │
│  idb.ts        → IndexedDB     sampleVault.ts → demo content       │
└───────────────────────────────────────────────────────────────────┘
```

The rule that shapes everything: **`core/` has no DOM dependency**. That is why
it is 100% of what the test suite covers, and why the whole of the parsing,
indexing and plugin logic is testable in plain Node.

## Source layout

| Path | Lines (excl. tests) | Responsibility |
| --- | --- | --- |
| `src/core/` | ~3,100 | Pure logic: parsing, indexing, graph model, plugin sandbox, ZIP |
| `src/services/` | ~1,130 | `NoteStore`, `PluginManager`, vault adapters |
| `src/components/` | ~1,370 | React views |
| `src/**/*.test.ts` | ~940 | 116 Vitest assertions |

Runtime dependencies: **two** — `react` and `react-dom`.

## The NoteStore

`NoteStore` is the only mutable state in the app. It owns:

- a `Map<path, NoteRecord>` of parsed notes,
- a `SearchIndex` (inverted, incremental),
- a backlink index (`Map<target, Set<source>>`),
- the active note.

React subscribes with `useSyncExternalStore`, so any mutation re-renders exactly
the components that read the changed slice. There is no global store library
and no prop-drilling context tree.

### Data flow on an edit

```
keystroke
   │
   ├─ Editor keeps a local draft and debounces 400 ms
   │
   ▼
NoteStore.saveNote(path, content)
   │
   ├─ adapter.write(path, content)          ← File System Access API
   ├─ buildRecord()                          ← frontmatter + links + tags + headings
   ├─ searchIndex.add(record)                ← incremental, removes old postings first
   ├─ buildBacklinkIndex(all records)        ← O(n) rebuild
   ├─ commit()                               ← new state object, notify subscribers
   │
   ▼
React re-renders preview, backlinks panel, properties, graph, search
   │
   └─ pluginManager → metadataBus.emit('changed', path)
```

Rebuilding backlinks is O(n) on every keystroke, which is fine for the vault
sizes this targets (hundreds to low thousands of notes) and keeps the
implementation honest — there is no incremental backlink graph to keep coherent.
The *search* index, which is the expensive one, is genuinely incremental.

## Why no Electron

The reverse-engineering work established that the reference application's
shipped artifact is a ~13 KB native shell whose only unique capabilities are two
native modules — a date/time helper and a font enumerator — plus auto-update
machinery. A browser already provides the first two, and open-obsidian declines
the third.

| Capability | Electron shell | open-obsidian |
| --- | --- | --- |
| Local files | native `fs` | File System Access API |
| Date/time | native module | `Date` / `Intl` |
| Fonts | native module | CSS font stack |
| Install | ~90 MB download | a URL |
| Update | background downloader | none — the app is static |

The trade-off is explicit and visible in [`../docs/COMPARISON.md`](../docs/COMPARISON.md):
without a native shell there is no OS-level filesystem access in browsers that
lack the File System Access API, so open-obsidian ships an in-memory vault plus
zip import/export as the fallback.

## Vault adapters

`VaultAdapter` is a six-method interface (`list`, `read`, `write`, `create`,
`remove`, `exists`). Two implementations:

- **`FileSystemVault`** — recursive walk of a `FileSystemDirectoryHandle`.
  Skips `.git`, `node_modules`, `.obsidian`, `.trash`. Falls back to read-only
  when `queryPermission` denies write.
- **`MemoryVault`** — a `Map<string, string>`. Backs the demo vault and every
  browser without the File System Access API.

The rest of the app cannot tell which one it is talking to.

## Plugin architecture

```
<vault>/.open-obsidian/plugins/<id>/manifest.json   ← validated before load
<vault>/.open-obsidian/plugins/<id>/main.js         ← executed in a restricted scope
```

Loading is a four-stage pipeline, and **every stage can fail without taking the
app down**:

1. **Discovery** — `NoteStore.listPlugins()` enumerates directories.
2. **Validation** — `parsePluginManifest()` returns a manifest or a list of
   human-readable errors. It never throws.
3. **Activation** — `activatePlugin()` compiles `main.js` with
   `new Function('module','exports','require','app','addCommand','console', …shadowed globals…)`,
   then calls `onload()` under a 5 s timeout.
4. **Registration** — commands and sidebar views are recorded; vault changes are
   fanned out to subscribers on a shared `MetadataBus`.

A plugin that throws is shown as a red card with its error message in the
plugin panel. Its status is `error`, not `loaded`.

### The API surface

```js
app.vault          read / write / list / exists / create / open
app.metadataCache  getFileCache(path), getFirstLinkpathDest(target), on/off(event)
app.workspace      addCommand, registerView, getActiveFile, openLinkText, onLayoutReady
addCommand(cmd)    shorthand for app.workspace.addCommand
```

Metadata events are real: `changed`, `deleted` and `renamed` are emitted by the
store and delivered to every subscribed plugin.

**The sandbox is a capability restriction, not a security boundary.** See
[`../SECURITY.md`](../SECURITY.md).

## Rendering the preview

The Markdown renderer in `src/core/markdown.ts` produces an HTML string that is
inserted with `dangerouslySetInnerHTML`. This is safe because:

1. all note text is HTML-escaped **before** any markup is inserted,
2. inline code is lifted into placeholders before escaping, so code content can
   never be interpreted as markup,
3. `javascript:` and other unsafe URL schemes are stripped from `href`/`src`,
4. only an allow-list of schemes is permitted.

Wikilinks, task checkboxes and internal anchors are handled by delegated click
handlers on the preview container rather than by inline scripts.

## The graph

`graph.ts` builds the *model* (nodes, edges, degrees, ghosts, statistics) and
`GraphView.tsx` renders it. The layout is a force-directed simulation written
in `simulate()`:

- pairwise repulsion `REPULSION / d²`,
- spring force along each edge toward `SPRING_LENGTH`,
- a weak central pull `CENTER_PULL · d`,
- velocity damping and a speed clamp,
- 260 warm-up iterations on load so the graph is readable on the first frame.

The two force constants are coupled: the resting distance between unconnected
nodes settles near `∛(REPULSION / CENTER_PULL)`, ≈100 px with the shipped
values. Getting that ratio wrong makes the layout explode off-screen, which is
why the relationship is documented at the definition site.

Link targets are resolved exactly as the rest of the app resolves them — exact
path first, then a unique basename — so `[[Search]]` correctly links to
`guides/Search.md`.

## Persistence

| Data | Where | Fallback |
| --- | --- | --- |
| Notes | `.md` files in the vault folder | in-memory vault |
| Preferences (theme, split, preview) | IndexedDB `open-obsidian/prefs` | in-memory map |
| Nothing else | — | — |

`IdbStore` wraps IndexedDB in about 150 lines and degrades to a `Map` whenever
the database is unavailable, blocked, or fails to open within 2 seconds — a real
scenario in private-browsing modes. Preferences are therefore always
best-effort and never block startup; the vault loads first and preferences are
applied when they arrive.

## Verification

```bash
npm install
npm run build   # tsc --noEmit && vite build
npm test        # 116 tests across 7 files
```

`npm run screenshots` additionally drives headless Chrome over the DevTools
Protocol to regenerate the images in `docs/images/`.