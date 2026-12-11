# Purana: Tauri 2 desktop shell

- **Status:** Approved by Jethro, 2026-12-03. Every decision and open question below records the maintainer's answer. Items marked "to verify" are checked during implementation; a finding that contradicts a decision comes back as a spec change.
- **Amendments:** Amended 2026-12-09 with the maintainer's answers to the plan open points (D-2, D-3, D-5, D-6, D-11, D-12, Q-4).
- **Scope:** how the desktop app hosts Purana's TypeScript core and React UI in Tauri 2: process layout, the Rust command surface, renderer isolation, SQLite, atomic writes, the watcher, repo and crate layout, the checks that guard the Rust side, the memory budget and end-to-end testing. It replaces the Electron-specific parts of the M1 spec. It does not change the core, the world file format, the index schema or any user-visible behaviour.
- **Related:** ADR 0002 (desktop shell, Tauri 2 by maintainer decision), ADR 0001 (SQLite engine), M1 spec `docs/specs/2026-11-06-milestone-1-core-design.md` (§2, §6, §7, §9–10, §12, §14, §15.4, §19), side spec `docs/specs/2026-11-19-desktop-shell-alternatives-design.md`, spike plan `docs/plans/2026-11-20-tauri-shell-spike.md`, spike code `spikes/tauri-shell/` and `spikes/shell-shared/`.

All examples use the synthetic sample world *The Shattered Coast*.

**Short glossary for TypeScript developers.**

- **Tauri command:** a Rust function marked `#[tauri::command]` that the web view calls with `invoke('name', args)`. Arguments and results cross as JSON, or as raw bytes when the command uses `tauri::ipc::Request` / `Response` (the spike does this for file contents).
- **Capability / permission:** Tauri 2's access-control files (`src-tauri/capabilities/*.json`). A capability names windows and lists the permissions they get. A permission allows one command (for app commands, `allow-<command-name>`). A command with no granted permission is refused before any Rust code runs.
- **Crate:** a Rust package. A **workspace** is a set of crates built together, like a pnpm workspace.
- **clippy:** the standard Rust linter. **cargo-deny:** a tool that checks dependency licences, banned crates and security advisories. **proptest:** property-based testing for Rust, like fast-check.
- **WebContent process:** on macOS, the system process that runs the web view's JavaScript. ADR 0002's memory result is mostly this process.

---

## 1. Goals and non-goals

### 1.1 Goals

Each goal is checkable. §8 lists the test or check for each.

1. **G-1. Same core, same contracts.** `@purana/core` runs unchanged in the desktop app. The Rust-backed `FileStore`, `Watcher` and `Database` pass the same shared contract suites as `adapter-node` (`packages/core/test/contracts/`), on macOS, Windows and Linux.
2. **G-2. Renderer isolation, restated for Tauri.** The web view has no `fs:*`, `shell:*`, `http:*`, `sql:*`, `dialog:*`, `opener:*` or `process:*` permissions. All file, SQLite and watcher access goes through Purana's own typed Rust commands. The CSP is strict. `withGlobalTauri` is `false`. Navigation and new windows are blocked. A config test fails CI if any of this regresses.
3. **G-3. Confinement.** Every file command is confined to the open world folder (or a user-granted export folder). The world root and export folders can be set only by a native dialog run from Rust, never by a path string from the web view.
4. **G-4. SQL stays read-only for everyone.** Only the core's index writer holds a read-write handle, and only on `.purana/index.sqlite` (plus in-memory databases). Every handle runs under a SQL authorizer that denies `ATTACH`, `DETACH`, `VACUUM INTO` and any PRAGMA not on an allowlist.
5. **G-5. Atomic, fail-closed writes.** Rust writes use temp file, fsync, rename, directory fsync. Confinement fails closed on any error other than "not found". Symlink and hard-link races cannot redirect a read or write outside the world.
6. **G-6. All 14 ADR 0002 MUSTs are met**, each with a named test (§6.3).
7. **G-7. Deterministic Rust checks** run in CI on all three OSes: workspace lints, clippy `disallowed-methods`, cargo-deny, capability/CSP config test, generated-bindings parity, proptest for confinement.
8. **G-8. Honest memory numbers.** Idle and peak working memory are measured on all three OSes with a fixed harness, and M1 has a stated memory budget (D-13).
9. **G-9. End-to-end coverage** replaces M1 §15.4 "Playwright (Electron)" with a plan that is honest about macOS (D-14).
10. **G-10. JavaScript-only contributors are not blocked.** `pnpm install`, `pnpm lint`, `pnpm typecheck` and `pnpm test` work without a Rust toolchain.

### 1.2 Non-goals

- No change to core logic, the world format, the index schema, `project()` or the leak checklist (M1 §10.3).
- No mobile build. Tauri's mobile targets get their own spec (M1 §19, side spec §8).
- No code signing, notarisation or auto-update. Still "before the first public release" (M1 §19).
- No plugin sandbox. Plugins are M4. This spec only keeps the capability model ready for it.
- No re-opening of the shell choice. ADR 0002 records the decision; Windows and Linux numbers inform the memory budget, not the choice.
- No bundled Node. The CLI and MCP server stay a separate npm package (side spec §4, §9.1).

---

## 2. Context

### 2.1 What runs where

```mermaid
flowchart TB
  subgraph App["Purana desktop app (one Tauri process + OS web view processes)"]
    subgraph WV["System web view: one window, label 'main'"]
      UI["Main thread: @purana/ui (React)<br/>+ bridge (only code that calls invoke)"]
      W["Web Worker: @purana/core<br/>+ @purana/adapter-host"]
      UI <-- "CoreApi (postMessage)" --> W
      W <-- "shell calls (postMessage,<br/>bytes transferred)" --> UI
    end
    subgraph RS["Rust (apps/desktop)"]
      CMD["purana-desktop: Tauri commands<br/>(thin wrappers only)"]
      API["shell-api: DTOs, error codes,<br/>session state"]
      FS["world-fs: confinement,<br/>atomic writes, export grants"]
      DB["index-db: rusqlite handles,<br/>authorizer, interrupt"]
      WA["watch: notify watcher,<br/>rescan events"]
      AS["purana-asset:// scheme"]
      CMD --> API --> FS
      API --> DB
      API --> WA
      AS --> FS
    end
    UI -- "invoke (IPC), checked by capabilities" --> CMD
    WA -- "event purana://fs" --> UI
  end
  FS --> World[("World folder<br/>*.md, templates/, assets/,<br/>.purana/journal, trash, recovery")]
  DB --> Idx[(".purana/index.sqlite (WAL)")]
  AS --> World
  FS --> Exp[("Granted export folders")]
  CLI["purana CLI / MCP (npm package)<br/>@purana/cli + @purana/adapter-node<br/>node:sqlite (ADR 0001)"] --> World
  CLI -. "read-only" .-> Idx
```

### 2.2 What this spec touches

| Area | Change |
|---|---|
| `apps/desktop` | New: the Tauri app (`src-tauri/`, Rust crates, `web/` bootstrap). Replaces the Electron main/preload/utility host of M1 §2.2. |
| `packages/adapter-host` | New, pure TypeScript: implements `FileStore`, `Watcher`, `Database` over a message transport. Generalised from `spikes/tauri-shell/web/src/adapter-host/`. |
| `packages/core` | One interface change: `FsEvent` gains `rescan` (D-7). `DbConnection.runMany` already exists (`packages/core/src/adapters.ts`). |
| `packages/adapter-node` | Drops the Electron-only `ELECTRON_RUN_AS_NODE` path (D-9). Otherwise unchanged. |
| `packages/ui` | No change in this spec. The workbench and browser-level tests run without Tauri (D-14). |
| M1 spec | Superseded in part: §2.1 process model, the Electron security settings in §2.1, the `apps/desktop` row of §2.2, the "SQLite selection" and "Watcher" paragraphs of §2.3, §12.1 bundled CLI path, §15.4, the Playwright/IME line in §17, and the "without building Electron" wording in §18.2 items 6 and 8. |
| ADR 0001 | Still governs `adapter-node`. Its "Constraints" paragraph (Electron utility-process spawner) is obsolete. Desktop SQLite is recorded in a new ADR (D-4). |
| CI | New Rust jobs on macOS, Windows and Linux (D-12). The JS jobs keep working without Rust. |

---

## 3. Runtime sequence

### 3.1 Opening a world

```mermaid
sequenceDiagram
  participant U as User
  participant UI as UI (main thread)
  participant R as Rust (shell-api)
  participant C as Core (worker)
  U->>UI: "Open world…"
  UI->>R: invoke world_pick()
  R->>R: native folder dialog (Rust side)
  R->>R: canonicalise root, refuse unsafe roots, set WorldScope
  R-->>UI: { worldId, displayName }
  UI->>C: CoreApi.openWorld(worldId)
  C->>R: db_open_index(readwrite) via bridge
  R-->>C: handle (authorizer installed, WAL)
  C->>R: fs_list("") / fs_read(…) (batched)
  C->>R: db_run_many(…) chunked
  C->>R: watch_start()
  R-->>UI: event purana://fs (forwarded to worker)
  C-->>UI: world state (CoreApi events)
```

The web view never sends an absolute path. `world_pick` returns an opaque `worldId`; "recent worlds" are stored and reopened by id in the app's own config directory, outside any world (D-2).

### 3.2 Saving an edit (the main path)

```mermaid
sequenceDiagram
  participant U as User
  participant UI as UI (main thread)
  participant C as Core (worker)
  participant B as Bridge (main thread)
  participant R as Rust (world-fs, index-db)
  participant D as Disk
  U->>UI: edits the body of "Maren Vos"
  UI->>C: CoreApi.applyEdit(entryId, blocks, baseSha256)
  C->>C: build ChangeSet, journal entry (pending)
  C->>B: fs_write_atomic(".purana/journal/<ulid>.json", bytes)
  B->>R: invoke (raw body, path header)
  R->>D: create_new temp, write, fsync, rename, fsync dir
  R-->>C: ok
  C->>B: fs_write_atomic("People/Maren Vos.md", bytes)
  B->>R: invoke
  R->>D: temp, fsync, rename, fsync dir
  R-->>C: ok
  C->>C: record path → sha256 in self-write map
  C->>B: db_run_many(…) (index update, chunked)
  B->>R: invoke
  R-->>C: { changes }
  C->>B: fs_write_atomic(journal, committed)
  R-->>UI: event purana://fs change "People/Maren Vos.md"
  UI->>C: forward event
  C->>C: hash matches self-write map → ignore
  C-->>UI: saved (CoreApi event)
```

Everything that decides anything (journal, conflict check, self-write suppression, index update) stays in core, as in M1 §7. Rust supplies only primitives with fixed, tested semantics.

---

## 4. Lifecycle

The Rust side holds one world session per app process.

```mermaid
stateDiagram-v2
  [*] --> NoWorld
  NoWorld --> Opening: world_pick / world_reopen(id)
  Opening --> Open: root canonicalised and accepted,<br/>scope set
  Opening --> NoWorld: dialog cancelled or root refused
  Open --> Open: export_grant (dialog), watcher rescan
  Open --> Closing: world_close / world_pick / app exit
  Closing --> NoWorld: interrupt + close every SQLite handle,<br/>stop watcher, drop scope and grants
  NoWorld --> [*]
```

- In `NoWorld`, every file, database (except `:memory:`) and watcher command returns `no_world`.
- `Closing` interrupts running queries first (the spike's `Db::close` loop), so quitting during a long query is prompt (spike plan, Review Focus 4).
- Export grants belong to a world. They are stored by the shell in the app config directory, keyed by world id, and loaded on `Open`.

---

## 5. Decisions

Every decision lists options, a recommendation and its approval state. None is approved yet.

### D-1. Where does the core run, and what runs in Rust?

- **Options:**
  - **A. Core in a Web Worker inside the main web view** (the spike). Rust exposes generic, world-confined primitives (files, SQLite, watcher, dialogs, asset scheme). Proven by the spike: contract suite 14/14, rebuild 9.8 s, edit 70 ms on macOS (ADR 0002, Results). Trade-off: the UI thread and the core share one web view and one trust zone. The worker cannot call `invoke`, so the main thread forwards its calls (spike `web/src/bridge.ts`); any script on the main thread could call the same commands. The idle memory sits in WebContent (ADR 0002, "What the breakdown shows").
  - **B. Core in a second, hidden web view** with its own capability. The UI window gets only "send message to core"; the core window gets the file and SQLite commands. This restores the Electron split (renderer vs utility process). Trade-off: untested; one more WebContent process (more memory on macOS, not less); every UI↔core message is relayed through Rust; window lifecycle and crash handling to design; behaviour on WebKitGTK and WebView2 to verify.
  - **C. Core in a JavaScript runtime outside the web view** (a Node sidecar, or an embedded engine in Rust). Trade-off: a sidecar bundles Node, which the side spec ruled out (side spec §4, §9.1) and which undoes the installer win; an embedded engine is a large new dependency with no Web Worker/WebCrypto/WASM parity guarantees.
  - **D. Port the file- and index-touching parts of core to Rust.** Trade-off: breaks the side spec's non-goal ("rewriting the core") and the anti-goal of throwing away M1 Plan 1.
- **Choice (recommended): A**, with the trust boundary stated honestly and moved to the Rust command surface:
  - The **web view as a whole** (UI thread and worker) is one trust zone. The security boundary is the Rust command surface: what it accepts, and what it refuses.
  - That surface is world-confined (D-3), cannot choose its own root (D-2), cannot run writing SQL outside the index (D-5), and has no generic file, shell, network or process access (D-2).
  - What this gives up compared with M1 §2.1: under Electron, a compromised renderer could already call `CoreApi` commands that edit, delete and export world content, but it could not bypass the journal or read `.purana/export.key`. Under A it could, within the open world. It still cannot reach anything outside the world or a granted export folder. The extra exposure is therefore "the open world, without the journal", not "the user's disk".
  - Script injection stays the thing to prevent: strict CSP, no remote content, no raw HTML from user content (M1 §10.3 item 15 applies to the app's own rendering too), sanitised markdown rendering.
  - B stays the documented upgrade path if the maintainer wants the Electron-strength boundary back (Q-1). Nothing in A blocks it: `adapter-host` already talks to a transport, not to Tauri.
- **What runs in Rust:** confinement and file primitives (D-3, D-6), SQLite handles (D-4, D-5), the watcher (D-7), the `purana-asset://` scheme, native dialogs, world/export-grant persistence, navigation lock. Nothing that decides visibility, links, conflicts or projection.
- **Agreed by:** Jethro, 2026-12-03: A. B (a hidden core web view) stays the documented upgrade path.

### D-2. Renderer isolation under Tauri (the Tauri form of the renderer-isolation rule)

- **Options:**
  - **A. Tauri 2 capabilities, app commands only, one minimal capability per window.** Every app command is declared in `build.rs` (`AppManifest::commands`), so each needs an explicit `allow-<command>` permission (the spike already does this: `spikes/tauri-shell/src-tauri/build.rs`, `capabilities/default.json`). No plugin JavaScript permissions at all, apart from `core:event:allow-listen` / `allow-unlisten`.
  - **B. A plus Tauri's isolation pattern** (`app.security.pattern = "isolation"`), which routes every IPC message through a sandboxed iframe that can validate it. Trade-off: duplicates checks Rust already makes, adds per-call work on the indexing hot path (cost to verify), and the validator would be more JavaScript in the trust zone.
  - **C. Grant Tauri's official plugins** (`fs`, `dialog`, `sql`, `opener`) with scopes. Trade-off: the plugins' JavaScript APIs accept paths from the web view; scopes are glob patterns, not openat-style resolution; it contradicts ADR 0002's "no file-system or shell capabilities" outright.
- **Choice (recommended): A.** The concrete rules:
  1. **Permissions.** Capability files list only `allow-*` permissions for Purana's own commands plus `core:event:allow-listen` and `core:event:allow-unlisten`. Never `core:default` (it grants window, webview, path and app commands the UI does not need). Never any `fs:`, `shell:`, `http:`, `sql:`, `dialog:`, `opener:`, `process:`, `updater:` or `clipboard-manager:` permission.
  2. **Per window.** One capability file per window label, listing that label only. `app.security.capabilities` in `tauri.conf.json` names the enabled capability identifiers explicitly, so a stray file in `capabilities/` is not picked up (behaviour to verify; the config test in D-12 checks it either way). No `remote` URLs in any capability.
  3. **CSP.** At least: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' purana-asset: http://purana-asset.localhost; connect-src ipc: http://ipc.localhost; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'`. No `unsafe-eval`, no `unsafe-inline` in `script-src`. `dangerousDisableAssetCspModification` is never set. Whether the editor needs a hash for an injected `<style>` element is to verify during implementation; a hash is allowed, `unsafe-inline` is not.
  4. **`withGlobalTauri: false`.** The bridge imports `@tauri-apps/api` as a module; nothing is placed on `window`.
  5. **Navigation lock.** The window is built in Rust with an `on_navigation` handler that allows only the app's own origin, and new-window requests are denied (the exact Tauri 2 hook for new windows is to verify; the spike did not implement either, ADR 0002 MUSTs "Navigation lock").
  6. **External links** go through one command, `open_external(url)`: `https:` only, length-capped, and Rust shows a native confirmation with the full URL before handing it to the system browser. Reason: under D-1 A, an injected script could otherwise use "open link" as a channel to send world text off the machine. The CSP already blocks `fetch` to the network.
  7. **Paths never come from the web view as absolute paths.** World roots and export folders are chosen through native dialogs run by Rust (`world_pick`, `export_grant`). Recent worlds are reopened by id. A world root is refused if it is a file-system root, the user's home folder itself, the app's own config folder, anything inside the config folder, or any ancestor of it. An export folder is refused on the same list, plus the world-overlap rules in D-6 item 5.
  8. **Drag and drop of files is handled in Rust** (in M1 scope, Q-15). A Rust handler receives the window's drop event, and the web view never receives the dropped absolute paths (how to keep Tauri's built-in drop event, which carries paths, from reaching the web view: to verify). Rust checks each dropped item (a regular file, within the D-8 size cap, an allowed type), copies it into a staging folder `.purana/imports/<id>/` inside the world with the D-6 atomic-write primitives, and returns only an import id and the file names. Core then moves the files into place through the change API (M1 §7), as one journalled change. Dropped folders are refused in M1.
  9. **No devtools in release builds** (Tauri's default; the config test asserts the `devtools` feature is off in the release profile).
- **Agreed by:** Jethro, 2026-12-03: A, with drag and drop handled in Rust (item 8, Q-15).
- *Amended (Jethro, 2026-12-09): item 7 now also refuses a world root that is the config folder, inside it, or an ancestor of it, and applies the same list to export folders.*

### D-3. How are paths confined: Tauri scopes or Rust code?

- **Options:**
  - **A. Tauri's scope system** (`CommandScope` / fs-plugin-style glob scopes). Trade-off: scopes are static config or globs added at runtime; they do not do case-exact matching, symlink-race-free resolution, or Windows name hardening. The world root is chosen at runtime, so most of the scope would be dynamic anyway.
  - **B. Hand-written `WorldScope` (the spike), hardened.** Canonicalise the root; reject bad segments; canonicalise the deepest existing ancestor and require it to stay under the root. Trade-off: check-then-use race between the check and the open (ADR 0002 MUSTs, "check-then-use races").
  - **C. Directory-handle (openat-style) resolution.** Open the world root once as a directory handle and resolve every path relative to it without following symlinks out, for example with the `cap-std` crate (which uses `openat2` with `RESOLVE_BENEATH` on Linux where available, and per-segment no-follow resolution elsewhere; details to verify). Trade-off: a new dependency; its licence (believed to be `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT`, to verify) must pass cargo-deny; Windows behaviour must be checked against the contract suite.
- **Choice (recommended): capabilities decide *which commands*; Rust code decides *which paths*: B's validation layer on top of C's resolution.**
  - The lexical checks from the spike's `confine` stay (absolute paths, `\`, NUL, empty, `.` and `..` segments), plus Windows hardening (D-6) on every OS so worlds stay portable.
  - Opening, creating, renaming and removing go through a directory handle (C), so a symlink swapped in after the check cannot redirect the operation. If C cannot be adopted (licence or Windows issue), B is kept and each file is opened with no-follow flags and re-verified after open (`O_NOFOLLOW` on Unix; `FILE_FLAG_OPEN_REPARSE_POINT` on Windows, to verify), and the remaining race is documented.
  - **Walk-up only on `NotFound`.** Any other metadata error (`EACCES`, `ENOTDIR`, …) fails closed with `outside_world`. One exception: `stat` alone returns `None` when an ancestor is not a directory (`ENOTDIR`), matching `adapter-node` and the shared contract suite. `read` and every write still fail closed. The spike walks up on any error (`world.rs`, `while probe.symlink_metadata().is_err()`); that is the first MUST.
  - **Reserved paths.** File commands refuse `.purana/index.sqlite` and its `-wal`, `-shm` and `-journal` files. Only `index-db` opens them.
  - This also answers the side spec's §5 reason 2 ("confined by configuration"): command access is configuration; path confinement is code, tested by proptest (D-12).
- **Agreed by:** Jethro, 2026-12-03: as recommended, using `cap-std` (Q-4).
- *Amended (Jethro, 2026-12-09): `stat` returns `None` on `ENOTDIR`; `read` and every write still fail closed.*

### D-4. Which SQLite engine does the desktop app use, and what happens to ADR 0001?

- **Options:**
  - **A. `rusqlite` with the `bundled` feature in Rust** (the spike). Proven in the spike: FTS5 `unicode61` and `trigram`, JSON1, WAL, read-only handles, interrupt-based timeout, `max_rows`, atomic `run_many`, close-during-query (`spikes/tauri-shell/src-tauri/src/db.rs` tests, mirroring ADR 0001's checks). Builds SQLite from C, so building the app needs a C compiler (Tauri's platform prerequisites already require one).
  - **B. The official SQLite WebAssembly build in the worker.** Trade-off: the index must live at `.purana/index.sqlite` in the world, where the CLI and MCP read it (M1 §12.1); WASM in a web view reaches that file only through a custom VFS over IPC, which is slower than A. It also moves the database's memory into WebContent, the process that failed the memory gate.
  - **C. Tauri's SQL plugin.** Trade-off: exposes SQL to JavaScript through plugin permissions, is not confined to the index path, and has no authorizer or interrupt contract that we control.
- **Choice (recommended): A.**
  - **ADR 0001** keeps governing `adapter-node` (`node:sqlite`, read-only queries in a forked child that is killed on timeout). That still serves the CLI, MCP, tests and the bench. Its "Constraints" paragraph about an Electron `utilityProcess` spawner is superseded.
  - A new **ADR 0003, "SQLite engine in the desktop shell: rusqlite (bundled)"** records the engine, the bundled SQLite version, the passing checks per OS, and the authorizer (D-5). (Alternative: amend ADR 0001; see Q-11.)
  - **Two engines, one file.** The app writes `.purana/index.sqlite` with rusqlite's bundled SQLite; the CLI and MCP may read it with `node:sqlite`. Both are SQLite 3, and the index is derived, so a mismatch is never data loss. The rule: the index records `schema_version` (M1 §6.2 `meta`); both engines run the same index test suite; the minimum SQLite version for both is the higher of what FTS5 `trigram` needs and what CI tests. A reader that cannot use the file rebuilds in memory, as M1 §12.1 already says for MCP.
  - **Query timeouts** use `sqlite3_interrupt` through rusqlite's `InterruptHandle` (spike). The ADR 0001 child-process design is not needed in the app.
- **Agreed by:** Jethro, 2026-12-03: A (rusqlite, bundled), recorded in a new ADR 0003 (Q-11).

### D-5. How do "SQL is read-only for everyone" and "the index is derived" hold with SQL arriving from the web view?

- **Options:**
  - **A. Generic `db_*` commands, as in the spike.** Trade-off: as written, `db_open` opens or creates any SQLite file in the world and `ATTACH DATABASE` / `VACUUM INTO` reach files anywhere the user can write (ADR 0002, "Other findings"). Not acceptable.
  - **B. A hardened generic surface.** Same command shape, plus: fixed open targets, an authorizer on every handle, read-only enforcement in the engine, and limits.
  - **C. A statement allowlist for the writer.** Core exports the exact SQL text of every index-writer statement; Rust accepts only those on the read-write handle. Trade-off: a generated list to keep in sync with core; stronger, but more moving parts than M1 needs.
- **Choice (recommended): B for M1; C noted as a later hardening.**
  1. **Open targets.** `db_open_index(mode)` opens only `<world>/.purana/index.sqlite`. `db_open_memory()` opens an in-memory database (used for the projected database of "View as player" and export, M1 §10.2 step 6). There is no command that takes a database path. Before every open, and again right after setup, Rust refuses a symlink, a Windows reparse point or a link count above 1 on `.purana`, `index.sqlite`, `-wal`, `-shm` and `-journal`. The window between the check and the open is not closed by this; it is recorded in ADR 0003. If the Windows check shows it is needed, OneDrive cloud-file reparse tags are allowed; junctions and symlinks are always refused.
  2. **One writer.** At most one read-write index handle per world session; a second `db_open_index("readwrite")` returns `db.writer_busy`. Read-only handles open with `SQLITE_OPEN_READ_ONLY` and also set `PRAGMA query_only = ON`.
  3. **Authorizer on every handle** (rusqlite's authorizer hook): deny `SQLITE_ATTACH` and `SQLITE_DETACH`; deny every `SQLITE_PRAGMA` not on an allowlist (the PRAGMAs core actually uses, listed during implementation; for example `journal_mode`, `user_version` read, `foreign_keys`); deny `SQLITE_FUNCTION` calls to `load_extension` and other functions not on an allowlist. The function allowlist is SQLite's built-in functions minus those that load code or touch files, so hand-written query blocks keep working; a test forces a decision on every function a new SQLite version adds. Set `SQLITE_LIMIT_ATTACHED = 0`. Set `SQLITE_DBCONFIG_DEFENSIVE` and `trusted_schema = OFF`, so a tampered index file cannot run unexpected schema code. **`VACUUM INTO` must be denied by test.** Which authorizer action it raises is to verify; if no action covers it, Rust rejects statements whose parsed text starts with `VACUUM` before preparing them.
  4. **Read-only handles** additionally deny every write action in the authorizer (insert, update, delete, create, drop, alter), and every transaction operation (`BEGIN`, `SAVEPOINT`, `COMMIT`, `ROLLBACK`, `RELEASE`), as a second layer under the open flag. The one exception is a deferred `BEGIN`, and only if the implementation shows core needs it on a read-only handle.
  5. **Limits.** `timeout_ms` and `max_rows` as in M1 §12.3; results also capped by bytes (1 MB for query blocks, matching M1 §12.3).
  6. **Integers above 2^53** (ADR 0002 MUSTs). Rust returns an error `db.integer_out_of_range` for any result value outside ±(2^53 − 1), instead of a silently rounded number. The index schema never stores such values (offsets, sizes, mtimes), so only hand-written query blocks can hit it, and they get a clear error. Alternative: return such values as strings (Q-6).
  7. **Derived.** Nothing new is stored in the index. If the file is missing, corrupt or the wrong version, core rebuilds it (M1 §14); Rust deletes and recreates it only on core's explicit `db_reset_index` call, which is confined to the reserved index paths. `reset_index` lives in `index-db` and deletes through a no-follow folder handle. It removes any non-directory entry at those names (a hard link or a symlink too, never their targets), and it refuses a directory entry, or a link at `.purana`.
- *Amended (Jethro, 2026-12-09): item 1 adds the link, reparse-point and link-count checks, before every open and after setup, and allows OneDrive cloud-file reparse tags if the Windows check shows it is needed. Item 3 names the function allowlist rule, with a test that forces a decision on new functions. Item 4 denies every transaction operation on read-only handles, with one possible exception for a deferred `BEGIN`. Item 7 says where `reset_index` lives and what it removes and refuses.*
- **Agreed by:** Jethro, 2026-12-03: B for M1; C later.

### D-6. Atomic writes, the change module and export writes on the Rust side

- **Options:**
  - **A. Keep the spike's `write_atomic`, fix the MUSTs.**
  - **B. Move the journal and transaction logic into Rust.** Trade-off: duplicates core's change API (M1 §7.5) in a second language; core must stay the single place that decides.
- **Choice (recommended): A.** Core's change API (M1 §7) stays the only writer of world files; Rust provides the primitives, all inside one `change` module of the `world-fs` crate (the only module allowed to write, D-12):
  1. **Atomic write:** create `<dir>/.<name>.purana-tmp-<random>` with create-new semantics (never opens an existing entry), write, `fsync` the file, rename over the target, `fsync` the directory where the OS supports it (not Windows, as in the spike and `adapter-node`). Line endings and BOM are core's concern (M1 §7.2).
  2. **Temp clean-up only after a successful create.** If the create fails (for example, the name already exists), nothing is removed. The spike removes the temp path on any failure, which could delete a pre-existing entry with that name (ADR 0002 MUSTs).
  3. **Hard links.** Writes replace the directory entry by rename, so they never write through a hard link. Removes unlink only the name. Reads of a file with more than one link are allowed; core reports a warning problem (`file.hard-linked`) so the user knows. (Q-12.)
  4. **Windows path hardening, applied on every OS for new names** (write targets, rename targets, `mkdirp`): reject `:` (alternate data streams), a trailing `.` or space in any segment, reserved device names with or without an extension (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, case-insensitive; the superscript-digit variants are to verify), and characters Windows forbids (`<>"|?*`, control characters). On Windows the same check applies to every path. On macOS and Linux, an existing file with such a name can still be listed, read and renamed away, and core reports `file.unportable-name`. Reason: a world must stay readable when it moves between machines.
  5. **Export writes.** `export_grant(target)` runs a native folder picker and refuses a folder that does not exist, that is the world root, inside it, or an ancestor of it (ADR 0002 MUSTs), or that is a file-system root, the user's home folder itself, the app's config folder, anything inside it, or any ancestor of it. Grants are stored per world in the app config directory. Writing an export uses `export_begin(target) → staging`, `export_write(staging, rel, bytes)`, `export_commit(staging)` (rename the staging folder into place, keep the old output until the rename succeeds) and `export_abort(staging)`. The output is a fixed folder named `Purana export` inside the granted folder; the name never comes from the web view. `export_begin` writes a `.purana-export` marker into staging. `export_commit` replaces an existing `Purana export` folder only if it holds that marker; otherwise it refuses with `export.grant_refused`. This is M1 §10.5 step 3 ("a failed export never leaves a half-written site"), confined to the granted folder.
  6. **Errors are typed** (D-11). `fs.not_found` is the only error core treats as "missing"; everything else surfaces as a write failure (M1 §14 "Write failure").
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (Jethro, 2026-12-09): item 5 refuses more grant targets (file-system root, home folder, config folder, inside it, ancestors of it), fixes the output folder name to `Purana export`, and replaces an old output only if it holds the `.purana-export` marker.*

### D-7. Watcher

- **Options:**
  - **A. The spike's `notify` watcher, with the ADR 0002 MUSTs.**
  - **B. Polling only.** Trade-off: simple and portable, but slow to notice edits and costly on a 10 000-file world.
- **Choice (recommended): A**, with these rules:
  1. **Rescan on directory events.** Moving a folder into or out of the world produces one directory event and no per-file events. On any directory create, remove or rename, Rust emits `{ type: "rescan", path: <dir> }`. Core reconciles that subtree against the index (files on disk but not indexed → add; indexed but missing → unlink; others → size/mtime/hash check). This needs one core interface change: `FsEvent` gains `rescan`. `adapter-node` (chokidar) may emit it too, for example on watcher errors.
  2. **Existence check on Create and Modify.** Before emitting `add` or `change`, Rust checks the path still exists and is a regular file (not a directory, not a symlink that leaves the world); otherwise it emits `unlink` or nothing.
  3. **Overflow and errors** (a dropped-events signal from the back end, or a watcher error) emit `{ type: "rescan", path: "" }`: a full incremental rescan (M1 §14 "Watcher overflow or error").
  4. **Paths** are world-relative POSIX; any path with a dot-segment (`.purana/`, `.obsidian/`, temp files) is dropped; paths outside the root are dropped (spike `watch.rs`, `relative`).
  5. **No meaning in the watcher.** Self-write suppression stays in core by content hash (M1 §7.3). Rust does not debounce away events; it may coalesce identical consecutive events for the same path within one batch.
  6. **Burst test.** 200 files written in under a second are each reported at least once within 3 s (spike plan, Review Focus 5), on all three OSes.
- **Agreed by:** Jethro, 2026-12-03: as recommended.

### D-8. IPC transport and payload limits

- **Options:**
  - **A. Spike transport:** worker → main thread by `postMessage` (bytes transferred, not copied), main thread → Rust by `invoke`; file bytes as raw request/response bodies (no base64); everything else as JSON.
  - **B. A custom URI scheme reached by `fetch` from the worker**, skipping the main-thread hop. Trade-off: whether a worker can reach the IPC or a custom scheme without the main thread's injected setup is to verify; it would not change the trust zone (D-1).
- **Choice (recommended): A, with bounded payloads.**
  1. **Chunk `runMany`.** `adapter-host` splits row batches so each JSON payload stays under a fixed size (initial value 1 MiB, to tune by measurement). Rust rejects JSON command bodies over a hard cap (initial value 8 MiB) with `ipc.payload_too_large`. Reason: ADR 0002 suspects unchunked 10 000-row payloads, copied several times inside WebContent, as a main cause of the idle memory; this is also an ADR 0002 MUST.
  2. **Buffer the `entries` insert** like the other tables (ADR 0002, Results: "Buffering `entries` as well is an easy speed-up").
  3. **Raw file bodies** have their own cap (initial value 256 MiB per file, Q-2) so a mistaken read of a huge file fails cleanly.
  4. **`randomBytes`** in the worker's `Platform` calls `crypto.getRandomValues` in chunks of at most 65 536 bytes (ADR 0002 MUSTs).
  5. **`FileStore.list` order** is defined in the contract as **UTF-16 code-unit order**, which is what JavaScript's default sort produces. Rust sorts by comparing `encode_utf16()` sequences. UTF-8 byte order differs for names with characters outside the Basic Multilingual Plane (ADR 0002 MUSTs). The shared contract suite gets a test with such a name. (Q-5.)
  6. **One queue per database handle** in `adapter-host`, as in the spike; Rust also serialises per handle with a mutex.
- **Agreed by:** Jethro, 2026-12-03: as recommended. Caps are initial values (Q-2); list order is UTF-16 (Q-5).

### D-9. `packages/adapter-node` and its Electron-only child-process path

- **Options:**
  - **A. Keep `adapter-node` as is.** Trade-off: `packages/adapter-node/src/database.ts` sets `ELECTRON_RUN_AS_NODE: '1'` and its comment explains Electron; both now mislead, and the variable has no effect under plain Node.
  - **B. Keep `adapter-node` for the CLI, MCP, tests and bench; remove the Electron path.** Drop `ELECTRON_RUN_AS_NODE` from the `fork` environment and the Electron wording from the comment. Keep `execPath: process.execPath` (plain Node) and the kill-on-timeout child design from ADR 0001.
  - **C. Retire `adapter-node`.** Trade-off: the CLI and MCP need Node adapters (side spec §4, "decided by the maintainer").
- **Choice (recommended): B.** It is a small, separate change with its own test run (the ADR 0001 checks still pass in plain Node). Core's import lint gains `@tauri-apps/*` next to Node built-ins and Electron, so core can never import Tauri.
- **Agreed by:** Jethro, 2026-12-03: as recommended.

### D-10. Repo and crate layout

- **Options for the Cargo workspace location:**
  - **A. Under `apps/desktop/`** (`apps/desktop/Cargo.toml`). Keeps Rust out of the way of TypeScript-only contributors. `cargo` commands run from `apps/desktop`.
  - **B. At the repo root** (`Cargo.toml`, `crates/`). Simpler `cargo` commands; mixes Rust into the root that JavaScript contributors see first.
- **Options for crate structure:**
  - **One crate** (the spike). Trade-off: nothing stops command wrappers from growing logic, or a module from writing files.
  - **Layered crates** (reference pattern: one transport-agnostic API crate that Tauri commands only wrap; lower crates cannot depend on it or on Tauri).
- **Choice (recommended): A, layered.**

```
apps/desktop/
  Cargo.toml                 workspace: members, [workspace.lints], shared versions
  clippy.toml                disallowed-methods with reasons; allow-unwrap/expect-in-tests
  deny.toml                  licences, bans, advisories, sources
  package.json               tauri CLI scripts; not part of `pnpm test`
  src-tauri/                 crate purana-desktop: builder, #[tauri::command] wrappers,
                             asset scheme, navigation lock, capabilities/, tauri.conf.json
  crates/
    shell-api/               session state, DTOs, ShellError + codes; calls the crates below
    world-fs/                WorldScope, path validation, read/list/stat;
                             change.rs (the only writer); export grants and staging
    index-db/                rusqlite handles, authorizer, interrupt, limits
    watch/                   notify → FsEvent / rescan
  web/                       index.html, main.tsx (bridge + UI mount), worker.ts (core host)
packages/adapter-host/       pure TS: FileStore, Watcher, Database over a Transport;
                             src/generated/ (bindings from shell-api, D-11)
```

  - Dependency rules: `world-fs`, `index-db` and `watch` do not depend on `tauri` or on `shell-api`; `shell-api` does not depend on `tauri`; only `purana-desktop` does. cargo-deny's `bans` enforces this (only `purana-desktop` may wrap `tauri`; exact `wrappers` syntax to verify).
  - Command wrappers contain no logic: parse arguments, call `shell-api`, map the result. The test-only commands (D-15) live behind a Cargo feature in `purana-desktop`.
  - `packages/adapter-host` replaces the spike's `web/src/adapter-host/`. It depends on `@purana/core` types and its own generated bindings, not on `@tauri-apps/api`; only `apps/desktop/web` imports `@tauri-apps/api`.
  - The root `pnpm test` does not build Rust. `pnpm desktop:check` (new) runs the Rust checks for contributors who have Rust.
- **Agreed by:** Jethro, 2026-12-03: A, layered, under `apps/desktop/` (Q-7).

### D-11. The TypeScript/Rust contract: generated bindings, typed errors, parity check

- **Options:**
  - **A. Hand-written types on both sides** (the spike). Trade-off: drift is found only at runtime.
  - **B. `ts-rs`:** derive TypeScript types from Rust DTOs and the error enum; command names and argument shapes come from one Rust table that is also exported. Stable, MIT-licensed (to verify at adoption).
  - **C. `tauri-specta`:** generates typed command wrappers as well as types. Trade-off: its Tauri 2 line has been pre-release for a long time (current status to verify); generated wrappers import `@tauri-apps/api`, which `adapter-host` must not.
- **Choice (recommended): B.**
  - Generated file: `packages/adapter-host/src/generated/shell.ts`, committed.
  - **Parity check in CI:** regenerate, then `git diff --exit-code`. A second test asserts that the command table, the `build.rs` command list and the capability permissions name exactly the same commands.
  - **Typed error codes.** `ShellError` serialises as `{ code, … }` with stable dotted strings in the style of M1 §14's problem codes: `fs.not_found`, `fs.outside_world`, `fs.unportable_name`, `fs.reserved_path`, `world.none_open`, `world.root_refused`, `db.writer_busy`, `db.denied`, `db.sql`, `db.query_timeout`, `db.integer_out_of_range`, `db.unknown_handle`, `ipc.payload_too_large`, `export.not_granted`, `export.grant_refused`, `io.other`. `adapter-host` maps codes to core's error types (`FileNotFoundError`, `QueryTimeoutError`) by code, never by message text. Messages never contain absolute paths outside the world.
- **Agreed by:** Jethro, 2026-12-03: B, with `ts-rs` (Q-8).
- *Amended (Jethro, 2026-12-09): added `db.sql` for an ordinary SQL error (a syntax error, a constraint failure). The export codes `export.not_granted` and `export.grant_refused` are defined in `world-fs`.*

### D-12. Deterministic checks for the Rust side

- **Options:** rely on review (A), or encode the rules as checks (B).
- **Choice (recommended): B.** All run in CI on macOS, Windows and Linux and fail the build:
  1. **Workspace `[lints]` table** in `apps/desktop/Cargo.toml`, inherited by every crate (`[lints] workspace = true`):
     ```toml
     [workspace.lints.rust]
     unsafe_code = "forbid"   # fall back to "deny" in purana-desktop only if Tauri macros need it (to verify)
     [workspace.lints.clippy]
     all = { level = "deny", priority = -1 }
     unwrap_used = "deny"
     expect_used = "deny"
     panic = "deny"
     todo = "deny"
     unimplemented = "deny"
     dbg_macro = "deny"
     print_stdout = "deny"
     print_stderr = "deny"
     await_holding_lock = "deny"
     ```
     `clippy.toml` sets `allow-unwrap-in-tests` and `allow-expect-in-tests`. A justified exception uses `#[expect(lint, reason = "…")]`, which itself fails when no longer needed.
  2. **clippy `disallowed-methods`, each with a reason**, for example:
     - `std::fs::write`, `std::fs::File::create`, `std::fs::File::create_new`, `std::fs::OpenOptions::open`, `std::fs::rename`, `std::fs::remove_file`, `std::fs::remove_dir`, `std::fs::remove_dir_all`, `std::fs::create_dir_all`, `std::fs::copy`, `std::fs::hard_link`: "World writes go through world_fs::change (atomic, confined)."
     - `std::fs::read`, `std::fs::read_dir`, `std::fs::canonicalize`, `std::fs::metadata`: "Reads go through WorldScope."
     - `rusqlite::Connection::open`, `open_with_flags`, `open_in_memory`: "Use index_db::open_*, which installs the authorizer."
     - `std::process::Command::new`: "The shell starts no processes."
     - `std::env::var`, `std::env::var_os`: "No environment-driven behaviour in production code."
     The allowed exceptions are: a module-level `#![allow(clippy::disallowed_methods)]` in exactly `world-fs/src/change.rs`, `world-fs/src/read.rs` and the config-store module; an item-level `#[allow(clippy::disallowed_methods, reason = "…")]` on named functions in `world-fs/src/scope.rs` and `index-db/src/open.rs`, each with an enumerated set of calls it may make (a module-level allow in those files is refused); and test code (files under `tests/` and `#[cfg(test)]` items). A small script fails CI if that allow appears anywhere else, or if a permitted function calls anything outside its set.
  3. **cargo-deny** (`deny.toml`): licences mirror `scripts/check-licenses.mjs`, with the additions the spike needed and documented (`Unicode-3.0`, `Zlib`, the `target-lexicon` exception in `spikes/tauri-shell/src-tauri/deny.toml`); `bans` denies `tauri-plugin-fs`, `tauri-plugin-shell`, `tauri-plugin-sql`, `tauri-plugin-http` and `tauri-plugin-process`, and restricts `tauri` to `purana-desktop`; `advisories` fails on RustSec advisories, and an `ignore` entry is allowed only with a reason, the dependency path that brings it in and a review date; `sources` allows crates.io only.
  4. **Capability and CSP config test** (a Rust integration test that parses `tauri.conf.json` and `capabilities/*.json`): only `allow-<own command>` and the two event permissions; no forbidden prefix from D-2; each capability names exactly one window; no `remote`; `withGlobalTauri == false`; `dragDropEnabled == false`; CSP contains every directive in D-2 and no `unsafe-eval` and no `unsafe-inline` in `script-src`; `dangerousDisableAssetCspModification` absent; the release config enables no test capability.
  5. **proptest for confinement:** for arbitrary segment lists (including `..`, `.`, empty, NUL, `\`, `:`, device names, trailing dots and spaces, Unicode look-alikes, percent-encoding), `resolve` either errors or returns a path whose canonical form is under the root; on Unix, for random trees with symlinks (inside, outside, chains, loops, dangling), no successful read or write touches a file outside the root. The adversarial cases from ADR 0002 ("Other findings") become fixed regression tests.
  6. **`cargo fmt --check`**, **`cargo clippy --workspace --all-targets --all-features -- -D warnings`**, and `cargo test` (or `cargo nextest run`) for every crate.
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (Jethro, 2026-12-09): item 2 adds `scope.rs` and `open.rs` as item-level allow locations and the test-code rule; item 3 allows an advisory ignore only with a reason, dependency path and review date.*

### D-13. Memory: what M1 promises after the failed gate

The facts (ADR 0002, "Results: macOS"): the spike **failed** the idle-memory gate on macOS: 231.9 MB (median launch, `phys_footprint`) against a 64.5 MB limit; Electron measured 128.9 MB. Tauri's launches ranged from 163.9 to 251.0 MB. The Rust process is about 53 MB; the gap is WebKit's WebContent process. Tauri's non-WebContent processes alone exceed 64.5 MB, so the 0.5x gate cannot be met on macOS whatever the core does ("The macOS floor"). Peak working memory was not measured. Windows and Linux were not measured. The maintainer accepted Tauri anyway (ADR 0002, "Decision").

- **Options:**
  - **A. No memory target.** Trade-off: regressions go unnoticed.
  - **B. A comparative gate against Electron.** Trade-off: the Electron baseline is gone; a ratio to a shell we do not ship is not useful.
  - **C. An absolute per-OS budget used as a regression bar,** set from re-measured numbers.
- **Choice (recommended): C, in four steps.**
  1. **Fix the harness** before any new number counts (ADR 0002, "Next measurements"): attribute WebKit helper processes by responsible pid, not by start time; make `comparable` check architecture and build mode; capture **peak working memory during the rebuild**, not only idle.
  2. **Apply the cheap fixes and re-measure on macOS:** chunked `runMany` and buffered `entries` (D-8). Report idle and peak with before values (231.9 MB idle median). Whether this helps is a hypothesis (ADR 0002 calls it one), not a promise.
  3. **Measure Windows (private working set) and Linux (PSS)** with the `spike-shell` workflow or its successor, once the repo has a CI remote.
  4. **Set the budget** per OS at the re-measured idle median plus headroom (Q-2), for the 10 000-entry synthetic world, and run it as a scheduled CI job that fails above budget plus 10 %. Until step 4, a **provisional macOS idle ceiling of 251 MB** applies: the worst measured launch, a "do not get worse" bar derived from measured values, not a target.
  - The release notes for M1 state the macOS idle figure plainly, measured not projected.
- **Agreed by:** Jethro, 2026-12-03: C. Budget = re-measured idle median + 15 %, blocking releases only (Q-2).

### D-14. End-to-end testing: what replaces M1 §15.4 "Playwright (Electron)"

The constraint: Playwright cannot drive a Tauri window. The official `tauri-driver` WebDriver server supports **Windows and Linux only, not macOS** (side spec §6). On macOS, third-party options exist, such as an embedded WebDriver server compiled into a test build of the app and driven by WebdriverIO; its maturity and maintenance are to verify.

- **Options:**
  - **A. Real-app tests on all three OSes:** `tauri-driver` on Windows and Linux, an embedded driver on macOS. Trade-off: the macOS path is unverified, third-party, and puts a WebDriver server into a build of the app; that build must never ship (D-15).
  - **B. Layered:** full flows in a browser page; real-app smoke tests with `tauri-driver` on Linux and Windows CI; the real Rust exercised headless on all three OSes; macOS real-app coverage by a manual checklist.
  - **C. Browser-only tests.** Trade-off: never exercises the real shell, bridge or capabilities.
- **Choice (recommended): B.**
  1. **Flows (the M1 §15.4 list)** run in Playwright against the UI served by Vite, with the core in a Web Worker using core's in-memory adapters, in **Playwright Chromium and Playwright WebKit** builds. Each flow runs an axe scan and finds elements by role and label (M1 §18.2 item 8). WebKit here is close to, but not the same as, macOS WKWebView and Linux WebKitGTK.
  2. **Real Rust, headless, all three OSes:** the spike's method (side spec §7, "Testing the shell"). A test build starts, runs the shared `FileStore`, `Watcher` and `Database` contract suites inside the worker against the real commands, writes a JSON result and exits non-zero on failure (Linux under `xvfb`). This proved itself in the spike (14/14).
  3. **Real-app smoke tests on Linux and Windows CI** with WebdriverIO and `tauri-driver`: launch, open a synthetic world, create an entry, edit and save, rename with link rewrite, undo, export with the confirmation dialog, and check that navigation to an external URL is blocked.
  4. **macOS:** a written manual checklist for each release candidate (the same smoke flows plus CJK IME input and right-to-left text, M1 §17), with screenshots attached to the release PR as evidence.
  5. **macOS embedded WebDriver evaluation** (Q-3): a time-boxed trial in M1 of a third-party embedded WebDriver on macOS, compiled only into a test build behind a Cargo feature (D-15) and never into a release build. If it proves reliable, the macOS smoke tests move from the manual checklist into CI.
  - Why B: it uses only tools that are verified to work today; it covers the risky part (the Rust surface) on all three OSes automatically; it does not put a WebDriver server into anything near a release build. A (embedded driver on macOS) can be added later without changing B (Q-3).
- **Agreed by:** Jethro, 2026-12-03: B, plus the macOS driver evaluation (item 5, Q-3).

### D-15. Spike-only and test-only code in production builds

- **Options:** separate test binary (A); Cargo feature in the same crate, plus a release check (B).
- **Choice (recommended): B.**
  - The spike's `spike_exit`, `spike_report`, `spike_reset_temp_world`, `spike_config` and the `PURANA_SPIKE_WORLD` variable are not carried over (ADR 0002 MUSTs). Their test equivalents live behind a Cargo feature (`contract-run`), are registered only when that feature is on, and are granted by a capability file that only the test config (`tauri.test.conf.json`, merged with `--config`) enables.
  - CI builds the release app without features and checks that the generated ACL and the binary's command table contain no test command.
- **Agreed by:** Jethro, 2026-12-03: as recommended.

---

## 6. Why it's safe

### 6.1 The one fact it's safe because of

**The web view can reach the disk and the database only through Purana's own Rust commands, and every one of them is confined to the open world (or a granted export folder) by a resolver that fails closed.** The capability config test (D-12 item 4) proves the web view holds no other permission. The proptest and adversarial regression tests (D-12 item 5) prove the resolver never returns or touches a path outside the root. The SQL authorizer tests (D-5) prove no SQL reaches another file.

### 6.2 Blast radius

- **Files users already have:** unchanged format. Write semantics are the same contract as `adapter-node`, proven by the shared suites. New: names that are not portable to Windows are refused for new files (D-6), and existing ones raise a problem instead of being silently skipped.
- **The index:** same schema. A different SQLite build writes it (rusqlite's bundled SQLite instead of Node's). It is derived; any reader that cannot use it rebuilds (D-4).
- **Core:** one interface change (`FsEvent` `rescan`, D-7). The contract suites gain: list order (D-8), rescan reconciliation (D-7).
- **`adapter-node`:** one environment variable removed (D-9). CLI and MCP behaviour unchanged.
- **Exports:** written through staging and a grant, same output (M1 §10.5). The canary leak suite runs unchanged on the export output.
- **Other docs:** the M1 spec sections listed in §2.2, ADR 0001's "Constraints" paragraph, the roadmap line that still says the first task is a spike confirming `node:sqlite` inside Electron, and the architecture rules list (§7) need follow-up edits after approval.
- **What a text search won't find:** the trust-zone change in D-1 (the UI thread can now call file commands directly); the worker → main thread → Rust hop (two copies of every payload); WebKit and WebView2 behaviour differences in the editor (side spec §6); the memory profile (D-13).
- **Other repos and plugins:** none yet. The M4 plugin sandbox will build on the same per-window capability model.

### 6.3 ADR 0002 MUSTs: where each is met

| # | MUST (ADR 0002, "If a migration is ever planned: MUSTs") | Where | Proving test |
|---|---|---|---|
| 1 | Confinement walk-up only on `NotFound`; other errors fail closed | D-3 (`stat` returns `None` on `ENOTDIR`) | Unit: `EACCES` ancestor → `fs.outside_world` on every operation; `ENOTDIR` ancestor → `fs.outside_world` for `read` and writes, `None` for `stat` |
| 2 | Temp file cleaned up only after a successful create | D-6 item 2 | Unit: pre-existing entry with the temp name survives a failed write |
| 3 | Refuse export grants overlapping the world, and non-existent folders | D-6 item 5 | Unit: root, ancestor, child, missing folder, file-system root, home folder, config folder (and inside and above it), old output without the `.purana-export` marker → `export.grant_refused` |
| 4 | Windows path hardening (`:`, trailing dot/space, device names) | D-6 item 4 | Unit + proptest; contract suite on Windows CI |
| 5 | Check-then-use races (symlink swap, hard links) | D-3, D-6 item 3 | Unit: swap a directory for a symlink between check and open; hard-link write leaves the other link's content unchanged |
| 6 | Asset scheme refuses dot-segments; SVG gets `Content-Security-Policy: sandbox` | D-3; asset scheme rules below this table | Unit: `.purana/index.sqlite`, `.obsidian/x` → 404; SVG response headers |
| 7 | Spike-only commands absent from production builds | D-15 | CI release-build ACL check |
| 8 | SQL authorizer; `SQLITE_LIMIT_ATTACHED = 0`; `db_open` limited to the index | D-5 | Unit: `ATTACH`, `DETACH`, `VACUUM INTO`, non-allowlisted PRAGMA, `load_extension` all denied on every handle kind |
| 9 | Bounded IPC payloads (chunk `runMany`) | D-8 items 1–3 | adapter-host unit: chunk sizes; Rust unit: oversize → `ipc.payload_too_large` |
| 10 | Chunked `randomBytes` | D-8 item 4 | Unit: `randomBytes(200_000)` succeeds |
| 11 | Watcher: rescan on directory events; existence checks on Create/Modify | D-7 | Unit + contract: folder move-in and move-out; create-then-delete burst |
| 12 | Navigation lock: block navigation and new windows | D-2 item 5 | Linux/Windows smoke test; macOS checklist |
| 13 | Policy for integers above 2^53 | D-5 item 6 | Unit: `SELECT 9007199254740993` → `db.integer_out_of_range` |
| 14 | UTF-8 vs UTF-16 order for `FileStore` list sorting | D-8 item 5 | Contract: non-BMP name sorts identically in Node and Rust |

**Asset scheme rules** (`purana-asset://`, from the spike's `asset.rs` plus MUST 6): GET only; decode, then confine through `WorldScope`; refuse any dot-segment; serve only image types from an allowlist; send `X-Content-Type-Options: nosniff` on every response and `Content-Security-Policy: sandbox` for SVG; every failure is an empty 404 with no path in the body.

---

## 7. Architecture rules

| Rule | How this design keeps it |
|---|---|
| **Pure core** | Core runs unchanged in a Web Worker. Its import lint adds `@tauri-apps/*` to the banned list (D-9). The one interface change (`rescan`) is pure TypeScript. |
| **Change API** | Core's change API is still the only thing that decides writes (M1 §7). World write primitives live in one module (`reset_index` in `index-db` is the one index exception, D-5 item 7), enforced by `disallowed-methods` (D-12). The web view can call the primitives directly (D-1 trade-off), so the TypeScript lint that already limits `FileStore` write methods to core's change module stays in force for `packages/ui` and `apps/desktop/web`. |
| **`project()` is the only exit** | Unchanged. Exports are written through staging into a granted folder, from a `ProjectedWorld` only. `open_external` (D-2) carries a URL the user confirms, never world content chosen by code. |
| **Fail-closed visibility** | Unchanged; it lives in core. |
| **Derived index** | Nothing new is stored in the index. `db_reset_index` rebuilds it. Two SQLite builds read one file safely because a reader that cannot use it rebuilds (D-4, D-5). |
| **ULID references** | Unchanged. World ids for recent worlds and export grants are new app-level ids stored outside any world. |
| **Files written only on real change** | Unchanged; core decides. The shell never writes a world file on its own (no metadata files, no thumbnails). |
| **No logic in the UI** | Unchanged. The main-thread bridge forwards messages and holds no decisions. |
| **Renderer isolation** | Restated for Tauri as D-2: no `fs:*`, `shell:*` or other plugin permissions; minimal per-window capabilities; all file, SQLite and watcher access through typed Rust commands; strict CSP; `withGlobalTauri` false; navigation and new windows blocked; paths chosen by native dialogs in Rust. **This rule's wording changes** from Electron settings to the D-2 list. |
| **No native Node modules** (M1 §2.2) | **Wording changes:** no native Node modules anywhere; native code only in the Rust crates under `apps/desktop`, never in `packages/*`. The TypeScript workspace still installs and tests without any C/C++ or Rust toolchain (G-10). Building the desktop app needs Rust and the platform C toolchain. |

The two wording changes take effect when this spec is approved; the documents that state these rules are updated in the same follow-up change.

---

## 8. Verification plan

- **Checks** (CI on macOS, Windows, Linux):
  - Existing: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`, `pnpm bench`. These must pass on a machine with no Rust toolchain.
  - New, Rust: `cargo fmt --check`; `cargo clippy --workspace --all-targets --all-features -- -D warnings`; `cargo test` (or `cargo nextest run`); `cargo deny check`; the `disallowed_methods` allow-location script; the capability/CSP config test; the release-build ACL check (D-15).
  - New, contract: bindings regeneration plus `git diff --exit-code`; command-table/`build.rs`/capability parity test (D-11).
- **Behaviour tests** (each maps to a goal):
  - G-1: the shared `FileStore`, `Watcher` and `Database` contract suites pass in the headless in-app run on all three OSes, and in `adapter-node`.
  - G-2: config test; smoke test that a navigation attempt and a `window.open` stay in the app; a test that `invoke` of a non-granted command (for example a core window command) is refused.
  - G-3: `world_pick` is the only way to set a root (no command accepts an absolute path, checked from the generated command table); refused roots (`/`, home, the config folder, inside or above it).
  - G-4: authorizer denial tests on read-write, read-only and in-memory handles; a second writer is refused; `.purana/index.sqlite` is refused by every file command and by the asset scheme.
  - G-5: atomic write under injected failure at every step (create, write, fsync, rename) leaves either the old or the new file and no temp file the shell did not create; symlink-swap and hard-link tests; proptest.
  - G-6: the 14 tests in §6.3.
  - Drag and drop (D-2 item 8): a test that the web view never receives a dropped absolute path (the drop reaches the UI only as an import id and file names); dropped files land in `.purana/imports/<id>/` and reach the world only through a journalled change-API change; a dropped folder, an oversize file and a disallowed type are each refused.
  - G-8: the measurement job (D-13) with idle and peak numbers per OS.
  - G-9: Playwright flows in Chromium and WebKit with axe; Linux and Windows smoke tests; macOS checklist.
  - Leak coverage: this spec adds no new way for content to leave the world. The canary leak suite (M1 §15.3) runs unchanged against exports written through the Rust staging commands, and against the "View as player" render backed by the in-memory projected database.
- **Evidence for reviewers:**
  - CI logs for all three OSes, including the contract-run JSON.
  - Measurement JSON and the compare table, idle and peak, with the before values from ADR 0002 (231.9 MB macOS idle median; 9.8 s rebuild; 70 ms edit; 4.1 MB installer).
  - The macOS manual checklist with screenshots, attached to the PR.
  - The ADR 0003 draft with the passing SQLite checks per OS.

---

## 9. Open questions

| # | Question | Who answers | Status |
|---|---|---|---|
| Q-1 | Accept the core-in-web-view trust model (D-1 A: the web view is one trust zone, the Rust surface is the boundary), or require a separate hidden core web view (D-1 B) before M1 ships? | Jethro | answered (Jethro, 2026-12-03): A: core in a Web Worker; B stays the upgrade path |
| Q-2 | Memory budget (D-13): headroom above the re-measured median, whether the budget blocks merges or only releases, and the provisional macOS ceiling of 251 MB. Also the initial payload caps in D-8 (1 MiB chunks, 8 MiB JSON, 256 MiB per file). | Jethro | answered (Jethro, 2026-12-03): Budget = re-measured idle median + 15 %, blocks releases only; provisional macOS idle ceiling 251 MB; D-8 caps accepted as initial values |
| Q-3 | Is a manual macOS checklist acceptable for M1 real-app coverage (D-14 B), or should an embedded WebDriver on macOS be evaluated now? | Jethro | answered (Jethro, 2026-12-03): B, plus a time-boxed macOS embedded WebDriver evaluation in M1 (D-14 item 5) |
| Q-4 | Adopt `cap-std` for openat-style resolution (D-3), subject to its licence passing cargo-deny and the contract suite passing on Windows? | Jethro | answered (Jethro, 2026-12-03): Yes, if its licence passes cargo-deny and the contract suite passes on Windows; otherwise hardened no-follow opens. Amended (Jethro, 2026-12-09): check `cap-std` on Windows before any confinement or change-primitive code is written (plan 1 Part B). A throwaway probe runs on the GitHub `windows-latest` runner and covers opening the root, no-follow opens through a junction and a directory symlink, rename and remove, `..` refusal and case-insensitive names. If any check fails, the confinement code uses hardened no-follow opens from the start and this row is updated. The contract suite on Windows still runs later |
| Q-5 | `FileStore.list` order: UTF-16 code-unit order (D-8 item 5), or Unicode code-point order (equal to UTF-8 byte order) with a custom comparator in core? | Jethro | answered (Jethro, 2026-12-03): UTF-16 code-unit order |
| Q-6 | Integers above 2^53 in query results: error (D-5 item 6) or return as strings? | Jethro | answered (Jethro, 2026-12-03): Error (`db.integer_out_of_range`) |
| Q-7 | Cargo workspace under `apps/desktop/` (D-10 A) or at the repo root? | Jethro | answered (Jethro, 2026-12-03): Under `apps/desktop/` |
| Q-8 | Bindings generator: `ts-rs` (D-11 B) or `tauri-specta`? | Jethro | answered (Jethro, 2026-12-03): `ts-rs` |
| Q-9 | Minimum OS versions: minimum WebKitGTK version (needs the Linux run; ADR 0002 "Not yet run"), minimum macOS version, Windows 10 support. | Jethro | answered (Jethro, 2026-12-03): Provisional floors from Tauri 2's baseline (to verify): macOS 10.15+, Windows 10/11 with WebView2, WebKitGTK 4.1; confirmed after the platform runs |
| Q-10 | WebView2 distribution on Windows (bootstrapper, embedded offline installer, or fixed version), which changes installer size. | Jethro | answered (Jethro, 2026-12-03): Download bootstrapper: WebView2 is downloaded only if it's missing |
| Q-11 | Record desktop SQLite as a new ADR 0003 (D-4) or as an amendment to ADR 0001? | Jethro | answered (Jethro, 2026-12-03): New ADR 0003 |
| Q-12 | Hard-linked files: warning problem only (D-6 item 3), or refuse to read them? | Jethro | answered (Jethro, 2026-12-03): Warning only |
| Q-13 | External links: is a native confirmation dialog for every external link acceptable UX (D-2 item 6)? | Jethro | answered (Jethro, 2026-12-03): Yes, always confirm |
| Q-14 | When will the Windows and Linux measurement runs happen (they need a CI remote; ADR 0002 "Not yet run"), and do they block M1 Plan 6 or only the memory budget? | Jethro | answered (Jethro, 2026-12-03): Run the Windows and Linux workflow now; results set the memory budget and Q-9 and don't block plan work |
| Q-15 | Turn on drag-and-drop import in M1 (needs its own design), or keep it off (D-2 item 8)? | Jethro | answered (Jethro, 2026-12-03): Needed in M1, handled in Rust (D-2 item 8) |
