# Reverse engineering notes — how open-obsidian was specified

This document records **what was analysed, how, and what was concluded**. It is
a behavioural study, not a transcription. No code, string, asset, or markup
from the target application appears anywhere in this repository — see
[`../NOTICE.md`](../NOTICE.md).

Everything below was derived from static analysis of a shipped artifact using
the **REA** reverse-engineering CLI (`rea@6.4.0`), operating on inert data only.
The target application was never executed, decompiled to working code, or
launched.

---

## 1. Target

| Field | Value |
| --- | --- |
| Product | Obsidian 1.14.4 (macOS, `CFBundleIdentifier` = `md.obsidian`) |
| Artifact analysed | `Contents/Resources/app.asar` |
| Artifact SHA-256 | `839ef8317ee0cf4f5c63273939441ca9bdb7e32c9e84864ee23037a45eb6df00` |
| Analysis type | Static reconstruction of a local JavaScript/Electron application |
| Execution | None. The application was never run. |

The artifact is an ASAR container — a plain archive of the application's
JavaScript sources and native binaries, with no packing or obfuscation beyond
minification.

---

## 2. Evidence used

Two analysis artifacts were produced. Both live outside this repository, in
`evidence/obsidian/`.

### 2.1 `01-inspect.json` — native inspection (**failed**)

* **Operation:** `inspect`
* **Outcome:** `provider_unavailable`, `retryable: true`
* **Rejection reasons recorded by REA:**
  * `ghidra` — `not_configured`, and `architecture_unsupported` (Ghidra cannot
    analyse a universal Mach-O slice; a thinned slice would be required)
  * `hopper` — `executable_missing`
  * `ida` — `not_configured`
* **Consequence:** no native code analysis was performed.

This failed artifact is retained deliberately. It is an honest record that the
two bundled native modules were **never disassembled**, and that nothing in
this project is based on their machine code. The `LIMITATIONS` section of the
successful JavaScript analysis independently flags both `binding.node` files as
having contradictory integrity metadata ("the observed bytes are untrusted").

### 2.2 `02-jsapp.json` — JavaScript application graph (**succeeded**)

* **Evidence ID:** `ev_51a9abe9b49fd0bf4e1a739bc137f054acb0a8065915ce75fda74c1016db518f`
* **Provider:** `rea-javascript-application`, version `1`
* **Predicate type:** `rea.javascript-application-analysis`
* **Operation:** `analyze_javascript_application`
* **Authority:** `shipped-artifact`
* **Integrity policy:** `record-and-continue`

**Commands executed** (from the repository root, with REA's environment from
`rea-env.sh`):

```bash
export PATH=/opt/homebrew/bin:$PATH
export GHIDRA_INSTALL_DIR=/path/to/ghidra_12.1.4_PUBLIC
export REA_WORK=/path/to/scratch
export REA_HOME="$PWD"   # this repository's parent directory

# 1. Native overview — failed, provider unavailable
rea inspect "targets/Obsidian.app" --format json

# 2. Static reconstruction of the ASAR-bundled JavaScript — succeeded
rea analyze-javascript-application "targets/Obsidian.app/Contents/Resources/app.asar" \
  --artifact-format asar \
  --integrity-policy record-and-continue \
  --format json
```

**Scale of the analysis (as reported by the evidence itself):**

| Metric | Value |
| --- | --- |
| Relevant files inventoried | 27 |
| JavaScript files parsed | 19 |
| AST nodes visited | 9,480 |
| Findings emitted | 135 |
| Parse failures | 0 |
| Text bytes read | 90,936 |
| Graph nodes / edges | 170 / 221 |
| Graph id | `jag_9f705e2a2252f166ae6dfd19a762b8875f0f098a5a7f53dc5b2b8f3af262b1eb` |
| Semantic-graph relations | 6,353 |

Top application-graph edge relations: `imports` 76, `contains` 53,
`exposes` 46, `maps_to` 28, `sends` 13, `loads` 3.

---

## 3. What the evidence showed

### 3.1 The archive is a thin native shell, not the application UI

This is the single most important finding, and it shaped the whole project.

| Signal | Value | Meaning |
| --- | --- | --- |
| `browser_windows` | **0** | The bundle declares no `BrowserWindow` |
| `preload_entrypoints` | **0** | No preload script |
| `context_bridge_apis` | **0** | No `contextBridge` surface |
| Electron main entrypoints | 1 | `main.js`, resolved through `package.json:main` |
| `main.js` size | **13,535 bytes** | Far too small to contain a note-taking application |

The ASAR contains a `main.js` of ~13 KB plus vendored `node_modules`. There is
no renderer HTML, no application bundle, and no user interface in the artifact.

**Conclusion drawn:** the target's graphical application is delivered outside
this archive, and the archive is only the **native host shell** — the piece that
manages the window, auto-update, and native modules. A clean-room
reimplementation of the *user-facing product behaviour* therefore **cannot** be
specified from this artifact alone, and this project does not pretend otherwise.
The shell's architecture was studied; the product behaviour was specified from
the public, user-visible description of the Markdown knowledge-base category
(see §5).

### 3.2 The renderer↔main contract is one generic, name-dispatched bridge

The IPC summary is unusually clear, and it is the reason the plugin API in
this project is shaped the way it is:

| IPC metric | Value |
| --- | --- |
| Total operations | 15 |
| Dynamic-channel operations | **13** |
| Literal channels | 2 |
| Renderer transmissions | 13 |
| Main-side handlers | 1 |
| Renderer listeners | 1 |

Each of the 13 dynamic operations is a **renderer send whose channel name is
held in a variable**, recorded by REA as
`{"channel_expression": "command", "resolution": "dynamic"}`. The two literal
channels (`REMOTE_BROWSER_DEREFERENCE`, `REMOTE_BROWSER_WRONG_CONTEXT_ERROR`)
belong to the vendored `@electron/remote` package, not to application logic.
`paired_renderer_transmissions` is 0, confirming the pairing was never statically
resolvable — consistent with dynamic dispatch.

The main-process entry point registers exactly one dynamic handler, and
`main.js` imports `@electron/remote/main`.

**Conclusions drawn:**

1. The host exposes a **generic "call a command by name" bridge**, rather than a
   long list of fixed IPC channels. REA's own limitation note confirms the
   channel names "remain unresolved and are never paired by textual similarity".
2. The bridge is synchronous — `send-sync` is the dominant operation.
3. `@electron/remote` grants the renderer live access to main-process objects.

**What open-obsidian did with this:** the plugin API in
[`src/core/pluginHost.ts`](../src/core/pluginHost.ts) is a **single
name-dispatched command surface** (`app.vault`, `app.metadataCache`,
`app.workspace`, `addCommand`), not a matrix of narrow IPC verbs. This is the
same architectural shape, re-derived — the code is original.

### 3.3 Two native modules, never inspected

| Module | Bytes | Binding shape observed |
| --- | --- | --- |
| `btime` | 144,912 | `binding.node` required via namespace access; CommonJS default export bound to the local name `Btime` |
| `get-fonts` | 184,928 | `binding.node` required via namespace access; CommonJS default export |

Both were recorded as `native-addon` nodes with
`native_export_verification: "not-performed"` — i.e. the requested member names
were never verified against real binary exports.

**Conclusions drawn:** the native shell exists to (a) provide date/time handling
and (b) enumerate installed fonts. Both are capabilities a **browser already
has** (`Date`, `Intl`, and CSS font stacks). Since open-obsidian deliberately
ships no native shell, both capabilities are unnecessary — see §4.

### 3.4 The shell's event surface is update-and-telemetry shaped

Thirteen event names are registered in `main.js`, grouped by what they describe:

| Group | Events |
| --- | --- |
| Auto-update | `check-start`, `check`, `check-end`, `update-downloaded`, `update-manual-required`, `latest-public-version` |
| Release channels / account | `insider`, `login`, `silence`, `disable` |
| Transfer | `data`, `end`, `response` |
| Process | `error`, `uncaughtException` |

No vault, note, link, or metadata event appears. 17 `registers-listener` and 2
`removes-listener` relations were recovered in total.

**Conclusion drawn:** the observable event surface of the shipped artifact is
dominated by **update checks and network transfer**, not by note content. This
is consistent with the local-first framing of the product category, and it is
the reason open-obsidian ships **no update checker and no network calls at all**.

---

## 4. Architectural decisions, and why

| Decision | Rationale traced to evidence |
| --- | --- |
| **No Electron shell — the app runs in a browser tab / PWA** | The shell's only unique capability over a browser is the two native modules (§3.3) and window management. Both native needs are already met by web platform APIs. Dropping Electron removes a ~90 MB runtime and a whole class of install friction. |
| **No auto-updater** | §3.4 — the dominant event surface of the real shell is update machinery. open-obsidian opts out entirely: there is nothing to phone home about. |
| **No native font enumeration** | §3.3 — `get-fonts` exists for the native shell; a browser resolves font stacks natively. |
| **No native date module** | §3.3 — `btime` exists for the native shell; `Date`/`Intl` cover the same ground. |
| **One generic command surface for plugins** | §3.2 — the real host dispatches by command name. |
| **A `metadataCache` with change events** | The archive contains no note events, so this was designed from the behaviour a user of a linked-notes app needs, not recovered. It is documented here as an **original design decision**. |
| **Vault = a plain folder of `.md` files** | §3.1 — the artifact exposes no proprietary container, so the storage format is open by construction. |

### Deliberate deviations

open-obsidian is **not** a behavioural clone of the shell and does not try to
be. It re-implements the *product category*. Concretely:

- It ships **no** update checking, release channels, account/login flow, or
  telemetry — the things §3 actually observed.
- It ships **no** native modules.
- Its plugin API is designed independently and is deliberately smaller than the
  surface implied by `@electron/remote`.

### Sandbox honesty

The plugin sandbox in `src/core/pluginHost.ts` shadows dangerous globals
(`window`, `document`, `fetch`, `localStorage`, `Function`, …) as function
parameters. This removes accidental damage and casual escapes. **It is not a
security boundary** — a determined script can still reach the real global
object, and activation runs on the main thread. Plugins are treated as trusted
code that the vault owner installed. This is stated in the app UI, in
[`../SECURITY.md`](../SECURITY.md), and in the README.

---

## 5. What was *not* reverse engineered

Stated plainly, because it is the honest limit of this work:

- **The user interface.** It is not in the artifact (§3.1). No attempt was made
  to reconstruct or infer it from the binary.
- **The renderer bundle.** Absent from the ASAR; no attempt was made to fetch
  or obtain it.
- **Native code.** Never disassembled — the inspection provider was unavailable
  (§2.1) and the successful analysis marks both native exports as unverified.
- **The real plugin API surface.** `@electron/remote` grants broad object
  access, but REA records the dynamic channels as unresolved (§3.2), so the
  concrete command names behind the `command` variable are **unknown** and were
  not guessed. open-obsidian's API is designed from first principles.
- **Licence or business behaviour.** Out of scope and not observed.

## 6. Clean-room compliance

| Rule | How it was met |
| --- | --- |
| No code copied | Every file under `src/` is original. Target code was read as a *structure* (node kinds, relation kinds, counts), never as text to be reproduced. |
| No strings lifted | No target literal string appears in this repository. The two `@electron/remote` channel names quoted in §3.2 are recorded in this **analysis document**, not in code, and identify third-party infrastructure rather than application logic. |
| No assets copied | All visuals are generated by hand-written CSS. No target icons, fonts, themes, or copy are used. |
| Behaviour re-derived | Every described behaviour was written from a specification into fresh code, then verified by the test suite. |

## 7. Reproducing the analysis

```bash
export PATH=/opt/homebrew/bin:$PATH
export REA_WORK=/path/to/scratch
export REA_HOME="$PWD"

rea doctor

rea inspect "targets/Obsidian.app" --format json          # fails: provider_unavailable

rea analyze-javascript-application \
  "targets/Obsidian.app/Contents/Resources/app.asar" \
  --artifact-format asar \
  --integrity-policy record-and-continue \
  --format json
```

Note that `rea inspect` requires a configured Ghidra (`GHIDRA_INSTALL_DIR`
pointing at an extracted 12.1.x release) or Hopper, and that universal Mach-O
binaries must be thinned before Ghidra will accept them.