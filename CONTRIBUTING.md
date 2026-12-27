# Contributing to open-obsidian

Thanks for considering it. This is a small project with a clear scope, and
help is genuinely useful.

## Code of conduct

Read [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. It applies in issues,
pull requests, discussions and any other project space.

## Scope

open-obsidian is a **local-first Markdown knowledge base that runs in a
browser**. Contributions that fit that scope:

- Better Markdown or YAML subset parsing
- Search quality and speed
- Graph layout and interaction
- Plugin API capabilities
- Vault portability (import/export, sync-friendliness)
- Accessibility, performance, and correctness fixes
- Documentation and translations

Contributions that do not fit: adding a server, adding accounts, adding
telemetry, adding a mobile app shell, or bundling a large dependency for
something the project deliberately implements itself.

## The dependency policy matters

The project has **two runtime dependencies**. Markdown rendering, YAML
frontmatter, ZIP archives, the search index, the graph simulation and the
plugin sandbox are all hand-written. That is a deliberate trade: it keeps the
bundle at 74 KB gzipped and keeps the behaviour auditable.

Before adding a dependency, be prepared to answer:

1. What is the bundle-size cost, in KB gzipped?
2. Why can't the existing hand-written code cover this case?
3. Is the licence compatible with MIT (no copyleft)?
4. Does it ship telemetry, or phone home on install?

A PR adding a 400 KB dependency to save 40 lines will usually be declined.
Replacing hand-written code with a smaller, well-tested implementation is
welcome.

## Getting set up

Requires **Node 20 or newer**.

```bash
npm install
npm run dev        # http://localhost:5173
```

The app opens on a demo vault with 7 interlinked notes and a working plugin.

## Before you open a pull request

Both of these must pass. The CI does exactly this.

```bash
npm run build      # tsc --noEmit && vite build
npm test           # vitest run
```

Also:

- Keep `strict` TypeScript on. `npm run build` fails on any type error.
- Do not leave `TODO`, `FIXME`, or stubbed-out code in a path the README
  advertises. If a feature is incomplete, say so in the PR description and in
  the README roadmap rather than shipping a stub.
- Add tests for new behaviour in `core/`. That directory is DOM-free on
  purpose, which is what makes it cheap to test.
- Update `CHANGELOG.md` under `[Unreleased]`.

## Code style

No linter is configured, so match the surrounding code:

- TypeScript with explicit types; avoid `any` (the File System Access API has
  narrow local interfaces in `src/services/vaultAdapter.ts` for this reason).
- Plain CSS with custom properties in `src/styles/app.css`. No CSS-in-JS, no
  Tailwind, no UI component library.
- Comments explain **why**, not what. Match the density of the file you are in —
  `src/core/` is heavily commented because the algorithms are non-obvious.
- Prefer pure functions in `core/`. Side effects belong in `services/`.

## Tests

```bash
npm test                        # all 116 tests
npm test -- src/core/zip.test.ts
npm run test:watch              # watch mode
```

If you add a parser or index, test the edge cases: malformed input, unicode,
CRLF, empty input, and the error path. The existing suites are a reasonable
model — `src/core/frontmatter.test.ts` and `src/core/zip.test.ts` cover error
behaviour as well as happy paths.

## Commit and PR style

- One logical change per PR.
- Write the commit subject in the imperative: "Add fuzzy search operator".
- In the PR description, state **what changed, why, and how it was verified**.
  If you verified it in a browser, say what you clicked.

## Reporting bugs

Use the [bug report template](.github/ISSUE_TEMPLATE/bug_report.yml). Include
your browser and OS — folder access differs meaningfully between Chromium and
Firefox, and several behaviours depend on it.

## Reverse-engineering boundary

This project is a clean-room reimplementation. Please keep it that way:

- Do **not** paste Obsidian source, bundles, decompiled output, or extracted
  strings into an issue or PR.
- Do **not** copy Obsidian assets, icons, themes or UI copy.
- Original bug reports and feature ideas describing *user-visible behaviour* are
  welcome and fine.

See [NOTICE.md](NOTICE.md) for the full statement.

## Licence

By contributing you agree that your work is licensed under the
[MIT Licence](LICENSE).