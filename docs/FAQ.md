# Frequently asked questions

Answers to the questions people actually ask about this project. The same
answers appear in [`../README.md`](../README.md).

---

### Is open-obsidian an open source Obsidian alternative?

Yes, in the sense that matters most: it is free software under the MIT licence,
built to do the same job — a local-first Markdown knowledge base with
wikilinks, backlinks, a link graph, tags, properties and a plugin API. It is
not a drop-in replacement. It has no mobile app, no sync, no canvas, and its
plugin ecosystem is empty. See
[`COMPARISON.md`](COMPARISON.md) for a feature-by-feature breakdown with the
gaps listed honestly.

### Is this affiliated with Obsidian or Obsidian.md Inc.?

No. "Obsidian" is a trademark of Obsidian.md Inc. open-obsidian is an
independent clean-room reimplementation, is not endorsed by or connected to
Obsidian.md Inc., and contains no code, assets, or resources from Obsidian. The
name is used only to make the comparison searchable. Full statement in
[`../NOTICE.md`](../NOTICE.md).

### Does open-obsidian send my notes anywhere?

No. open-obsidian makes **zero network requests**. There is no telemetry, no
crash reporting, no update checker, no account system, and no remote font or
asset fetch. Your notes stay as `.md` files in a folder you choose, and the only
storage open-obsidian adds is your UI preferences in IndexedDB.

How to verify it yourself, rather than take my word: after `npm run build`,
open `dist/assets/*.js` and search for outbound URLs. You will find only XML
namespace constants (`http://www.w3.org/...`, used by React to build elements),
React's own error-doc link, and `https://example.org` — which is literal demo
text from the sample vault, not a request. There is no analytics host, no CDN,
and no update endpoint.

For full honesty: the bundle *does* contain one `fetch(` call, inside React
DOM's `<link rel="preload">` polyfill. open-obsidian never renders a preload
link, so it never runs. The strings `XMLHttpRequest` and `WebSocket` appear
because they are on the list of globals the plugin sandbox shadows.

### What exactly is a "vault"?

A vault is simply **a folder of Markdown files**. There is no database, no
proprietary container, and no import step. Point open-obsidian at any directory
and it indexes the `.md` files it finds, following subfolders. If you stop
using open-obsidian, the folder is still a folder of ordinary Markdown files
readable by any other tool.

### Which browsers can open a real folder?

**Chrome, Edge and Opera** implement the File System Access API that
open-obsidian uses to read and write a folder directly. Firefox and Safari do
not implement it yet, so there the app runs an **in-memory vault** instead: every
feature still works, but you export a `.zip` to get files back to disk.

The demo vault works identically everywhere — use it to try the app without
committing to anything.

### Will my existing Obsidian vault work?

Mostly. Your `.md` files open as-is, and wikilinks, tags, YAML frontmatter and
links are all read. Two caveats:

- Links written as `[text](Note.md)` are ordinary Markdown links; they render as
  links but do **not** populate the backlinks panel. Backlinks come from
  `[[wikilinks]]`.
- open-obsidian ignores the `.obsidian/` workspace directory, so layout,
  appearance and hotkeys set in Obsidian do not carry over.

You can convert internal links to wikilinks by editing them, or by exporting
your vault from Obsidian as Markdown with "Use [[Wikilinks]]" enabled.

### How does the search work?

open-obsidian keeps an **incremental inverted index** with BM25 ranking, so
rare words outrank common ones. Editing a note updates only that note's
postings rather than rebuilding the whole index.

The query language is small but covers the common cases:

| Query | Meaning |
| --- | --- |
| `word` | term match (multiple terms are ANDed) |
| `"two words"` | phrase match |
| `tag:project` | only notes with that tag (`*` wildcards allowed) |
| `path:notes/` | only notes whose path contains this |
| `-draft` | exclude notes containing the term |

There is no regex, no fuzzy matching and no property-value search.

### What is the plugin API, and is it compatible with Obsidian plugins?

No — plugins are **not** compatible and must be rewritten. open-obsidian's API
is independently designed and much smaller:

```js
module.exports = {
  onload() {
    app.workspace.addCommand({
      id: 'hello',
      name: 'Say hello',
      callback: () => console.log(app.vault.getName()),
    });

    app.metadataCache.on('changed', (path) => {
      const cache = app.metadataCache.getFileCache(path);
      console.log(path, cache.words, cache.tags);
    });
  },
};
```

Plugins live in `<vault>/.open-obsidian/plugins/<id>/` with a `manifest.json`
and a `main.js`. Full reference in [`ARCHITECTURE.md`](ARCHITECTURE.md). The
demo vault ships a working example.

### Are plugins sandboxed? Is that a security guarantee?

**No — it is a capability restriction, not a security boundary.** Plugin code
runs with no `window`, `document`, `fetch`, `localStorage` or `Function` in
scope, which prevents accidental damage and casual escape attempts. A
determined script can still reach the real global object, and activation runs on
the main thread, so a malicious plugin *could* still do damage.

Treat plugins as you would any locally installed program: install only what you
trust, and read the source. open-obsidian repeats this warning inside the plugin
panel itself. Details in [`../SECURITY.md`](../SECURITY.md).

### Why is it a web app instead of a desktop application?

Because the native shell adds almost nothing here. Reverse engineering the
reference application's shipped artifact showed its shell is a ~13 KB main
process whose only unique capabilities are a native date/time module and a font
enumerator — both already provided by the browser — plus auto-update machinery
open-obsidian deliberately omits. See
[`REVERSE_ENGINEERING.md`](REVERSE_ENGINEERING.md).

The practical result: a ~74 KB gzipped bundle you can open from a static host,
versus a multi-hundred-megabyte install. The cost is that folder access depends
on the File System Access API, so non-Chromium browsers fall back to the
in-memory vault.

### How do I move notes between devices?

open-obsidian has **no built-in sync**. Because a vault is just a folder of
files, use whatever you already trust: Syncthing, Dropbox, iCloud Drive,
OneDrive, or a git repository. That is a deliberate trade for having no server
and no account, and it means you are not locked into a vendor.

### Why is my frontmatter property showing as raw text?

open-obsidian ships a small YAML-subset parser rather than a full YAML
implementation. It supports scalars, flow and block sequences, nested maps, and
block scalars. It does **not** support anchors (`&`/`*`), custom tags (`!`), or
multi-document streams — those values are kept as plain strings and a warning is
shown in the note details panel. This is a deliberate size trade; see
[`ARCHITECTURE.md`](ARCHITECTURE.md).

### Can I self-host it?

Yes, trivially: `npm run build` produces a static `dist/` folder with no
server-side component. Put it on any static host or serve it from your own
machine with `npm run preview`. There is no backend to deploy, no database to
migrate, and no account to create.

Be aware that "self-hosted" here means hosting static files, not running a sync
server. If you expose the app publicly, anyone who reaches the URL gets an
in-memory vault — their notes are not shared with yours, because a vault lives
entirely in the visitor's own browser and folder.

### How do I verify the claims in this repository?

```bash
npm install
npm run build   # type-checks with tsc, then bundles with vite
npm test        # 116 tests across 7 files
```

The test suite covers frontmatter parsing, wikilink extraction and backlink
indexing, the search index, plugin manifest validation, graph construction,
the Markdown renderer, and ZIP round-tripping. The screenshots in
`docs/images/` are generated from the real build by `npm run screenshots`, which
drives headless Chrome over the DevTools Protocol.

### Can I contribute?

Yes — see [`../CONTRIBUTING.md`](../CONTRIBUTING.md). The most useful
contributions right now are a CommonMark-correct Markdown renderer, mobile
layout support, and plugins that demonstrate the API. Code of conduct:
[`../CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md).

### What is the licence?

MIT. See [`../LICENSE`](../LICENSE). The dependencies are MIT/ISC/BSD; there are
no copyleft dependencies. Note that this licence covers open-obsidian only —
it does not relicense, and is not a grant over, anyone else's product.