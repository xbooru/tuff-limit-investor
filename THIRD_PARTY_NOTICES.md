# Third-party notices — Lava

Lava is built on open-source software. The original licenses and notices of the upstream projects remain in force.

## open-obsidian

- Source: https://github.com/JingHao-Leon/open-obsidian
- License: MIT — Copyright (c) 2026 open-obsidian contributors
- Files: `LICENSE`, `NOTICE.md`, `src/core/*`, `src/services/*`, `src/components/*` (with Lava modifications to `App.tsx`, `GraphView.tsx`, styles, and build scripts)
- Lava is an independent fork and is not affiliated with or endorsed by the open-obsidian maintainers.

## Atomic Editor

- Package: `@atomic-editor/editor` 0.6.2
- Source: https://github.com/kenforthewin/atomic-editor
- License: MIT — Copyright (c) 2026 Kenny Bergquist
- Use in Lava: inline live-preview Markdown editor with wiki-link support.

## CodeMirror 6 and related packages

Installed as peer dependencies of Atomic Editor: `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/autocomplete`, `@codemirror/language`, `@codemirror/search`, `@codemirror/lang-markdown`, `@lezer/common`, `@lezer/highlight`, `@lezer/markdown`. All are MIT licensed by their respective authors; see `node_modules/*/LICENSE` after `npm install`.

## React

`react` and `react-dom` 18 — MIT License, Copyright (c) Meta Platforms, Inc. and affiliates.

## Lucide icons

- Package: `lucide-react` 1.96.0
- Source: https://github.com/lucide-icons/lucide
- License: ISC — Copyright (c) Lucide Contributors; see `node_modules/lucide-react/LICENSE`
- Use in Lava: inline SVG icon components bundled into the app by Vite; no CDN and no external icon requests.

## Obsidian name

Obsidian is a trademark of Obsidian.md Inc. Lava uses the name only to describe the kind of app it is compared with. Lava is not affiliated with Obsidian.
