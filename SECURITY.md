# Security policy

## Summary

Lava is a local-first browser/PWA application. Notes and attachments are stored
in the browser's IndexedDB and are **not encrypted**. There is no account system,
cloud sync or telemetry. The app loads its own static assets and the extension
catalog from its own origin; it does not intentionally send note content
anywhere.

The most important thing to understand before reading further: **plugins are
trusted code, and the plugin sandbox is not a security boundary.**

## Supported versions

| Version | Supported |
| --- | --- |
| 0.6.x | ✅ |

This project is pre-1.0. Fixes land on `main`.

## Threat model

### What the project is designed to protect

| Asset | Protection |
| --- | --- |
| **Your notes from other vault archives** | Vault import is additive: existing notes and attachments are never overwritten. Hidden paths are rejected. Entries are checksum-verified while unzipping. |
| **Your files from archive paths** | Zip import rejects absolute paths, `..` traversal and hidden path segments (`.open-obsidian`, `.git`, etc.) before writing. Path length/depth, entry count, compressed archive size, per-entry/total uncompressed bytes and compression ratio are bounded before writes; decompression aborts at the byte limit. Folder deletion uses the normalized folder path only. |
| **Rendered preview** | Note text is HTML-escaped before markup is inserted; inline code is lifted to placeholders first; `javascript:` and other unsafe URL schemes are stripped from `href`/`src`. |
| **Extension installation** | Manual `.zip` installation is removed from the UI. Catalog installs must match an exact id + version + zip URL + byte size + SHA-256 tuple pinned in the shipped Core (`src/core/pluginIntegrity.ts`). Mismatch is rejected before unpacking; archives must stay in `plugins/` on the app origin and are size-bounded while downloading. |
| **Plugin manifest** | Validated before any code runs. Unsafe ids, bad versions and non-boolean flags are rejected with explicit errors. |
| **Local-only default** | No account, no cloud sync, no telemetry. |

### What the project does not protect against

| Risk | Status |
| --- | --- |
| **A malicious installed plugin** | **Not protected.** The same-realm shadow-scope trick is not a boundary; plugins can reach the page origin and read notes, IndexedDB and browser APIs. See below. |
| **At-rest data theft (ordinary notes)** | **Not protected.** Ordinary IndexedDB records, exported `.zip` backups and logs are plaintext. An opt-in encrypted notebook exists for new secret notes (Argon2id + AES-256-GCM, separate `secret-vault` store); existing notes are not migrated automatically. Malware or someone with device/file access can read ordinary notes. |
| **Compromised Core JS or site** | **Not fully protected.** The integrity pins stop a swapped catalog entry or swapped zip, but an attacker who can change the JS served from GitHub Pages can change the checks too. Full protection needs a signed native shell / pinned key (APK), which is a separate decision. |
| **Compromised extension catalog/CDN/GitHub account** | Blocked for installation when the zip/manifest differs from the Core pins. A catalog entry for an unknown/new version is rejected until Core ships a new pin. |
| **Another program on your machine** | Out of scope. Lava reads and writes real files; anything running as you can too. |
| **A compromised browser extension** | Out of scope. An extension with page access can read everything. |
| **Physical access** | Out of scope. Files are plaintext by design. |
| **A hostile vault** | Partially. Markdown is escaped, zip paths are sanitised, hidden/plugin paths are rejected and existing files are not overwritten. Treat imported content as untrusted input anyway. |
| **Zip bombs / huge vaults** | Partially hardened: vault import checks the file size before reading, streams into a bounded buffer (64 MB max), limits entries/uncompressed bytes/ratio/path depth and validates note/attachment counts before writing. Import still needs one bounded in-memory ZIP buffer (no full streaming ZIP parser), and a legitimate archive close to the limits can take time to parse. |

## The plugin sandbox — read this carefully

Plugins are loaded from `<vault>/.open-obsidian/plugins/<id>/main.js` and
executed in the browser's main thread.

**What the sandbox does.** Plugin code is compiled with a function whose
parameters shadow `window`, `document`, `globalThis`, `self`, `top`, `parent`,
`localStorage`, `sessionStorage`, `indexedDB`, `fetch`, `XMLHttpRequest`,
`WebSocket`, `EventSource`, `Worker`, `navigator`, `location`, `eval`, `Function`
and 20 more. A plugin that reaches for these names directly gets `undefined`.

**What the sandbox does not do.** This is **not** a security boundary.

- The plugin runs in the same realm as the app, on the main thread. A determined
  script escapes the shadowed scope through constructors such as
  `[].filter.constructor('return globalThis')()`.
- The DOM container passed to plugin views also exposes the parent document.
- There is no separate process, origin, iframe or syscall boundary.
- A plugin that escapes can read all notes, attachments, IndexedDB/localStorage,
  call same-origin/app-permitted APIs, change files, make network requests and
  access browser APIs such as the camera (subject to browser permission prompts).

**Therefore: do not install untrusted plugins.** Manual `.zip` installation was
removed from the Settings UI; only catalog entries matching Core pins install.
That reduces the delivery path but does not make installed plugin code safe: any
installed plugin is still trusted code. A real fix is a separate SDK 2.0
architecture: sandboxed iframe (`allow-scripts`, opaque origin, no network),
plugin UI inside that iframe, and a narrow postMessage capability broker — not
more shadowed names. It is not implemented yet.

Activation has a 5-second timeout and thrown errors are shown as an error card
rather than crashing the app. Those are robustness measures, not security ones.

## Secrets and passwords in Lava

**Current state:** ordinary notes, attachments, their search index, exported
archives and backups are plaintext at rest. The opt-in **secret notebook**
(Настройки → «Секретные заметки») encrypts new secret notes separately with
Argon2id → KEK → wrapped random DEK → AES-256-GCM per note; only ciphertext
envelopes go to the `secret-vault` IndexedDB store. Secret notes never enter
NoteStore, search, backlinks, graph, previews, prefs, plugin API or `exportZip`.
The key is memory-only and the vault locks on demand, on inactivity, on page
hide/unload and on reload. Legacy plugins are a hard blocker (fail-closed):
secret mode cannot be created/unlocked while any plugin is installed, because
same-realm plugins could read open page data. Existing notes are not migrated.
See [docs/SECRET_NOTES.md](docs/SECRET_NOTES.md) for the full design and limits.

**Not provided by this mode:** password recovery/backdoor, protection from
malicious code in the unlocked origin, root/malware/keyloggers, OS screenshots
or notifications in PWA, attachments in secrets, password change, or biometric
unlock. Those remain separate decisions/features.

**What APK gives — and does not give:** a native Android shell can bring code
signing/update integrity, Android Keystore/StrongBox-backed keys, hardware
biometrics, and OS-level app data isolation. That helps if the app is built and
distributed as a reviewed native package with a pinned origin/key. An APK that
simply wraps the same remote PWA in a WebView still executes whatever that web
origin serves and still trusts plugin JS; it does not automatically encrypt
IndexedDB or make the plugin sandbox a boundary. Moving PWA → APK is Andrey's
product decision, not part of this security patch.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/private-vulnerability-reporting)
on this repository, or by contacting the maintainers directly.

Include:

- What the issue is and which file or feature it affects
- Steps to reproduce
- The impact — what an attacker could achieve
- Your browser and OS

### What we consider in scope

- Note content escaping past the Markdown renderer's safety guarantees, leading
  to script execution in the app's origin
- Zip import writing files outside the vault or overwriting existing notes,
  attachments or hidden app/plugin paths
- Path traversal in vault file handling
- Catalog/zip substitution that installs bytes different from the Core pins
- Any unintentional network request or data exfiltration by Core

### What is out of scope

- Malicious installed plugins (documented trust model, not a vulnerability until
  a real isolation boundary exists)
- Vulnerabilities in Chromium, Firefox, Safari or Node
- Lack of encryption of ordinary notes (plaintext is the current design; a
  secrets mode is a separate feature)
- A host/GitHub Pages account that can replace the shipped Core JS itself

### Response

We aim to acknowledge a report within 7 days and to provide a fix or a
mitigation plan within 30 days. Please do not test against other people's
vaults, devices or accounts; use a local copy/test device.

## Hardening notes for reviewers

Things that are deliberate and should not be "fixed" by accident:

- **The Markdown renderer escapes before it decorates.** Changing the order would
  reintroduce XSS.
- **The URL allow-list rejects unknown schemes.** A note linking to
  `javascript:` must render as plain text.
- **ZIP import sanitises paths before writing.** `sanitizeArchivePath` rejects
  absolute paths, `..` traversal and dot-prefixed segments. `readZip` enforces
  archive/entry/total byte limits, entry count, path length/depth and
  compression-ratio limits while decompressing; import never overwrites
  existing paths and reports conflicts.
- **Extension installs are additive only through Core-pinned catalog bytes.**
  Do not bypass `verifyCatalogArtifactMetadata` / `verifyCatalogArtifactBytes`
  or fetch arbitrary `entry.zip` URLs directly.
- **The IndexedDB wrapper times out after 2 seconds** and degrades to memory.
  IndexedDB can hang in private-browsing modes and must not block startup.
- **The preference load is best-effort** and never gates the vault loading.
