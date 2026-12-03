# Purana — Desktop Shell Alternatives (Side Spec)

- **Date:** 2026-11-19
- **Status:** Proposal, awaiting the maintainer's approval. Until it is approved **and the spike (§7) passes**, the M1 spec (`2026-11-06-milestone-1-core-design.md`) stays authoritative and Electron remains the planned shell.
- **Maintainer decisions so far:** keep the TypeScript core and swap the shell (approach A); compare Tauri, Wails and C++; the spike targets **Tauri 2 / Rust**; the CLI and MCP server ship as a **separate npm package**; **Linux is first-class**.
- **Scope:** which application shell hosts Purana on the desktop (and later on phones). It does **not** reopen the core: the TypeScript core, its adapter interfaces and everything built in M1 Plan 1 stay.

---

## 1. Intent

The maintainer is not a fan of Electron and wants Purana to be **smaller to download and lighter on memory**. A phone version is on the roadmap, so the choice should also make that easier.

Most of Electron's weight is the copy of Chromium and Node.js it ships with every app. The alternatives below instead use the web engine the operating system already has (WebView2 on Windows, WKWebView on macOS and iOS, WebKitGTK on Linux, Android System WebView). That is where the savings come from, whatever language the shell is written in.

## 2. Goals, non-goals, anti-goals

**Goals**

- Noticeably smaller installer and lower idle memory than Electron, measured, not assumed (§7).
- A path to iOS and Android that reuses the core, the visibility rules and the React screens.
- Keep every privacy guarantee of the M1 spec: `project()` is still the only exit, visibility still fails closed, the UI still has no direct file access.

**Non-goals**

- Rewriting the core or the UI in another language.
- Changing the world file format, the index schema or any user-visible behaviour.

**Anti-goals** (a failure even if it works)

- Throwing away M1 Plan 1.
- An editor that behaves differently enough across operating systems that users lose text or formatting.
- A contributor setup so heavy that the community project loses people.

## 3. Approaches considered

| Approach | What it means | Verdict |
|---|---|---|
| **A. Keep the TypeScript core, swap the shell** | Core and React UI run inside the system web engine; a thin native shell supplies files, SQLite and file watching through the existing adapter interfaces. | **Chosen by the maintainer.** Keeps Plan 1; most of the size and memory win. |
| B. Full native rewrite in C++ (Qt) | Native widgets, no web engine. | Rejected: rewrites Plan 1 and the UI, loses the shared rendering between the app and the static player site, a second rewrite for phones, and a much smaller contributor pool. |
| C. Stay on Electron | As in the M1 spec. | The baseline the others are measured against. |

Within approach A, three shells are compared (§5): **Tauri 2** (Rust), **Wails 3** (Go) and a **C++ web-view shell** (Saucer or webview/webview). Tauri was added by the maintainer because of phones.

## 4. Common architecture (any shell)

```
┌──────────────────────── native shell (Rust / Go / C++) ────────────────────────┐
│ window, menus, dialogs; scoped file access; file watcher; SQLite; updater      │
│        ▲ typed commands (IPC)                       │ events (watcher, etc.)   │
├────────┼────────────────────────────────────────────┼──────────────────────────┤
│ system web engine                                    ▼                          │
│   main thread:  @purana/ui (React)  ── CoreApi (postMessage) ──┐                │
│   Web Worker:   @purana/core + @purana/adapter-host  ◄─────────┘                │
└────────────────────────────────────────────────────────────────────────────────┘
```

- **Core runs in a dedicated Web Worker**, not on the UI thread. This replaces the Electron "utility process" (M1 spec §2.1). The UI talks to it only through the typed `CoreApi`, exactly as planned for Electron.
- **Transactions and connections over IPC (my call).** The shell keeps one read-write SQLite handle per open world, used only by the index writer, plus any number of read-only handles for queries. `DbConnection.transaction(fn)` in `adapter-host` sends `db.begin`, runs `fn` (whose calls go over IPC on the same handle), then `db.commit`, or `db.rollback` if `fn` throws. Calls on one handle are serialised by a queue in `adapter-host` (the index already queues its own writes). Read-only handles each have their own timeout and `db.interrupt`, independent of the writer. Crash safety relies on SQLite's own transaction journal on the read-write handle, exactly as with `node:sqlite`.
- **Images and other assets (my call)** are served to the web view through a custom `purana-asset://` URI scheme handled by the shell and confined to the open world folder, the same rule as the Electron design (M1 spec §2.1). The page CSP allows only that scheme for images.
- **Folders outside the world (my call).** Two operations need them: creating a world (`dialog.pickFolder`, then writes confined to the new folder) and export destinations. Each export target's output folder (`purana.yaml` → `export.targets[].out`) gets its own write scope, granted once by the user through a folder picker the first time that target is exported and remembered by the shell (outside the world, in the app's own settings). Export writes may go only to a granted destination; nothing else outside the world is writable.
- **New package `@purana/adapter-host`** (pure TS) implements core's `FileStore`, `Watcher` and `Database` by calling shell commands. `Platform` needs no shell: SHA-256/HMAC come from WebCrypto (`crypto.subtle`) and random bytes from `crypto.getRandomValues`, both available in workers. `ImageCodec` stays WebAssembly in the worker.
- **The shell exposes a small, fixed command set**, roughly: `fs.list / read / writeAtomic / rename / remove / mkdirp / stat` (world-relative paths only), `watch.start / stop`, `db.open / begin / commit / rollback / exec / run / runMany / all / close / interrupt`, `dialog.openWorld / pickFolder`, `export.grantDestination / write`. Every file command is **confined to the open world folder** (export writes: to a granted export destination); anything outside is refused. This keeps M1 invariant 10 (the UI has no direct file access) in a new form.
- **Atomic writes, case-exact `stat`/`read` and every other FileStore contract rule** from Plan 1 are re-implemented in the shell and must pass the same shared contract test suite, run against the shell through a test harness.
- **SQLite lives in the shell.** Read-only query timeouts use SQLite's own interrupt (`sqlite3_interrupt` or the binding's equivalent), so the child-process design in ADR 0001 is no longer needed in the app. ADR 0001 still applies to the Node adapter used by the CLI and tests.
- **One interface change to core:** add `runMany(sql, rows[])` to `DbConnection`, so the index writer can send thousands of inserts in one IPC call instead of one call each. `adapter-node` implements it as a loop. Without it, the 10k-entry rebuild would make tens of thousands of IPC round trips (§7 measures this).
- **The static player export** keeps rendering React to static HTML inside the worker (React's `renderToStaticMarkup` runs without Node), and writes files through the shell like any other write.

### What happens to the command-line tool and the AI-tools (MCP) server

Both run headless and are launched from a terminal or by an AI client, so they cannot live inside a web engine. **Proposal:** keep them Node-based exactly as built in Plan 1 (`@purana/cli` with `@purana/adapter-node`), distributed separately through npm. The desktop app does not bundle Node. MCP is off by default and aimed at technical users, so asking them to have Node installed is acceptable for M1. The settings page that shows the MCP client config (M1 spec §12.1) points to the npm-installed `purana` command instead of a bundled path, and tells the user how to install it. **Decided by the maintainer.**

## 5. The three shells compared

Facts as of November 2026; sources at the end.

| | **Tauri 2** (Rust) | **Wails 3** (Go) | **C++ shell** (Saucer or webview/webview) |
|---|---|---|---|
| Maturity | Stable since Oct 2024; 2.x releases through 2026 | 3.0.0 stable released 26 Oct 2026 (desktop) | Small libraries; maintenance activity uneven |
| **iOS / Android** | **Supported and stable** in Tauri 2 (some desktop plugins missing on mobile) | **Experimental**, outside the stable promise | None |
| Web engines | System web engine on every platform | System web engine on every platform | System web engine on every platform |
| Installer size / idle memory | Small (single-digit to low tens of MB); idle memory roughly half or less of Electron's in third-party comparisons | Similar to Tauri | Similar or slightly smaller |
| Scoped file access | **Built-in permission system** (capabilities) to confine commands and paths | Bindings are open; scoping hand-written | Hand-written |
| SQLite | `rusqlite` (bundled SQLite, interrupt handle) | `modernc.org/sqlite` (pure Go, no C compiler) or cgo driver | SQLite C library directly |
| File watcher | `notify` crate | `fsnotify` | Hand-picked library (e.g. efsw) |
| Auto-update, signing | Built-in updater and bundler | Packaging tools included; updater to be checked | All hand-built |
| Memory safety of shell code | Safe by default | Garbage-collected, safe | Manual; highest risk for code handling user files |
| Contributor barrier | Rust (learning curve, but common in open-source desktop tools) | Go (easiest of the three) | C++ (hardest, toolchain per OS) |
| License | MIT / Apache-2.0 | MIT | MIT |

### Recommendation: Tauri 2

1. **It is the only option with stable phone support**, so desktop and phone share one shell and one set of native adapters. With Wails or C++, the phone app would need a second shell (for example Capacitor) and the adapters written twice.
2. **Its permission system matches Purana's fail-closed design**: file commands can be confined to the world folder by configuration, not just by hand-written checks, and the same mechanism can later fence in plugins (M4).
3. **Updater, installers and code signing come built in**, which removes work that was otherwise due before the first public release.

**Wails 3** is the fallback if the maintainer would rather contributors write Go than Rust and phones can wait: same architecture, same size and memory, simpler language, but phone support is experimental and file access must be scoped by hand.

**A C++ shell is not recommended.** It gives no meaningful size or memory advantage over the other two, has no phone story, and puts the code that touches users' files in the least safe language with the smallest pool of contributors.

## 6. Risks that apply to every web-engine shell

- **Three different web engines.** Electron gives one Chromium everywhere; this gives Chromium-based WebView2 on Windows, Safari's engine on macOS and iOS, and WebKitGTK on Linux (the weakest, and its version depends on the user's distribution). The editor (TipTap/ProseMirror) supports all of them, but IME input for Chinese, Japanese and Korean, right-to-left text and selection behaviour must be tested on each.
- **End-to-end testing changes.** Playwright cannot drive a Tauri or Wails window on every OS (Tauri's WebDriver support covers Windows and Linux, not macOS). Proposal: run the UI's Playwright tests in a plain browser page against both Playwright's Chromium and WebKit builds (with an in-memory core), and keep a small set of real-app smoke tests through the shell's WebDriver on Windows and Linux.
- **Minimum OS versions.** The system web engine sets the floor: Windows 10+ with WebView2 (preinstalled on Windows 11, bundled or downloaded on 10), a recent macOS, and a Linux distribution with a current WebKitGTK. These replace Electron's "runs anywhere Chromium runs".
- **IPC throughput** for indexing large worlds (§7).
- **License checking** must cover the shell's dependencies too (for Tauri, `cargo deny` with the same allowlist idea as `scripts/check-licenses.mjs`).

## 7. Decide by measuring: the spike

**The first deliverable is the spike and its decision record, nothing more (my call).** The migration (§8) gets its own plan only after the spike passes and the maintainer accepts the decision record.

Before changing the M1 spec, a short throwaway spike with **Tauri 2** answers the open technical risks:

1. A minimal app: React page, core in a Web Worker, `@purana/adapter-host` talking to Rust commands for files, SQLite (read-write handle with `begin/commit/rollback` and `runMany`, plus a read-only handle with `interrupt`), watching, and one image served through `purana-asset://`.
2. Run the 10k-entry synthetic world from Plan 1's `generateWorld`: cold index build and single-file edit.
3. Run Plan 1's shared FileStore contract suite against the Rust shell (see "Testing the shell" below).
4. Measure installer size and idle and working memory on **macOS, Windows and Linux**, against an Electron baseline: the same minimal page, core in Electron's utility process with `adapter-node`, packaged with electron-builder.

**Pass (all three operating systems):**

- cold build under 30 s and single-file edit under 200 ms (M1 spec §14);
- installer at most 25 % of the Electron baseline's size;
- idle memory (app open, 10k world indexed, no editing) at most 50 % of the Electron baseline's;
- the FileStore contract suite passes.

These size and memory thresholds are my call; the maintainer can change them when reviewing this spec.

**If it fails:**

- *Index too slow because of IPC:* move only the index writer's bulk work into the shell (a `db.writeScan` command taking the scan as one payload) and re-measure once.
- *Anything else fails, or the memory/size win misses the thresholds:* stop and report to the maintainer with the numbers. Wails would hit the same web-engine and IPC limits, so it is not spiked automatically; whether to try it, stay on Electron, or accept a smaller win is the maintainer's decision.

The spike's numbers and the outcome go into a decision record (`docs/decisions/0002-desktop-shell.md`).

### Testing the shell (my call)

- **FileStore contract:** a test-only build of the app (a Cargo feature / Tauri dev config) starts, runs Plan 1's TypeScript contract suite inside the worker against `adapter-host`, writes a JSON result file and exits with a non-zero code on failure. This runs headless in CI on all three operating systems without WebDriver (Linux under `xvfb`). It covers atomic writes, case-exact `stat`/`read` on APFS and NTFS, and Windows path handling with the real shell code.
- **Rust unit tests** cover what TypeScript cannot reach: world-folder confinement (path traversal, symlinks, `..`, absolute paths), export-scope checks and the asset scheme.
- **UI end-to-end tests** run in Playwright against Chromium and WebKit builds with an in-memory core, plus WebDriver smoke tests of the real app on Windows and Linux (§6).

## 8. What changes if this is approved

- **M1 spec:** §2.1 process model (Web Worker instead of utility process), §2.2 packages (`apps/desktop` becomes a Tauri app; new `@purana/adapter-host`), §2.3 SQLite selection (shell SQLite in the app; `node:sqlite` for CLI and tests), §12.1 MCP setup (npm-installed CLI), §15.4 end-to-end testing (§6 above).
- **AGENTS.md:** invariant 2 ("no native Node modules") is reworded to cover the shell's native code (allowed in the shell, never in core); invariant 10 is reworded for the web-engine shell and the world-folder confinement.
- **Plan 1:** nothing is thrown away. `@purana/adapter-node` stays for the CLI, the MCP server, tests and the bench. Core gains `runMany`.
- **Later plans:** Plan 6 (desktop shell and read view) is written for Tauri instead of Electron. The roadmap's mobile line moves from "Capacitor adapters" to "Tauri mobile targets", with its own spec for phone file access (iOS sandbox and iCloud, Android storage access).

## 9. Decisions by the maintainer

1. **CLI and MCP distribution:** separate npm package; the desktop app does not bundle Node.
2. **Shell language:** Tauri 2 / Rust. Wails 3 remains the documented fallback.
3. **Linux:** first-class. The spike measures on Linux, Linux is in the CI matrix, and Linux is part of every go/no-go gate. The minimum WebKitGTK version is set from the spike's results and recorded in the decision record.

## 10. Left to the builder

The exact shell command signatures and error mapping; how `adapter-host` batches calls; the worker bootstrap; the WebDriver smoke-test set; the Rust crate choices beyond those named; the spike's measurement harness.

## Sources

- [Wails v3.0.0 released](https://wails.io/blog/wails-v3-released/), [Wails v3 package docs](https://pkg.go.dev/github.com/wailsapp/wails/v3), [Wails FAQ](https://v3.wails.io/faq/), [Wails mobile guide](https://wails.io/docs/next/guides/mobile/)
- [Tauri 2.0 stable release](https://v2.tauri.app/blog/tauri-20/), [Tauri (Wikipedia)](https://en.wikipedia.org/wiki/Tauri_(software_framework)), [Tauri v2 vs Electron 2026 (third-party comparison)](https://www.buildmvpfast.com/blog/tauri-v2-vs-electron-desktop-apps-2026)
- [Saucer](https://saucer.github.io/), [webview/webview](https://github.com/webview/webview)
