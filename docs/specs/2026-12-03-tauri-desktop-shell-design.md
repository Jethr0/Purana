# Purana: Tauri 2 desktop shell

- **Status:** Approved by Jethro, 2026-12-03. Every decision and open question below records the maintainer's answer. Items marked "to verify" are checked during implementation; a finding that contradicts a decision comes back as a spec change.
- **Amendments:** Amended 2026-12-09 with the maintainer's answers to the plan open points (D-2, D-3, D-5, D-6, D-11, D-12, Q-4). Amended 2026-12-11 by [ADR 0004](../decisions/0004-core-in-rust.md) (core in Rust, interface in TypeScript): scope, §1, §2, §3, D-1, D-2, D-4 to D-14, §6, §7, §8 and §9 carry "*Amended (ADR 0004, 2026-12-11)*" notes; D-16 (the Rust core) and G-11 (benchmarks) are new; Q-16 to Q-22 are new open questions.
- **Scope:** how the desktop app hosts Purana's Rust core and its TypeScript and React UI in Tauri 2: process layout, the Rust core and its typed command API (`CoreApi`), renderer isolation, SQLite, atomic writes, the watcher, repo and crate layout, the checks that guard the Rust side, the memory budget, the benchmarks that confirm the move, and end-to-end testing. It replaces the Electron-specific parts of the M1 spec. It does not change the world file format, the index schema or any user-visible behaviour.
  *Amended (ADR 0004, 2026-12-11): "TypeScript core" became "Rust core"; "does not change the core" was removed; the Rust core (D-16) and the benchmarks (G-11) are now in scope.*
- **Related:** ADR 0004 (core in Rust, interface in TypeScript), ADR 0002 (desktop shell, Tauri 2 by maintainer decision), ADR 0003 (desktop SQLite, rusqlite bundled), ADR 0001 (SQLite engine of `adapter-node`), M1 spec `docs/specs/2026-11-06-milestone-1-core-design.md` (§2, §6, §7, §8.2, §9–10, §12, §14, §15, §18.2, §19), side spec `docs/specs/2026-11-19-desktop-shell-alternatives-design.md`, spike plan `docs/plans/2026-11-20-tauri-shell-spike.md`, spike code `spikes/tauri-shell/` and `spikes/shell-shared/`.

All examples use the synthetic sample world *The Shattered Coast*.

**Short glossary for TypeScript developers.**

- **Tauri command:** a Rust function marked `#[tauri::command]` that the web view calls with `invoke('name', args)`. Arguments and results cross as JSON, or as raw bytes when the command uses `tauri::ipc::Request` / `Response` (the spike does this for file contents).
- **Capability / permission:** Tauri 2's access-control files (`src-tauri/capabilities/*.json`). A capability names windows and lists the permissions they get. A permission allows one command (for app commands, `allow-<command-name>`). A command with no granted permission is refused before any Rust code runs.
- **Crate:** a Rust package. A **workspace** is a set of crates built together, like a pnpm workspace.
- **clippy:** the standard Rust linter. **cargo-deny:** a tool that checks dependency licences, banned crates and security advisories. **proptest:** property-based testing for Rust, like fast-check.
- **WebContent process:** on macOS, the system process that runs the web view's JavaScript. ADR 0002's memory result is mostly this process.
- **Trait:** a Rust interface, like a TypeScript `interface` that a type implements. **`Result<T, E>`:** a return value that is either a value or an error; Rust's replacement for a rejected `Promise`.
- **`ts-rs`:** a crate that generates TypeScript type declarations from Rust types.

---

## 1. Goals and non-goals

### 1.1 Goals

Each goal is checkable. §8 lists the test or check for each.

1. **G-1. Rust core, same contracts.** Core is the Rust crate `purana-core` (D-16). The `FileStore`, `Watcher` and `Database` contracts are Rust trait contract tests, run against `world-fs`, `index-db`, `watch` and the in-memory implementations, on macOS, Windows and Linux. The 14 checks of `packages/core/test/contracts/file-store.contract.ts` are carried over one to one.
   *Amended (ADR 0004, 2026-12-11): was "`@purana/core` runs unchanged in the desktop app" with the TypeScript contract suites run inside the app. The in-app JavaScript contract run is dropped.*
2. **G-2. Renderer isolation, restated for Tauri.** The web view has no `fs:*`, `shell:*`, `http:*`, `sql:*`, `dialog:*`, `opener:*` or `process:*` permissions. The web view reaches files, SQLite and the watcher only through `CoreApi` commands; core does that access in Rust. The CSP is strict. `withGlobalTauri` is `false`. Navigation and new windows are blocked. A config test fails CI if any of this regresses.
3. **G-3. Confinement.** Every file command is confined to the open world folder (or a user-granted export folder). The world root and export folders can be set only by a native dialog run from Rust, never by a path string from the web view.
4. **G-4. SQL stays read-only for everyone.** Only the core's index writer holds a read-write handle, and only on `.purana/index.sqlite` (plus in-memory databases). Every handle runs under a SQL authorizer that denies `ATTACH`, `DETACH`, `VACUUM INTO` and any PRAGMA not on an allowlist.
5. **G-5. Atomic, fail-closed writes.** Rust writes use temp file, fsync, rename, directory fsync. Confinement fails closed on any error other than "not found". Symlink and hard-link races cannot redirect a read or write outside the world.
6. **G-6. All 14 ADR 0002 MUSTs are met**, each with a named test (§6.3).
7. **G-7. Deterministic Rust checks** run in CI on all three OSes: workspace lints, clippy `disallowed-methods`, cargo-deny, capability/CSP config test, generated-bindings parity for `CoreApi` (its commands, events, DTOs and error codes), proptest for confinement, and the differential parity test while the TypeScript core still exists (D-16).
   *Amended (ADR 0004, 2026-12-11): bindings parity now covers `CoreApi`, not shell primitives; the differential parity test is added.*
8. **G-8. Honest memory numbers.** Idle and peak working memory are measured on all three OSes with a fixed harness, and M1 has a stated memory budget (D-13).
9. **G-9. End-to-end coverage** replaces M1 §15.4 "Playwright (Electron)" with a plan that is honest about macOS (D-14). Browser-level flows run against a core stand-in, because the Rust core does not run in a plain browser page (Q-19).
   *Amended (ADR 0004, 2026-12-11): browser-level flows need a core stand-in.*
10. **G-10. UI contributors are not blocked by Rust.** `pnpm install`, `pnpm lint`, `pnpm typecheck` and `pnpm test` work without a Rust toolchain. UI contributors work from the generated `CoreApi` types and the core stand-in. Once `packages/core` is removed, a change to core needs Rust; CI runs `cargo test` on every PR that touches `crates/**` or `apps/desktop/src-tauri/**`.
    *Amended (ADR 0004, 2026-12-11): was "JavaScript-only contributors are not blocked". Kept for the UI only; core changes need Rust once `packages/core` is removed. Plan 1 Task 5's CI path filter grows from `apps/desktop/**`.*
11. **G-11. The move to Rust is confirmed by measurement.** Benchmarks B1 to B5 run on the synthetic 10 000-entry world (`generateWorld`, seed 1), release builds, macOS arm64 first, then Windows and Linux CI against a baseline measured on the same runner (plan 2, "Runner speed"). If B1, B2 or B4 misses its bar, the result goes to Jethro before `packages/core` is removed. In-app B2 needs the change API and B3 needs search, so removing `packages/core` also waits for the change-API and search plans.

    | # | Benchmark | How measured | Baseline (source) | Must show |
    |---|---|---|---|---|
    | B1 | Cold open: rebuild of the index | headless Rust bench, same steps as `bench/index-10k.bench.ts`; in the app, from the `world_reopen` call (no dialog in the timing) to the `indexed` event | Node 4,707 ms (ADR 0001); Tauri worker 9,812 ms (ADR 0002) | headless and in-app ≤ Node |
    | B2 | Edit to index | body edit, add, rename via incremental update; in the app, from the `entry_apply_edit` call to its reply (`saved` is emitted at the same point, after the index commit, not after the watcher echo) | Node 53.0 / 40.2 / 52.5 ms (ADR 0001); Tauri 70 ms (ADR 0002) | ≤ Node, and in-app ≤ 70 ms |
    | B3 | Search | p50 and p95 over a fixed query list (words, CJK 2- and 3-character, substring), headless and in-app | none yet; M1 §14 target < 100 ms | < 100 ms p95 in-app |
    | B4 | Memory | `spikes/measure` with the D-13 harness fixes; WebContent, the Rust process and the total, idle and peak during rebuild | WebContent 87–168 MiB idle; Rust process about 53 MB; total 231.9 MB median (ADR 0002, without D-8/D-13 fixes) | WebContent idle ≤ 40 MiB; total idle median below 231.9 MB; Rust process reported |
    | B5 | `CoreApi` round trip | p50 and p95 of a small query (`entry_get`) through `invoke` | not measured; M1 §14 target: open an entry < 100 ms | < 100 ms p95; reported so UI design can rely on it |

    *Amended (ADR 0004, 2026-12-11): new goal, from ADR 0004 "Proof: the benchmarks". G-2's wording now says "only through `CoreApi` commands".*

### 1.2 Non-goals

- No change to the world format, the index schema (including the text of the public views' JSON columns), the visibility rules, `project()` or the leak checklist (M1 §10.3). Core is ported to Rust (D-16); its behaviour is not changed, and the differential parity test proves it.
- No mobile build. Tauri's mobile targets get their own spec (M1 §19, side spec §8).
- No code signing, notarisation or auto-update. Still "before the first public release" (M1 §19).
- No plugin sandbox. Plugins are M4. This spec only keeps the capability model ready for it.
- No re-opening of the shell choice. ADR 0002 records the decision; Windows and Linux numbers inform the memory budget, not the choice.
- No Node at runtime. The CLI and the MCP server are Rust binaries on top of `purana-core` (`crates/cli`, `crates/mcp`). Node stays only for building the UI, and for `adapter-node` until the Rust CLI and MCP reach parity (D-9).
- No native Rust UI. The interface stays web and TypeScript (ADR 0004, "Not in scope").

*Amended (ADR 0004, 2026-12-11): "No change to core logic" was removed (the first bullet now names what stays fixed). "No bundled Node; CLI and MCP stay a separate npm package" became "no Node at runtime; CLI and MCP are Rust binaries". The native-UI non-goal is new.*

---

## 2. Context

### 2.1 What runs where

```mermaid
flowchart TB
  subgraph App["Purana desktop app (one Tauri process + OS web view processes)"]
    subgraph WV["System web view: one window, label 'main'"]
      UI["@purana/ui (React, TipTap)<br/>+ core client (only code that calls invoke)<br/>types from src/generated/core-api.ts"]
    end
    subgraph RS["Rust process"]
      CMD["purana-desktop (apps/desktop/src-tauri):<br/>Tauri command wrappers (thin), dialogs,<br/>asset scheme, navigation lock"]
      subgraph CT["Core thread (one, owns the world session)"]
        API["core-api: commands, events, DTOs,<br/>error codes, session"]
        CORE["purana-core: parsing, visibility, links,<br/>index writer, change API, project(), generators"]
      end
      FS["world-fs: confinement,<br/>atomic writes, export grants"]
      DB["index-db: rusqlite handles,<br/>authorizer, interrupt"]
      WA["watch: notify watcher,<br/>rescan events"]
      AS["purana-asset:// scheme"]
      CMD -- "request + one-shot reply (channel)" --> API
      API --> CORE
      CORE -- "FileStore trait" --> FS
      CORE -- "Database trait" --> DB
      WA -- "FsEvent (same channel)" --> API
      AS --> FS
    end
    UI -- "invoke CoreApi command (IPC), checked by capabilities" --> CMD
    API -- "event purana://core" --> UI
  end
  FS --> World[("World folder<br/>*.md, templates/, assets/,<br/>.purana/journal, trash, recovery")]
  DB --> Idx[(".purana/index.sqlite (WAL)")]
  AS --> World
  FS --> Exp[("Granted export folders")]
  CLI["purana CLI / MCP (Rust binaries)<br/>crates/cli + crates/mcp on purana-core"] --> World
  CLI -. "read-only" .-> Idx
```

*Amended (ADR 0004, 2026-12-11): redrawn. Core runs in the Rust process on one core thread, behind `core-api`. The Web Worker, the main-thread bridge, `adapter-host` and the generic file, SQL and watcher commands are gone. The CLI and MCP are Rust binaries. Until they reach parity, the Node CLI (`@purana/cli` + `adapter-node`, ADR 0001) also still reads the world (D-9).*

### 2.2 What this spec touches

| Area | Change |
|---|---|
| Repo root | New Cargo workspace: `Cargo.toml`, `Cargo.lock`, `clippy.toml`, `deny.toml`, `rust-toolchain.toml`, crates under `crates/` (D-10). |
| `crates/core` | New: `purana-core`, the Rust port of `packages/core` plus the M1 features not yet written (change API, `project()`, search, export, generators) (D-16). |
| `crates/core-ports` | New: core's traits (`FileStore`, `Watcher`, `Database`, `Platform`, `ImageCodec`), their DTOs and `CoreError`, plus in-memory `FileStore`, `Watcher` and `Platform` behind a `memory` feature (D-16 item 2). |
| `crates/core-api` | New: `CoreApi` commands, events, DTOs, error codes, the session and the core thread; `ts-rs` export (D-11, D-16). Replaces the planned `shell-api`. |
| `crates/world-fs`, `crates/index-db`, `crates/watch` | As in plans 1 to 3, at the new location, plus one adapter module each that implements the matching `core-ports` trait. Called by core through those traits, not by Tauri commands. |
| `crates/cli`, `crates/mcp` | New: the `purana` binary (`check`, `index`, `export`, `mcp`) and the read-only MCP server (M1 §12). Replace `packages/cli`. |
| `apps/desktop/src-tauri` | New: the Tauri app crate `purana-desktop`, a member of the root workspace. Replaces the Electron main/preload/utility host of M1 §2.2. |
| `packages/ui` | Talks to core only through `CoreApi`. Gets `src/generated/core-api.ts` (generated, committed) and the core stand-in for the workbench and browser-level tests (D-14, Q-19). |
| `packages/core` | Frozen at parity start: fixes only, each mirrored in Rust. Removed after parity and the benchmarks (G-11). No interface change. |
| `packages/adapter-node`, `packages/cli` | Drop the Electron-only `ELECTRON_RUN_AS_NODE` path (D-9). Kept until the Rust CLI and MCP reach parity, then removed. |
| `fixtures/parity/` | New: golden fixtures read by both the TypeScript and the Rust test suites (D-16). |
| M1 spec | Superseded in part, as before (§2.1 process model and Electron settings, the `apps/desktop` row of §2.2, the "SQLite selection" and "Watcher" paragraphs of §2.3, §12.1 bundled CLI path, §15.4, the Playwright/IME line in §17, the "without building Electron" wording in §18.2 items 6 and 8). Amended by ADR 0004: §2.2, §2.3, §8.2, §10.1, §12.1, §12.3, §15.1, §18.2 item 2. |
| ADR 0001 | Still governs `adapter-node` until it is removed, then superseded in full. Its "Constraints" paragraph (Electron utility-process spawner) is obsolete. |
| ADR 0003 | Unchanged, apart from "Two engines, one file", which lapses when `adapter-node` is removed. |
| CI | Rust jobs on macOS, Windows and Linux (D-12), triggered by `crates/**`, `apps/desktop/src-tauri/**` and the root Cargo files. The JS jobs keep working without Rust. |

*Amended (ADR 0004, 2026-12-11): table rewritten. `packages/adapter-host` is not created. `packages/core` gets no interface change (the `rescan` event is added to core's Rust type, D-7). New rows for the root workspace, the core crates, `fixtures/parity/` and ADR 0003.*

---

## 3. Runtime sequence

### 3.1 Opening a world

```mermaid
sequenceDiagram
  participant U as User
  participant UI as UI (web view)
  participant T as purana-desktop (Tauri)
  participant C as Core thread (core-api + purana-core)
  participant R as world-fs, index-db, watch
  U->>UI: "Open world…"
  UI->>T: invoke world_pick()
  T->>T: native folder dialog (Rust side)
  T->>C: OpenWorld(root) over the channel
  C->>R: canonicalise root, refuse unsafe roots, WorldScope::open
  C->>R: index-db open_index(ReadWrite) (authorizer, WAL)
  C-->>T: { worldId, displayName }
  T-->>UI: { worldId, displayName }
  C->>R: list, read (function calls, no IPC)
  C->>R: index writes (function calls, no IPC)
  C->>R: watch start (events come back on the channel)
  C-->>UI: event purana://core { type: "indexed", report }
```

The web view never sends an absolute path. `world_pick` returns an opaque `worldId`; "recent worlds" are stored and reopened by id in the app's own config directory, outside any world (D-2). Indexing starts after the reply, so the UI can show the world while it indexes; progress and the result arrive as core events.

*Amended (ADR 0004, 2026-12-11): redrawn. Core runs in the Rust process, so listing, reading and index writes are function calls, not `fs_*` and `db_*` commands. The UI sends one command and receives core events.*

### 3.2 Saving an edit (the main path)

```mermaid
sequenceDiagram
  participant U as User
  participant UI as UI (web view)
  participant T as purana-desktop (Tauri)
  participant C as Core thread (core-api + purana-core)
  participant F as world-fs::change
  participant X as index-db
  participant D as Disk
  U->>UI: edits the body of "Maren Vos"
  UI->>T: invoke entry_apply_edit({ entryId, baseSha256, edits })
  T->>C: request over the channel
  C->>C: check baseSha256, splice dirty blocks into the file text (D-16)
  C->>C: build ChangeSet, journal entry (pending)
  C->>F: write_atomic(".purana/journal/<ulid>.json")
  F->>D: create_new temp, write, fsync, rename, fsync dir
  C->>F: write_atomic("People/Maren Vos.md")
  F->>D: temp, fsync, rename, fsync dir
  C->>C: record path → sha256 in self-write map
  C->>X: index update (one transaction)
  C->>F: write_atomic(journal, committed)
  C-->>UI: event purana://core { type: "saved", entryId }
  C-->>T: SaveOutcome saved { sha256, blocks }
  T-->>UI: reply
  D-->>C: watcher event change "People/Maren Vos.md" (on the channel)
  C->>C: hash matches self-write map → ignore
```

Everything that decides anything (journal, conflict check, self-write suppression, index update) stays in core, as in M1 §7. Core is now Rust, in the same process as the primitives; `world-fs::change` is still the only module that writes world files (D-6, D-12).

*Amended (ADR 0004, 2026-12-11): redrawn. The worker and the main-thread bridge are gone; core calls `world-fs` and `index-db` directly. The edit carries only the dirty blocks; core owns block boundaries (D-16 "Markdown").*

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

- In `NoWorld`, every `CoreApi` command that needs a world returns `world.none_open`.
- `Closing` interrupts running queries first (the spike's `Db::close` loop), so quitting during a long query is prompt (spike plan, Review Focus 4).
- Export grants belong to a world. They are stored by the shell in the app config directory, keyed by world id, and loaded on `Open`.
- The session is owned by the core thread (D-16); the state machine above runs there.

*Amended (ADR 0004, 2026-12-11): the web view has no file, database or watcher commands any more, so the `NoWorld` rule now names `CoreApi` commands; the session lives on the core thread.*

---

## 5. Decisions

Every decision lists options, a recommendation and its approval state. None is approved yet.

### D-1. Where does the core run, and what runs in Rust?

- **Options:**
  - **A. Core in a Web Worker inside the main web view** (the spike). Rust exposes generic, world-confined primitives (files, SQLite, watcher, dialogs, asset scheme). Proven by the spike: contract suite 14/14, rebuild 9.8 s, edit 70 ms on macOS (ADR 0002, Results). Trade-off: the UI thread and the core share one web view and one trust zone. The worker cannot call `invoke`, so the main thread forwards its calls (spike `web/src/bridge.ts`); any script on the main thread could call the same commands. The idle memory sits in WebContent (ADR 0002, "What the breakdown shows").
  - **B. Core in a second, hidden web view** with its own capability. The UI window gets only "send message to core"; the core window gets the file and SQLite commands. This restores the Electron split (renderer vs utility process). Trade-off: untested; one more WebContent process (more memory on macOS, not less); every UI↔core message is relayed through Rust; window lifecycle and crash handling to design; behaviour on WebKitGTK and WebView2 to verify.
  - **C. Core in a JavaScript runtime outside the web view** (a Node sidecar, or an embedded engine in Rust). Trade-off: a sidecar bundles Node, which the side spec ruled out (side spec §4, §9.1) and which undoes the installer win; an embedded engine is a large new dependency with no Web Worker/WebCrypto/WASM parity guarantees.
  - **D. Port core to Rust.** Originally scoped to the file- and index-touching parts; ADR 0004 extends it to all of core. Trade-off: breaks the side spec's non-goal ("rewriting the core"); the cost is small now, because `packages/core` has about 3,300 lines and the change API, `project()`, search, export and MCP are not written yet (ADR 0004, "Why").
- **Choice: D, all of core, in the Rust process** (ADR 0004). B and C are dropped. The trust boundary:
  - The **web view is the untrusted side**. The security boundary is `CoreApi`: the web view can only ask core to do things core already allows (D-16 command table).
  - The web view gets no generic file, SQL or watcher command. It cannot bypass the journal, cannot write a world file except through the change API, cannot run writing SQL, and cannot read `.purana/export.key`. A compromised web view can still call the same commands a user can (edit, delete, export), within the open world, as a compromised Electron renderer could (M1 §2.1).
  - `CoreApi` cannot choose its own root (D-2), is world-confined (D-3) and has no shell, network or process access (D-2).
  - Script injection stays the thing to prevent: strict CSP, no remote content, no raw HTML from user content (M1 §10.3 item 15 applies to the app's own rendering too), sanitised markdown rendering.
- **What runs in Rust:** all of core (D-16): parsing, visibility, links, the index writer, the change API, `project()`, search, generators and export staging; plus confinement and file primitives (D-3, D-6), SQLite handles (D-4, D-5), the watcher (D-7), the `purana-asset://` scheme, native dialogs, world/export-grant persistence and the navigation lock. **What stays in the web view:** the UI, and a TypeScript markdown parser used only to render and serialise the contents of a block (D-16 "Markdown").
- **Agreed by:** Jethro, 2026-12-03: A. B (a hidden core web view) stays the documented upgrade path. Replaced by ADR 0004 (Jethro, 2026-12-11): D, all of core.
- *Amended (ADR 0004, 2026-12-11): the choice changed from A (core in a Web Worker) to D (port core to Rust), extended to all of core. B and C are dropped. The trust-zone paragraph is replaced: the web view reaches only `CoreApi` commands. Q-1 is moot.*

### D-2. Renderer isolation under Tauri (the Tauri form of the renderer-isolation rule)

- **Options:**
  - **A. Tauri 2 capabilities, app commands only, one minimal capability per window.** Every app command is declared in `build.rs` (`AppManifest::commands`), so each needs an explicit `allow-<command>` permission (the spike already does this: `spikes/tauri-shell/src-tauri/build.rs`, `capabilities/default.json`). No plugin JavaScript permissions at all, apart from `core:event:allow-listen` / `allow-unlisten`.
  - **B. A plus Tauri's isolation pattern** (`app.security.pattern = "isolation"`), which routes every IPC message through a sandboxed iframe that can validate it. Trade-off: duplicates checks Rust already makes, adds per-call work on the indexing hot path (cost to verify), and the validator would be more JavaScript in the trust zone.
  - **C. Grant Tauri's official plugins** (`fs`, `dialog`, `sql`, `opener`) with scopes. Trade-off: the plugins' JavaScript APIs accept paths from the web view; scopes are glob patterns, not openat-style resolution; it contradicts ADR 0002's "no file-system or shell capabilities" outright.
- **Choice (recommended): A.** The concrete rules:
  1. **Permissions.** Capability files list only `allow-*` permissions for the `CoreApi` commands in `core-api`'s command table (D-16) plus `core:event:allow-listen` and `core:event:allow-unlisten`. There are no `fs_*` or `db_*` commands to grant. Never `core:default` (it grants window, webview, path and app commands the UI does not need). Never any `fs:`, `shell:`, `http:`, `sql:`, `dialog:`, `opener:`, `process:`, `updater:` or `clipboard-manager:` permission.
  2. **Per window.** One capability file per window label, listing that label only. `app.security.capabilities` in `tauri.conf.json` names the enabled capability identifiers explicitly, so a stray file in `capabilities/` is not picked up (behaviour to verify; the config test in D-12 checks it either way). No `remote` URLs in any capability.
  3. **CSP.** At least: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' purana-asset: http://purana-asset.localhost; connect-src ipc: http://ipc.localhost; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'`. No `unsafe-eval`, no `unsafe-inline` in `script-src`. `dangerousDisableAssetCspModification` is never set. Whether the editor needs a hash for an injected `<style>` element is to verify during implementation; a hash is allowed, `unsafe-inline` is not.
  4. **`withGlobalTauri: false`.** The UI's core client imports `@tauri-apps/api` as a module; nothing is placed on `window`.
  5. **Navigation lock.** The window is built in Rust with an `on_navigation` handler that allows only the app's own origin, and new-window requests are denied (the exact Tauri 2 hook for new windows is to verify; the spike did not implement either, ADR 0002 MUSTs "Navigation lock").
  6. **External links** go through one command, `open_external(url)`: `https:` only, length-capped, and Rust shows a native confirmation with the full URL before handing it to the system browser. Reason: under D-1 A, an injected script could otherwise use "open link" as a channel to send world text off the machine. The CSP already blocks `fetch` to the network.
  7. **Paths never come from the web view as absolute paths.** World roots and export folders are chosen through native dialogs run by Rust (`world_pick`, `export_grant`). Recent worlds are reopened by id. A world root is refused if it is a file-system root, the user's home folder itself, the app's own config folder, anything inside the config folder, or any ancestor of it. An export folder is refused on the same list, plus the world-overlap rules in D-6 item 5.
  8. **Drag and drop of files is handled in Rust** (in M1 scope, Q-15). A Rust handler receives the window's drop event, and the web view never receives the dropped absolute paths (how to keep Tauri's built-in drop event, which carries paths, from reaching the web view: to verify). Rust checks each dropped item (a regular file, within the D-8 size cap, an allowed type), copies it into a staging folder `.purana/imports/<id>/` inside the world with the D-6 atomic-write primitives, and returns only an import id and the file names. Core then moves the files into place through the change API (M1 §7), as one journalled change. Dropped folders are refused in M1.
  9. **No devtools in release builds** (Tauri's default; the config test asserts the `devtools` feature is off in the release profile).
- **Agreed by:** Jethro, 2026-12-03: A, with drag and drop handled in Rust (item 8, Q-15).
- *Amended (Jethro, 2026-12-09): item 7 now also refuses a world root that is the config folder, inside it, or an ancestor of it, and applies the same list to export folders.*
- *Amended (ADR 0004, 2026-12-11): kept. The capability lists `CoreApi` commands, not `fs_*` or `db_*`. Item 3's `worker-src 'self'` stays: core no longer runs in a worker, but the UI may still run its own same-origin workers (for example for the editor or for highlighting search results), and `'self'` admits no other source. Item 4 names the UI's core client instead of the worker bridge. Item 8's last step now runs in the same process: core moves the staged files through its Rust change API.*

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
- *Amended (ADR 0004, 2026-12-11): the choice is unchanged. "Two engines, one file" and ADR 0001's role last only while `adapter-node` exists (D-9); after that, the Rust CLI and MCP use the same rusqlite build as the app.*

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
- **With core in Rust:** the `db_*` names above are `index-db` functions that core calls through its `Database` trait (D-16), not commands. The only SQL that arrives from the web view is the text of hand-written query blocks (M1 §8.5), through the `query_run` command, which core runs on a read-only handle with the item 5 limits. Option C (a writer statement allowlist) becomes cheap, because the writer's SQL lives in the same Cargo workspace as `index-db`; whether to adopt it in M1 is decided in the core-port plan.
- *Amended (ADR 0004, 2026-12-11): kept. Option C is now cheap and decided in the plan; the `db_*` operations are function calls, and SQL from the web view is limited to query blocks through `query_run`.*
- *Amended (Jethro, 2026-12-09): item 1 adds the link, reparse-point and link-count checks, before every open and after setup, and allows OneDrive cloud-file reparse tags if the Windows check shows it is needed. Item 3 names the function allowlist rule, with a test that forces a decision on new functions. Item 4 denies every transaction operation on read-only handles, with one possible exception for a deferred `BEGIN`. Item 7 says where `reset_index` lives and what it removes and refuses.*
- **Agreed by:** Jethro, 2026-12-03: B for M1; C later.

### D-6. Atomic writes, the change module and export writes on the Rust side

- **Options:**
  - **A. Keep the spike's `write_atomic`, fix the MUSTs.**
  - **B. Move the journal and transaction logic into Rust.** Trade-off (before ADR 0004): duplicates core's change API (M1 §7.5) in a second language; core must stay the single place that decides. With core in Rust there is no second language.
- **Choice: B**, because core itself is Rust. Core's change API (M1 §7), written in Rust in `purana-core`, decides every write: journal, transactions, conflict check, undo. It writes only through its `FileStore` trait, whose real implementation is `world-fs`. The primitives below stay inside one `change` module of the `world-fs` crate, which is still the only module allowed to write (D-12):
  1. **Atomic write:** create `<dir>/.<name>.purana-tmp-<random>` with create-new semantics (never opens an existing entry), write, `fsync` the file, rename over the target, `fsync` the directory where the OS supports it (not Windows, as in the spike and `adapter-node`). Line endings and BOM are core's concern (M1 §7.2).
  2. **Temp clean-up only after a successful create.** If the create fails (for example, the name already exists), nothing is removed. The spike removes the temp path on any failure, which could delete a pre-existing entry with that name (ADR 0002 MUSTs).
  3. **Hard links.** Writes replace the directory entry by rename, so they never write through a hard link. Removes unlink only the name. Reads of a file with more than one link are allowed; core reports a warning problem (`file.hard-linked`) so the user knows. (Q-12.)
  4. **Windows path hardening, applied on every OS for new names** (write targets, rename targets, `mkdirp`): reject `:` (alternate data streams), a trailing `.` or space in any segment, reserved device names with or without an extension (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, case-insensitive; the superscript-digit variants are to verify), and characters Windows forbids (`<>"|?*`, control characters). On Windows the same check applies to every path. On macOS and Linux, an existing file with such a name can still be listed, read and renamed away, and core reports `file.unportable-name`. Reason: a world must stay readable when it moves between machines.
  5. **Export writes.** `export_grant(target)` runs a native folder picker and refuses a folder that does not exist, that is the world root, inside it, or an ancestor of it (ADR 0002 MUSTs), or that is a file-system root, the user's home folder itself, the app's config folder, anything inside it, or any ancestor of it. Grants are stored per world in the app config directory. Writing an export uses `export_begin(target) → staging`, `export_write(staging, rel, bytes)`, `export_commit(staging)` (rename the staging folder into place, keep the old output until the rename succeeds) and `export_abort(staging)`. The output is a fixed folder named `Purana export` inside the granted folder; the name never comes from the web view. `export_begin` writes a `.purana-export` marker into staging. `export_commit` replaces an existing `Purana export` folder only if it holds that marker; otherwise it refuses with `export.grant_refused`. This is M1 §10.5 step 3 ("a failed export never leaves a half-written site"), confined to the granted folder.
  6. **Errors are typed** (D-11). `fs.not_found` is the only error core treats as "missing"; everything else surfaces as a write failure (M1 §14 "Write failure").
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (Jethro, 2026-12-09): item 5 refuses more grant targets (file-system root, home folder, config folder, inside it, ancestors of it), fixes the output folder name to `Purana export`, and replaces an old output only if it holds the `.purana-export` marker.*
- *Amended (ADR 0004, 2026-12-11): the choice changed from A to B: the journal and transactions are Rust, because core is Rust. Items 1 to 6 (the primitives) are unchanged; `world-fs::change` stays the only module that writes, and core's change API sits on top of it. The export staging calls in item 5 are made by core, not by the web view.*

### D-7. Watcher

- **Options:**
  - **A. The spike's `notify` watcher, with the ADR 0002 MUSTs.**
  - **B. Polling only.** Trade-off: simple and portable, but slow to notice edits and costly on a 10 000-file world.
- **Choice (recommended): A**, with these rules:
  1. **Rescan on directory events.** Moving a folder into or out of the world produces one directory event and no per-file events. On any directory create, remove or rename, `watch` emits `FsEvent::Rescan(<dir>)`. Core reconciles that subtree against the index (files on disk but not indexed → add; indexed but missing → unlink; others → size/mtime/hash check). `Rescan` is a variant of core's Rust `FsEvent` (D-16); the TypeScript `FsEvent` in the frozen `packages/core` is not changed.
  2. **Existence check on Create and Modify.** Before emitting `add` or `change`, Rust checks the path still exists and is a regular file (not a directory, not a symlink that leaves the world); otherwise it emits `unlink` or nothing.
  3. **Overflow and errors** (a dropped-events signal from the back end, or a watcher error) emit `{ type: "rescan", path: "" }`: a full incremental rescan (M1 §14 "Watcher overflow or error").
  4. **Paths** are world-relative POSIX; any path with a dot-segment (`.purana/`, `.obsidian/`, temp files) is dropped; paths outside the root are dropped (spike `watch.rs`, `relative`).
  5. **No meaning in the watcher.** Self-write suppression stays in core by content hash (M1 §7.3). Rust does not debounce away events; it may coalesce identical consecutive events for the same path within one batch.
  6. **Burst test.** 200 files written in under a second are each reported at least once within 3 s (spike plan, Review Focus 5), on all three OSes.
- **Where events go:** watcher events go to core on the core thread, over the same channel as commands (D-16). The UI never receives file events; it receives core events (`entries_changed`, `saved`, `conflict`, `indexed`, …) on `purana://core`.
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (ADR 0004, 2026-12-11): kept. Events go to core in Rust; `rescan` is added to core's Rust event type, not to a TypeScript `FsEvent`. The UI receives core events, not `purana://fs`.*

### D-8. IPC transport and payload limits

- **Options:**
  - **A. Spike transport:** worker → main thread by `postMessage` (bytes transferred, not copied), main thread → Rust by `invoke`; file bytes as raw request/response bodies (no base64); everything else as JSON.
  - **B. A custom URI scheme reached by `fetch` from the worker**, skipping the main-thread hop. Trade-off: whether a worker can reach the IPC or a custom scheme without the main thread's injected setup is to verify; it would not change the trust zone (D-1).
- **Choice: `CoreApi` over `invoke`, with bounded payloads.** The worker → main thread → `invoke` transport (A) and B are both replaced: the UI calls `CoreApi` commands with `invoke`, and core events arrive on `purana://core`. Arguments and results are JSON.
  1. **JSON body cap.** Rust rejects `CoreApi` command bodies over a hard cap (initial value 8 MiB) with `ipc.payload_too_large`; results that could exceed it (lists, query results, search) are paged by the command's `limit` and `cursor`. `runMany` chunking is dropped: no SQL rows cross IPC.
  2. **Buffered `entries` insert** becomes an internal batching choice of core's index writer, made by measurement (B1).
  3. **Raw bodies** have their own cap (initial value 256 MiB per file, Q-2), applied to `world-fs` reads, so a mistaken read of a huge file fails cleanly, and to any raw body that still crosses IPC (for example an image pasted into the editor).
  4. *Dropped.* `randomBytes` chunking was a WebCrypto limit; Rust's `Platform` uses the OS generator.
  5. **One string order: UTF-16 code-unit order**, which is what JavaScript's default sort produces. `FileStore.list` and every string sort in core use it, through one helper (D-16). Rust's default `str` order and UTF-8 byte order differ for names with characters outside the Basic Multilingual Plane (ADR 0002 MUSTs). The trait contract tests and `fixtures/parity/string-order/` include such names. (Q-5.)
  6. *Dropped:* the `adapter-host` queue. `index-db` still serialises per handle with a mutex, and the core thread serialises core's own calls.
- **Agreed by:** Jethro, 2026-12-03: A, with bounded payloads. Caps are initial values (Q-2); list order is UTF-16 (Q-5).
- *Amended (ADR 0004, 2026-12-11): the transport is `CoreApi` over `invoke`. Item 1: `runMany` chunking dropped, the 8 MiB cap and `ipc.payload_too_large` kept for `CoreApi`. Item 2 is an internal batching choice. Item 3 kept, applied to `world-fs` reads and raw bodies that still cross. Item 4 dropped. Item 5 kept and extended to every string sort in core. Item 6: the `adapter-host` queue dropped, `index-db`'s mutex kept.*

### D-9. `packages/adapter-node` and its Electron-only child-process path

- **Options:**
  - **A. Keep `adapter-node` as is.** Trade-off: `packages/adapter-node/src/database.ts` sets `ELECTRON_RUN_AS_NODE: '1'` and its comment explains Electron; both now mislead, and the variable has no effect under plain Node.
  - **B. Keep `adapter-node` for the CLI, MCP, tests and bench; remove the Electron path.** Drop `ELECTRON_RUN_AS_NODE` from the `fork` environment and the Electron wording from the comment. Keep `execPath: process.execPath` (plain Node) and the kill-on-timeout child design from ADR 0001.
  - **C. Retire `adapter-node`.** Trade-off: the CLI and MCP need Node adapters (side spec §4, "decided by the maintainer").
- **Choice (recommended): B.** It is a small, separate change with its own test run (the ADR 0001 checks still pass in plain Node). Core's import lint gains `@tauri-apps/*` next to Node built-ins and Electron, so core can never import Tauri.
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (ADR 0004, 2026-12-11): B still applies, but only until the Rust CLI and MCP (`crates/cli`, `crates/mcp`) reach parity with the Node CLI; then `adapter-node` and `packages/cli` are removed, and ADR 0001 is superseded in full. The core import lint stays in force for `packages/core` until it is removed.*

### D-10. Repo and crate layout

- **Options for the Cargo workspace location:**
  - **A. Under `apps/desktop/`** (`apps/desktop/Cargo.toml`). Keeps Rust out of the way of TypeScript-only contributors. `cargo` commands run from `apps/desktop`.
  - **B. At the repo root** (`Cargo.toml`, `crates/`). Simpler `cargo` commands; mixes Rust into the root that JavaScript contributors see first.
- **Options for crate structure:**
  - **One crate** (the spike). Trade-off: nothing stops command wrappers from growing logic, or a module from writing files.
  - **Layered crates** (reference pattern: one transport-agnostic API crate that Tauri commands only wrap; lower crates cannot depend on it or on Tauri).
- **Choice: B, layered** (ADR 0004). Core, the CLI and MCP are not part of the desktop app, and a root workspace gives one `Cargo.lock`, one `deny.toml` and one lint table for all of them.

```
Cargo.toml                   workspace: members, [workspace.lints], shared versions (moved from apps/desktop/)
Cargo.lock  clippy.toml  deny.toml  rust-toolchain.toml
crates/
  core-ports/                traits FileStore, Watcher, Database, Platform, ImageCodec; their DTOs;
                             CoreError; in-memory FileStore, Watcher, Platform (`memory` feature)
  core/                      purana-core: parsing, visibility, links, index writer, change API,
                             project(), search, generators; generate_world (`testing` feature)
  core-api/                  CoreApi command table, events, DTOs; the session and the core thread;
                             wires the adapters below into core; ts-rs export
  world-fs/                  WorldScope, path validation, read/list/stat;
                             change.rs (the only writer); export grants and staging;
                             adapter.rs: core_ports::FileStore
  index-db/                  rusqlite handles, authorizer, interrupt, limits;
                             adapter.rs: core_ports::Database (world index, and fresh in-memory for tests)
  watch/                     notify → FsEvent / rescan; adapter.rs: core_ports::Watcher
  cli/                       purana binary: check, index, export, mcp
  mcp/                       read-only MCP server (M1 §12)
apps/desktop/
  package.json               tauri CLI scripts; not part of `pnpm test`
  src-tauri/                 crate purana-desktop: builder, #[tauri::command] wrappers, dialogs,
                             asset scheme, navigation lock, capabilities/, tauri.conf.json
  web/                       index.html, main.tsx (mounts @purana/ui)
packages/ui/                 React UI; src/generated/core-api.ts (generated, committed, D-11)
fixtures/parity/             golden fixtures read by both test suites (D-16)
```

  - **Dependency rules** (enforced by cargo-deny `bans`, D-12 item 3):
    - `core-ports` depends on no workspace crate and only on small pure crates (`thiserror`, the OS random generator, `sha2`, `hmac`).
    - `purana-core` depends only on `core-ports` among workspace crates, and on neither `rusqlite` nor `tauri`. It reaches the outside only through the `core-ports` traits. Its tests may dev-depend on `index-db` for the in-memory `Database`; there is no cycle, because `index-db` never depends on `purana-core`.
    - `world-fs`, `index-db` and `watch` depend only on `core-ports` among workspace crates, and not on `tauri`. Only `index-db` depends on `rusqlite`.
    - `core-api` depends on `purana-core`, `core-ports`, `world-fs`, `index-db` and `watch`, and not on `tauri`. It is the only place that wires the real adapters into core.
    - `purana-desktop`, `cli` and `mcp` depend on `core-api` (and `mcp` on the MCP crate, to choose). Only `purana-desktop` depends on `tauri`.
  - Command wrappers contain no logic: parse arguments, send the request to the core thread, map the result. The test-only commands (D-15) live behind a Cargo feature in `purana-desktop`.
  - `packages/adapter-host` is not created. Only `packages/ui`'s core client and `apps/desktop/web` import `@tauri-apps/api`.
  - The root `pnpm test` does not build Rust. `pnpm desktop:check` runs the Rust checks for contributors who have Rust, now from the repo root.
  - **Path updates when the workspace moves** (a follow-up to plan 1 Part A): `scripts/check-allow-locations.mjs` (scans `apps/desktop`), `scripts/desktop-check.mjs` (runs `cargo` there), the ESLint ignores (`apps/desktop/target/**` becomes `target/**`), the paths and working directory in `.github/workflows/desktop-rust.yml`, and D-12 item 1. The rules themselves do not change.
- **Agreed by:** Jethro, 2026-12-03: A, layered, under `apps/desktop/` (Q-7). Replaced by ADR 0004 (Jethro, 2026-12-11): B, layered, at the repo root.
- *Amended (ADR 0004, 2026-12-11): the workspace moved to the repo root (Q-7 re-answered); `shell-api` became `core-api`; `packages/adapter-host` is not created; `crates/core-ports`, `crates/core`, `crates/cli` and `crates/mcp` are new; the dependency rules name `core-ports` and `purana-core`.*

### D-11. The TypeScript/Rust contract: generated bindings, typed errors, parity check

- **Options:**
  - **A. Hand-written types on both sides** (the spike). Trade-off: drift is found only at runtime.
  - **B. `ts-rs`:** derive TypeScript types from Rust DTOs and the error enum; command names and argument shapes come from one Rust table that is also exported. Stable, MIT-licensed (to verify at adoption).
  - **C. `tauri-specta`:** generates typed command wrappers as well as types. Trade-off: its Tauri 2 line has been pre-release for a long time (current status to verify); generated wrappers import `@tauri-apps/api`, which a transport-neutral layer must not (before ADR 0004 that layer was `adapter-host`).
- **Choice: B, `ts-rs`**, subject to the licence check (`scripts/check-licenses.mjs` and cargo-deny). C is rejected: its generated wrappers import `@tauri-apps/api`, its Tauri 2 line has been pre-release for a long time, and the command table is checked by hand anyway (ADR 0004, decision 5).
  - **What is generated:** the `CoreApi` command argument and result types, the event type, every DTO, `CoreError` (as `{ code, message, path? }`), `Problem` and `ProblemCode`, and the command name list, from `core-api` (D-16).
  - **Generated file:** `packages/ui/src/generated/core-api.ts`, committed. If `ts-rs` cannot write all types into one file, it writes `packages/ui/src/generated/core-api/` with an `index.ts` (to verify at adoption).
  - **Parity check in CI:** regenerate, then `git diff --exit-code`. A second test asserts that `core-api`'s command table, the `build.rs` command list and the capability permissions name exactly the same commands.
  - **Typed error codes.** `CoreError` serialises as `{ code, message, path? }` with stable dotted strings. The codes live in `core-ports` with `CoreError` (D-16 item 4); `core-api` only maps them to the wire. The codes from the plans stay as they are: `fs.not_found`, `fs.outside_world`, `fs.unportable_name`, `fs.reserved_path`, `world.none_open`, `world.root_refused`, `db.writer_busy`, `db.denied`, `db.sql`, `db.query_timeout`, `db.integer_out_of_range`, `db.unknown_handle`, `ipc.payload_too_large`, `export.not_granted`, `export.grant_refused`, `io.other`. Core adds its own (D-16), and core's problem codes (M1 §14, `packages/core/src/problems.ts`) are generated too. The UI branches on codes, never on message text. Messages never contain absolute paths outside the world.
- **Agreed by:** Jethro, 2026-12-03: B, with `ts-rs` (Q-8).
- *Amended (Jethro, 2026-12-09): added `db.sql` for an ordinary SQL error (a syntax error, a constraint failure). The export codes `export.not_granted` and `export.grant_refused` are defined in `world-fs`.*
- *Amended (ADR 0004, 2026-12-11): kept with `ts-rs` (Q-8), now generating `CoreApi` commands, events and DTOs into `packages/ui/src/generated/core-api.ts` instead of shell primitives into `packages/adapter-host`. `ShellError` became `CoreError`; error codes add core's codes and problem codes. `adapter-host`'s code mapping is gone.*

### D-12. Deterministic checks for the Rust side

- **Options:** rely on review (A), or encode the rules as checks (B).
- **Choice (recommended): B.** All run in CI on macOS, Windows and Linux and fail the build:
  1. **Workspace `[lints]` table** in the root `Cargo.toml`, inherited by every crate (`[lints] workspace = true`):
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
     - **For `purana-core` in addition:** everything in `std::fs`, `std::net` and `std::process`, plus `std::env`, `std::time::SystemTime::now` and `std::time::Instant::now`: "Core reaches the outside only through its traits; time and randomness come from `Platform`." Where a whole type must go, `disallowed-types` is used (`std::fs::File`, `std::net::TcpStream`, `std::process::Command`). A crate-level `crates/core/clippy.toml` holds these; whether it replaces or extends the workspace file is to verify (if it replaces, it repeats the workspace list). `purana-core` has no allowed exceptions outside test code.
     The allowed exceptions are: a module-level `#![allow(clippy::disallowed_methods)]` in exactly `world-fs/src/change.rs`, `world-fs/src/read.rs` and the config-store module; an item-level `#[allow(clippy::disallowed_methods, reason = "…")]` on named functions in `world-fs/src/scope.rs` and `index-db/src/open.rs`, each with an enumerated set of calls it may make (a module-level allow in those files is refused); and test code (files under `tests/` and `#[cfg(test)]` items). A small script fails CI if that allow appears anywhere else, or if a permitted function calls anything outside its set.
  3. **cargo-deny** (`deny.toml`): licences mirror `scripts/check-licenses.mjs`, with the additions the spike needed and documented (`Unicode-3.0`, `Zlib`, the `target-lexicon` exception in `spikes/tauri-shell/src-tauri/deny.toml`); `bans` denies `tauri-plugin-fs`, `tauri-plugin-shell`, `tauri-plugin-sql`, `tauri-plugin-http` and `tauri-plugin-process`, and restricts `tauri` to `purana-desktop`; `rusqlite` and `tauri` are forbidden as dependencies of `purana-core` (through `wrappers` or per-crate bans; the dev-dependency on `index-db` for core's SQL tests is allowed, through `exclude-dev` or an equivalent, to verify), so core reaches the outside only through its traits; `advisories` fails on RustSec advisories, and an `ignore` entry is allowed only with a reason, the dependency path that brings it in and a review date; `sources` allows crates.io only.
  4. **Capability and CSP config test** (a Rust integration test that parses `tauri.conf.json` and `capabilities/*.json`): only `allow-<own command>` and the two event permissions; no forbidden prefix from D-2; each capability names exactly one window; no `remote`; `withGlobalTauri == false`; `dragDropEnabled == false`; CSP contains every directive in D-2 and no `unsafe-eval` and no `unsafe-inline` in `script-src`; `dangerousDisableAssetCspModification` absent; the release config enables no test capability.
  5. **proptest for confinement:** for arbitrary segment lists (including `..`, `.`, empty, NUL, `\`, `:`, device names, trailing dots and spaces, Unicode look-alikes, percent-encoding), `resolve` either errors or returns a path whose canonical form is under the root; on Unix, for random trees with symlinks (inside, outside, chains, loops, dangling), no successful read or write touches a file outside the root. The adversarial cases from ADR 0002 ("Other findings") become fixed regression tests.
  6. **`cargo fmt --check`**, **`cargo clippy --workspace --all-targets --all-features -- -D warnings`**, and `cargo test` (or `cargo nextest run`) for every crate.
- **Agreed by:** Jethro, 2026-12-03: as recommended.
- *Amended (Jethro, 2026-12-09): item 2 adds `scope.rs` and `open.rs` as item-level allow locations and the test-code rule; item 3 allows an advisory ignore only with a reason, dependency path and review date.*
- *Amended (ADR 0004, 2026-12-11): item 1's lint table is in the root `Cargo.toml` (D-10). Item 2 adds `std::fs`, `std::net`, `std::process`, environment and clock calls for `purana-core`. Item 3 forbids `rusqlite` and `tauri` as dependencies of `purana-core`. CI runs these on every PR that touches `crates/**`, `apps/desktop/src-tauri/**` or the root Cargo files.*

### D-13. Memory: what M1 promises after the failed gate

The facts (ADR 0002, "Results: macOS"): the spike **failed** the idle-memory gate on macOS: 231.9 MB (median launch, `phys_footprint`) against a 64.5 MB limit; Electron measured 128.9 MB. Tauri's launches ranged from 163.9 to 251.0 MB. The Rust process is about 53 MB; the gap is WebKit's WebContent process. Tauri's non-WebContent processes alone exceed 64.5 MB, so the 0.5x gate cannot be met on macOS whatever the core does ("The macOS floor"). Peak working memory was not measured. Windows and Linux were not measured. The maintainer accepted Tauri anyway (ADR 0002, "Decision").

- **Options:**
  - **A. No memory target.** Trade-off: regressions go unnoticed.
  - **B. A comparative gate against Electron.** Trade-off: the Electron baseline is gone; a ratio to a shell we do not ship is not useful.
  - **C. An absolute per-OS budget used as a regression bar,** set from re-measured numbers.
- **Choice (recommended): C, in four steps.**
  1. **Fix the harness** before any new number counts (ADR 0002, "Next measurements"): attribute WebKit helper processes by responsible pid, not by start time; make `comparable` check architecture and build mode; capture **peak working memory during the rebuild**, not only idle.
  2. **Apply the cheap fixes and re-measure on macOS:** with core in Rust (ADR 0004), this is benchmark B4 (G-11), which also reports the Rust process. Report idle and peak with before values (231.9 MB idle median). Whether this helps is a hypothesis (ADR 0002 calls it one), not a promise.
  3. **Measure Windows (private working set) and Linux (PSS)** with the `spike-shell` workflow or its successor, once the repo has a CI remote.
  4. **Set the budget** per OS at the re-measured idle median plus headroom (Q-2), for the 10 000-entry synthetic world, and run it as a scheduled CI job that fails above budget plus 10 %. Until step 4, a **provisional macOS idle ceiling of 251 MB** applies: the worst measured launch, a "do not get worse" bar derived from measured values, not a target.
  - The release notes for M1 state the macOS idle figure plainly, measured not projected.
- **Agreed by:** Jethro, 2026-12-03: C. Budget = re-measured idle median + 15 %, blocking releases only (Q-2).
- *Amended (ADR 0004, 2026-12-11): the choice is unchanged. Step 2 named fixes that applied to the worker transport (chunked `runMany`, buffered `entries`); with core in Rust the re-measurement is B4.*

### D-14. End-to-end testing: what replaces M1 §15.4 "Playwright (Electron)"

The constraint: Playwright cannot drive a Tauri window. The official `tauri-driver` WebDriver server supports **Windows and Linux only, not macOS** (side spec §6). On macOS, third-party options exist, such as an embedded WebDriver server compiled into a test build of the app and driven by WebdriverIO; its maturity and maintenance are to verify.

- **Options:**
  - **A. Real-app tests on all three OSes:** `tauri-driver` on Windows and Linux, an embedded driver on macOS. Trade-off: the macOS path is unverified, third-party, and puts a WebDriver server into a build of the app; that build must never ship (D-15).
  - **B. Layered:** full flows in a browser page; real-app smoke tests with `tauri-driver` on Linux and Windows CI; the real Rust exercised headless on all three OSes; macOS real-app coverage by a manual checklist.
  - **C. Browser-only tests.** Trade-off: never exercises the real shell, bridge or capabilities.
- **Choice (recommended): B.**
  1. **Flows (the M1 §15.4 list)** run in Playwright against the UI served by Vite, with the **core stand-in** in place of core (Q-19: recommended, a fixture-backed `CoreApi` stand-in in TypeScript, typed by the generated bindings), in **Playwright Chromium and Playwright WebKit** builds. Each flow runs an axe scan and finds elements by role and label (M1 §18.2 item 8). WebKit here is close to, but not the same as, macOS WKWebView and Linux WebKitGTK.
  2. **Real Rust, all three OSes:** `cargo test` runs core's tests, the trait contract tests against `world-fs`, `index-db` and `watch` (G-1), and the differential parity test (D-16). A small **in-app IPC smoke run** (the spike's method, side spec §7) starts a test build, calls a fixed set of `CoreApi` commands through `invoke` (open a synthetic world, list, get, edit, search once available), checks the events, writes a JSON result and exits non-zero on failure (Linux under `xvfb`).
  3. **Real-app smoke tests on Linux and Windows CI** with WebdriverIO and `tauri-driver`: launch, open a synthetic world, create an entry, edit and save, rename with link rewrite, undo, export with the confirmation dialog, and check that navigation to an external URL is blocked.
  4. **macOS:** a written manual checklist for each release candidate (the same smoke flows plus CJK IME input and right-to-left text, M1 §17), with screenshots attached to the release PR as evidence.
  5. **macOS embedded WebDriver evaluation** (Q-3): a time-boxed trial in M1 of a third-party embedded WebDriver on macOS, compiled only into a test build behind a Cargo feature (D-15) and never into a release build. If it proves reliable, the macOS smoke tests move from the manual checklist into CI.
  - Why B: it uses only tools that are verified to work today; it covers the risky part (the Rust surface) on all three OSes automatically; it does not put a WebDriver server into anything near a release build. A (embedded driver on macOS) can be added later without changing B (Q-3).
- **Agreed by:** Jethro, 2026-12-03: B, plus the macOS driver evaluation (item 5, Q-3).
- *Amended (ADR 0004, 2026-12-11): item 1 uses the core stand-in instead of the TypeScript core in a worker. Item 2 became `cargo test` plus a small in-app IPC smoke run; the in-app JavaScript contract run is dropped.*

### D-15. Spike-only and test-only code in production builds

- **Options:** separate test binary (A); Cargo feature in the same crate, plus a release check (B).
- **Choice (recommended): B.**
  - The spike's `spike_exit`, `spike_report`, `spike_reset_temp_world`, `spike_config` and the `PURANA_SPIKE_WORLD` variable are not carried over (ADR 0002 MUSTs). Their test equivalents live behind a Cargo feature (`contract-run`), are registered only when that feature is on, and are granted by a capability file that only the test config (`tauri.test.conf.json`, merged with `--config`) enables.
  - CI builds the release app without features and checks that the generated ACL and the binary's command table contain no test command.
- **Agreed by:** Jethro, 2026-12-03: as recommended.

### D-16. The Rust core

ADR 0004 moves core into a Rust crate, `purana-core`, that runs in the Tauri process. This decision adopts the ADR's "Decided before parallel work starts" as written and makes it concrete enough for the core-port plan. Names below are the contract for that plan's **Interfaces** blocks; a plan may add to them but does not rename them.

- **Options:** the D-1 options. ADR 0004 "Options weighed" measures them, together with two variants of D (Rust index and search only; Rust core as WebAssembly in the worker), which it rejects.
- **Choice: D-1 option D, all of core in Rust, with the web UI.** It is the only option that removes both measured costs (IPC on the hot path and core's memory in WebContent) without keeping core's rules in two languages. (ADR 0004's table calls this option C; this spec uses D-1's letter throughout.)

**1. Crates.** The layout and dependency rules are in D-10. Inside `purana-core`, modules mirror `packages/core/src`, so a reviewer can map a TypeScript module and its tests to the Rust module one to one:

```
crates/core-ports/src/
  lib.rs            FileStore, Watcher, Database, DbConnection, InterruptHandle, Platform, ImageCodec,
                    FsEvent, FileInfo, Value, Rows, QueryLimits, Mode
  error.rs          CoreError and its codes
  memory/           in-memory FileStore, Watcher, Platform (`memory` feature)
crates/core/src/
  lib.rs
  problems.rs       Problem, ProblemCode, Severity
  text.rs           utf16_cmp, Utf16Key, Utf16Index (byte ↔ UTF-16 offsets), fold_key
  json_text.rs      json::Value (ordered) and the one JSON text writer
  time.rs           ISO 8601 formatting as Date.prototype.toISOString()
  ids/ulid.rs
  parse/frontmatter.rs
  markdown/         parse.rs, wikilink.rs, comments.rs, blocks.rs (top-level block ranges)
  visibility/       audience.rs, regions.rs
  templates/template.rs
  world/            settings.rs, classify.rs, entry_facts.rs, load.rs
  links/resolve.rs
  index/            schema.rs, writer.rs, incremental.rs, world_index.rs
  testing/          generate_world; sha256 vectors; the trait contract suites
                    (behind the `testing` Cargo feature, used by tests and benches only)
```

The traits sit in their own small crate, `core-ports`, so that the adapters (`world-fs`, `index-db`, `watch` and the in-memory ones) depend only on `core-ports`. `purana-core` can then dev-depend on `index-db` for its SQL tests without a dependency cycle (D-10).

Later M1 features (change API, `project()`, search, export, generators, MCP tools) are new modules in the same crate, written in Rust only.

**2. Traits.** Core's API and its traits are synchronous. The TypeScript `async` methods become plain functions returning `Result`; `FileStore.list`'s async iterable becomes a returned `Vec`; `Disposable` becomes a guard that stops on drop. Sketch (the core-port plan's Foundations task fixes the exact signatures):

```rust
pub struct FileInfo { pub path: String, pub size: u64, pub mtime_ms: i64 } // integer ms, rule in item 8

pub trait FileStore: Send {
    /// Recursive; regular files only; world-relative POSIX paths; UTF-16 order per folder (D-8 item 5).
    fn list(&self, dir: &str) -> Result<Vec<FileInfo>, CoreError>;
    /// Case-exact. `Err(CoreError::NotFound { .. })` when missing.
    fn read(&self, path: &str) -> Result<Vec<u8>, CoreError>;
    fn write_atomic(&self, path: &str, data: &[u8]) -> Result<(), CoreError>;
    fn rename(&self, from: &str, to: &str) -> Result<(), CoreError>;
    fn remove(&self, path: &str) -> Result<(), CoreError>;
    fn mkdirp(&self, path: &str) -> Result<(), CoreError>;
    fn stat(&self, path: &str) -> Result<Option<FileInfo>, CoreError>;
}

pub enum FsEvent { Add(String), Change(String), Unlink(String), Rescan(String) } // "" = whole world

pub trait Watcher: Send {
    /// `sink` is called from the watcher's own thread. Dropping the guard stops watching.
    fn watch(&self, root: &str, sink: Box<dyn Fn(FsEvent) + Send>) -> Result<WatchGuard, CoreError>;
}
pub struct WatchGuard(Box<dyn std::any::Any + Send>);

pub enum Mode { ReadWrite, ReadOnly }
pub enum Value { Null, Integer(i64), Real(f64), Text(String), Blob(Vec<u8>) }
pub struct Rows { pub columns: Vec<String>, pub rows: Vec<Vec<Value>> }
/// `max_bytes`: result size cap (1 MB for query blocks and MCP, D-5 item 5, M1 §12.3).
pub struct QueryLimits { pub timeout_ms: Option<u32>, pub max_rows: Option<u32>, pub max_bytes: Option<u32> }

pub trait Database: Send {
    type Conn: DbConnection;
    /// The open world's `.purana/index.sqlite`; the implementation derives the path (plan 2 Task 1).
    fn open_index(&self, mode: Mode) -> Result<Self::Conn, CoreError>;
    fn open_memory(&self) -> Result<Self::Conn, CoreError>;
    /// Deletes the reserved index files so core can rebuild (D-5 item 7). Only on core's explicit call.
    fn reset_index(&self) -> Result<(), CoreError>;
}

/// Callable from any thread: the core thread cannot interrupt its own running query.
pub trait InterruptHandle: Send + Sync {
    fn interrupt(&self);
}

/// Shared between core and `core-api`. `core-api` creates it and passes it to core at construction;
/// core registers each connection's handle on open and removes it on close; `core-api` calls
/// `interrupt_all` from its own thread on `world_close`, app exit or a query timeout.
pub struct InterruptRegistry { /* Mutex<HashMap<ConnId, Box<dyn InterruptHandle>>> */ }
impl InterruptRegistry {
    pub fn new() -> std::sync::Arc<Self>;
    pub fn register(&self, handle: Box<dyn InterruptHandle>) -> ConnId;
    pub fn remove(&self, id: ConnId);
    pub fn interrupt_all(&self);
}
pub trait DbConnection: Send {
    fn exec(&self, sql: &str) -> Result<(), CoreError>;
    fn run(&self, sql: &str, params: &[Value]) -> Result<u64, CoreError>;
    /// Once per row, all or nothing; nests inside `transaction`.
    fn run_many(&self, sql: &str, rows: &[Vec<Value>]) -> Result<u64, CoreError>;
    fn all(&self, sql: &str, params: &[Value], limits: QueryLimits) -> Result<Rows, CoreError>;
    /// Registered in the `InterruptRegistry` when the connection opens (rusqlite's `InterruptHandle`).
    fn interrupt_handle(&self) -> Box<dyn InterruptHandle>;
    fn transaction<T>(&self, f: impl FnOnce(&Self) -> Result<T, CoreError>) -> Result<T, CoreError>
    where Self: Sized;
    fn close(self) -> Result<(), CoreError> where Self: Sized;
}

pub trait Platform: Send {
    fn sha256(&self, data: &[u8]) -> String;                   // lowercase hex
    fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> String;  // lowercase hex
    fn random_bytes(&self, n: usize) -> Result<Vec<u8>, CoreError>; // OS generator
    fn now_ms(&self) -> i64;                                   // Unix epoch milliseconds
}

pub enum ImageKind { Png, Jpeg, Webp }
pub trait ImageCodec: Send {
    /// Export only. Drops all metadata (M1 §10.3).
    fn reencode(&self, data: &[u8], kind: ImageKind) -> Result<Vec<u8>, CoreError>;
}
```

- Core is generic over these traits (static dispatch). `Database.open(path | ':memory:')` becomes `open_index` and `open_memory`, so core no longer chooses the index path (`IndexDeps.indexPath` goes away).
- **Real implementations** are one `adapter` module each in `world-fs` (`FileStore`), `index-db` (`Database`) and `watch` (`Watcher`), each depending only on `core-ports`. `Platform` lives in `core-ports` (`sha2`, `hmac`, the OS generator). `ImageCodec` arrives with the export plan (an image crate; licence to verify). Errors map to `CoreError` by code (`fs.not_found` → `NotFound`), never by message. `core-api` only wires them together.
- **In-memory implementations** of `FileStore`, `Watcher` and `Platform` are in `core-ports` behind the `memory` feature. The in-memory `Database` is `index-db`'s test adapter (the same SQLite engine, as M1 §15.1 requires), reached from core's tests through a dev-dependency (D-12 item 3). Its `open_index(ReadWrite)` returns a **fresh, empty in-memory database on every call**, as the TypeScript tests get from `indexPath: ':memory:'` (each `node:sqlite` open of `:memory:` is a new database); its `open_index(ReadOnly)` is refused, as `adapter-node` refuses `:memory:` read-only (`database.ts:228`); `reset_index` is a no-op. This test helper lives in `index-db`'s adapter module behind a `test-support` feature. Because of that, three `Database` contract checks run only against the real `index-db` adapter on a temporary world: persistence across opens, read-only opens (including a read-only handle seeing the writer's commits), and `reset_index`.
- **The export plan adds an export-staging trait** to `core-ports` (over `world-fs` grants and staging, D-6 item 5). Until then core has no export I/O.
- **Contract tests** (G-1): one generic test suite per trait in `purana-core`'s `testing` module, run against the in-memory implementations in `crates/core` and against the real adapters in `crates/core-api/tests`, on all three OSes. The 14 `file-store.contract.ts` checks carry over with recognisable names, plus list order with a non-BMP name (MUST 14), rescan reconciliation (D-7) and the `stat`-on-`ENOTDIR` rule (D-3).

**3. The core thread.** Tauri runs core on one dedicated thread that owns the world session (open scope, index connection, watcher guard, journal state, self-write map). Reason: `rusqlite` and `std::fs` are synchronous, and core needs no async runtime.

- `core-api` starts the thread and owns its inbox, a `std::sync::mpsc` channel. A message is a command with a reply callback, a watcher event, or shutdown. The thread handles messages one at a time, so commands and file events are seen in one order. Before an incremental update it drains the file events already queued and handles them as one batch.
- The Tauri wrappers are `async` commands, because Tauri runs a non-`async` command on the main thread. Each wrapper sends the command and awaits a one-shot reply, so the main thread never blocks. The reply callback is a plain `FnOnce`, so `core-api` stays free of any async runtime; `purana-desktop` completes it with Tauri's runtime, and the CLI with a plain channel.
- Core events go out through an `EventSink` trait (`fn emit(&self, event: CoreEvent)`); `purana-desktop` implements it with Tauri's `emit` on `purana://core`.
- A long operation (a rebuild) runs on the core thread and reports progress events; commands queue behind it. `world_close` and app exit set a cancel flag that the rebuild checks between files, call `InterruptRegistry::interrupt_all` from the calling thread (the registry is an `Arc`, `Send + Sync`, given to core by `core-api` at construction; core registers every connection on open and removes it on close), then queue the close. Whether a second, read-only query thread is needed during a rebuild is decided from B1 and B5, not assumed.

**4. Errors and problems.** Errors are failures to do what was asked; problems are findings about the world, returned as data.

```rust
pub enum CoreError {
    NotFound { path: String },                    // fs.not_found (distinct, as FileNotFoundError today)
    Fs { code: FsCode, path: String },            // fs.outside_world | fs.unportable_name | fs.reserved_path
    EntryNotFound { id: String },                 // entry.not_found
    NoWorld,                                      // world.none_open
    NotAWorld,                                    // world.not_a_world (no purana.yaml)
    RootRefused,                                  // world.root_refused
    Db { code: DbCode, detail: String },          // db.writer_busy | db.denied | db.sql | db.query_timeout | ...
    Export { code: ExportCode },                  // export.not_granted | export.grant_refused
    EditInvalid { detail: String },               // edit.invalid (overlapping or out-of-range block edits)
    PayloadTooLarge,                              // ipc.payload_too_large
    Io { detail: String },                        // io.other
}
impl CoreError { pub fn code(&self) -> &'static str { /* stable dotted code */ } }
// Serialize is written by hand: { "code": "...", "message": "...", "path"?: "..." }

pub enum Severity { Error, Warning, Info }
pub struct Problem {
    pub path: String,
    pub code: ProblemCode,          // the strings of packages/core/src/problems.ts, plus file.hard-linked
                                    // and file.unportable-name (D-6)
    pub severity: Severity,
    pub message: String,
    pub start_offset: Option<u32>,  // UTF-16 units from the start of the BOM-less file text,
                                    // as problems.start_offset (writer.ts adds bodyStart)
    pub data: Option<json::Value>,  // written with the item 8 JSON writer
}
```

- Codes are stable and never renamed. `CoreError` and every code live in `core-ports`, because the traits return it; a new code is added there with a test. `core-api` only maps errors to the wire shape. `entry.not_found`, `world.not_a_world` and `edit.invalid` are new; the rest are the D-11 list. `Problem` lives in `purana-core`. The existing spellings stay as they are (error codes use `_`, problem codes use `-`, as today).
- `detail` and `message` are sanitised: no absolute path outside the world, and no hidden content in player-facing contexts.
- `Problem` matches the `problems` table column for column. Internal control flow (the TypeScript `NeedsRebuild`) is a private type, not a `CoreError`.
- A conflict at save time (M1 §7.4) is an outcome of `entry_apply_edit`, not an error.

**5. `core-api` owns the command and event list.** Its command table is the single list. The Tauri wrappers, the `build.rs` command list and the capability file are checked against it (D-11 parity test). Commands marked "session" are implemented in `purana-desktop`, because they need native dialogs or the system browser, but are declared in `core-api` like the rest. Initial table, for what the M1 UI needs now:

| Command | Arguments → result | Kind | Available after |
|---|---|---|---|
| `world_pick` | none → `WorldOpened \| null` (`worldId`, `displayName`); starts indexing | session | core-port Index group + plan 3 |
| `world_reopen` | `{ worldId }` → `WorldOpened`; starts indexing | session | same |
| `world_recent` | none → `RecentWorld[]` | session | same |
| `world_close` | none → `null` | session | same |
| `open_external` | `{ url }` → `null` (D-2 item 6) | session | plan 3 |
| `index_status` | none → `IndexStatus` (`indexing` \| `ready` \| `failed`, last `SyncReport`) | core | Index group |
| `problems_list` | `{ path? }` → `Problem[]` | core | Index group |
| `entries_list` | `{ template?, tag?, limit (≤ 500), cursor? }` → `Page<EntrySummary>` (`id`, `title`, `path`, `template`, `tags`) | core | Index group |
| `entry_get` | `{ id }` or `{ path }` → `EntryView` (`id`, `path`, `title`, `template`, `visibility`, `fields`, `text`, `bodyStart`, `blocks: BlockRange[]`, `sha256`, `problems`). `path` reaches a file quarantined for a duplicate id, which shares its id with the canonical file (`load.ts`, `resolveDuplicateIds`) | core | Index group |
| `links_get` | `{ id }` → `LinksView` (outgoing links, backlinks, relations in both directions) | core | Index group |
| `entry_apply_edit` | `BodyEdit` → `SaveOutcome` (`saved` with new `sha256` and `blocks` \| `unchanged` \| `conflict`) | core | change-API plan |
| `search` | `{ query, limit (≤ 50) }` → `SearchHit[]` | core | search plan |
| `query_run` | `{ sql }` → `QueryResult` (read-only handle, D-5 items 4–5) | core | query-block plan |

Events, one tagged union `CoreEvent` on `purana://core`: `index_progress { done, total }`, `indexed { report }`, `entries_changed { ids, paths }`, `problems_changed`, `saved { entryId, sha256 }`, `conflict { entryId, path }`, `world_closed { reason }`.

Later plans add commands (fields edit, create, rename, delete, undo, templates, generators, "View as player", export, imports) to the same table; each new command is one row, one wrapper, one `build.rs` entry and one capability permission, checked by the parity test.

**6. Bindings.** `ts-rs` (D-11) writes `packages/ui/src/generated/core-api.ts` from `core-api`, committed, regenerated and diffed in CI. DTO rules:

- Struct fields are camelCase. Enums are internally tagged with `type`; variant tags are snake_case (`index_progress`) and the variants' fields camelCase, through serde's `rename_all = "snake_case"` plus `rename_all_fields = "camelCase"`. Whether `ts-rs` honours `rename_all_fields` is to verify at adoption; if it does not, each variant carries its own `#[serde(rename_all = "camelCase")]`, which it does honour (to verify with the same test). The bindings parity test catches any drift.
- `CoreError` has a hand-written `Serialize` producing `{ code, message, path? }`, and a matching hand-declared TypeScript type, so the wire shape does not depend on the enum's layout.
- `ts-rs` maps `i64` and `u64` to `bigint`. DTOs use `u32`, `i32` or `f64` where they can; an `i64` field (for example `mtimeMs`) is marked `#[ts(type = "number")]` and stays within ±(2^53 − 1), the D-5 item 6 policy.
- `json::Value` is declared by hand as `JsonValue` (`null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }`).

**7. Markdown: one authority for block boundaries.** Core parses the body with a Rust parser (`comrak`, with GFM and source positions; Q-22) plus Purana's own extensions (wikilinks, embeds, tags, visibility markers, callouts, raw nodes).

- **How Purana's own syntax is parsed (Q-22, answered: `comrak`).** In the TypeScript core, only wikilinks and embeds are a parser extension (a custom micromark tokenizer, `wikilink.ts`); `%% comments %%` (`comments.ts`) and visibility markers (`regions.ts`) are line and text passes outside the parser, and tags are a pattern over text nodes (`parse.ts`). comrak recognises wikilinks and embeds itself; core's pass over its wikilink nodes applies the TypeScript rules (Q-22).
- **Core decides top-level block boundaries.** The editor keeps a TypeScript parser (micromark/mdast) only to render and serialise the contents of one block, never to decide where a block starts or ends.
- **`BlockRange { blockIdx: u32, start: u32, end: u32, kind: BlockKind }`.** `blockIdx` numbers the top-level markdown blocks of one parse, from 0 with no gaps. Offsets are UTF-16 code units, half-open, from the start of the file text with the BOM removed, the same base as `bodyStart` and `problems.start_offset`. They are **not** the base of `blocks.start_offset` and `links.start_offset`, which count from the body start (`writer.ts` stores region and link offsets as is and adds `bodyStart` only for problems). The `blocks` table is also a different thing: its rows are visibility regions, and their `ord` has gaps where markers were skipped. `kind` is the block's node type, or `raw` for an opaque block (M1 §8.2). Text between blocks belongs to no block.
- **Conversion happens in core**, once per file, through `text::Utf16Index`. A surrogate pair counts as two units, and no offset ever falls inside a pair. Core works in bytes internally; every offset that leaves core (to the UI or into the index) is UTF-16.
- **Saving sends only dirty blocks.** `BodyEdit { entryId, baseSha256, edits }`, where each edit is `replace { blockIdx, markdown }`, `insert { afterBlockIdx, markdown }` (`afterBlockIdx` null for the start of the body) or `delete { blockIdx }`.
  - `baseSha256` is the SHA-256 of the raw file bytes (BOM and line endings included), the same value as `files.sha256`. If the file on disk no longer matches, the result is `SaveOutcome::conflict` and nothing is written.
  - Every `blockIdx` refers to the blocks of the base text, the ranges that came with `baseSha256`, never to positions after an earlier edit in the same request.
  - A block may be the target of at most one `replace` or `delete`. Two edits on the same block, an index out of range, or an `insert { afterBlockIdx: k }` where block `k` is deleted in the same request, are refused with `edit.invalid`, and nothing is written. Several `insert`s after the same block are applied in the order sent.
  - **Separators.** Core keeps every clean block as it was. After the edits are applied, any two neighbouring blocks where at least one side was inserted, replaced, or next to a deleted block are separated by exactly one blank line (M1 §8.2 step 3), using the file's line ending. Every separator between two untouched blocks stays byte-identical. The text before the first block and after the last block stays as it was, unless that block was deleted.
  - **Deleting the only block** leaves an empty body: the frontmatter and its closing fence are kept, and the file ends with exactly one line ending.
  - Core then restores the file's BOM and line endings (M1 §7.2), writes only if the bytes changed (M1 §8.2 step 4), re-parses, and returns the new `blocks`.
- **Fixtures:** `fixtures/parity/markdown/<case>.md` with `<case>.blocks.json` (expected ranges). Cases cover visibility markers (nested, malformed, unclosed), callouts, raw nodes (HTML, footnotes, math, `%% comments %%`, reference definitions), lists and their continuation, setext headings, fenced code containing marker-like lines, CRLF, BOM, CJK and non-BMP text. Rust checks core's ranges against them. TypeScript checks that micromark's top-level positions, converted, give the same ranges (a mismatch flags a slice the editor may render differently) and that load → save with no edits writes nothing.

**8. One rule for each known source of mismatch.** Each rule has golden fixtures in `fixtures/parity/` that both suites read, and one helper in core that every caller uses.

| Source | Rule | Fixtures |
|---|---|---|
| JSON text (`entries.fields`, `templates.def`, `problems.data`; change detection compares this text, `incremental.ts:354`) | One writer, `json_text::to_string`, that produces exactly what `JSON.stringify(value)` produces with no indent. **Key order** is JavaScript's own-property order: keys that are canonical array indices (`"0"` to `"4294967294"`) first, in ascending numeric order, then all other keys in insertion order (YAML source order, or the TypeScript construction order for `templates.def`). Properties that are `undefined` in TypeScript are omitted; `null` is written. **Numbers** use ECMAScript `Number.prototype.toString`: shortest round-trip digits, `1e+21` exponent form from 1e21 up and below 1e-6, `-0` as `0`, `NaN` and infinities as `null`. **Strings** escape `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t`, other characters below U+0020 as lowercase `\u00xx`, and nothing else (no `/`, no non-ASCII, no U+2028/U+2029). **Lone surrogates:** a JavaScript string can hold one (from a YAML escape such as `"\ud800"`) and `JSON.stringify` writes it as lowercase `\udxxx`; a Rust `String` cannot hold one, so core's YAML reader turns it into U+FFFD. This is a known, accepted difference. Lone surrogates are kept out of the differential worlds (`generateWorld` never emits them), and a dedicated fixture pins each side's result. Invalid UTF-8 in a file decodes to U+FFFD in both cores (`TextDecoder` and `from_utf8_lossy` both replace maximal subparts), and a fixture checks that. `serde_json` is not used for these columns. | `json-text/` |
| Time (`files.mtime_ms`, `entries.mtime_ms`, `meta.built_at`) | `mtime_ms` is **integer milliseconds** in both cores, computed in integer arithmetic: the nanosecond timestamp divided by 1 000 000, truncating toward zero, in `world-fs`, and `stat(path, { bigint: true }).mtimeNs / 1000000n` in `adapter-node` (BigInt division also truncates toward zero; `Math.floor(stat.mtimeMs)` is not used, because the float `mtimeMs` can already be rounded). It is stored as SQLite `INTEGER`, the type the schema already declares. `built_at` is `Platform::now_ms()` formatted like `Date.prototype.toISOString()` (`YYYY-MM-DDTHH:mm:ss.sssZ`, UTC, three fraction digits; years outside 0–9999 as `±YYYYYY`). In parity runs both platforms return the same fixed `now`. This changes plan 1 Task 9's `mtime_ms: f64` (Q-21). | `time/` |
| Sort order (`FileStore.list`; `.sort()` in `resolve.ts`, `audience.ts`, `template.ts`; `byCodePoint` in `incremental.ts`) | UTF-16 code-unit order everywhere, through `text::utf16_cmp`. No string sort in core uses `str`'s own `Ord`. A string-keyed map whose iteration order can be observed uses a `Utf16Key` wrapper, never `BTreeMap<String, _>`. | `string-order/` |
| Case folding and Unicode tables (`normaliseKey` in `resolve.ts`, `entry-facts.ts`; the `\p{L}` tag pattern in `parse.ts`) | `text::fold_key(s)` = full Unicode lowercase of the NFC form, locale-independent, including the final-sigma rule as JavaScript applies it. The tag pattern uses Unicode classes. Each runtime's Unicode version is recorded in the parity report. Fixtures pin a tested set of characters assigned in both runtimes' versions, and those must match exactly. A report-only test lists code points where the two runtimes differ; it prints them and never fails, so a Unicode update is reported, not hidden. | `case-folding/` |
| YAML meaning (frontmatter, `purana.yaml`, templates) | YAML 1.2 core schema, as the `yaml` package reads it today (`parseDocument`, then `toJS()`): `true`/`false` in the core schema's spellings are booleans; `yes`, `no`, `on`, `off`, `y`, `n` are strings; `null`, `~` and empty are null; `0o` octal and `0x` hex integers, and a leading `0` is still decimal; `.inf` and `.nan` are floats; timestamps stay strings; `<<` is an ordinary key (no merge keys); anchors and aliases resolve; non-string keys become strings as `toJS()` makes them; integers beyond ±(2^53 − 1) become the nearest double, as JavaScript reads them; a duplicate key is a parse error (`frontmatter.invalid-yaml`, `settings.invalid` or `template.invalid`). Error messages and positions are not compared. | `yaml/` |

**9. Parity fixtures and the differential test.**

- **`fixtures/parity/`** holds plain files: `worlds/` (small hand-made synthetic worlds, set in *The Shattered Coast*), `dumps/` (expected index dumps of those worlds), `string-order/`, `case-folding/`, `yaml/`, `json-text/`, `time/` and `markdown/`. Vitest and `cargo test` both read them. A fixture change is reviewed like code.
- **`generateWorld` is ported first,** with a test that both generators produce byte-identical worlds for the same seed and size (a hash of every path and byte, recorded in `fixtures/parity/worlds/generated.json`). Every benchmark and differential test depends on it.
- **The differential test:** both cores index the same worlds (the hand-made worlds, `generateWorld` seed 1 at 200 and 10 000 entries, and the round-trip corpus once it exists, M1 §15.2), from the in-memory file store with a fixed `now`. Then both apply the same scripted sequence of changes (add, change, rename, unlink), each followed by an incremental update of the touched paths (TypeScript `updatePaths`), then a final full `sync` on both, and dump after each step. **Rescan is not in the differential sequence:** the frozen TypeScript core has no `rescan` event, so rescan reconciliation is covered by Rust-only tests (D-7).
- **List order and mtimes in parity runs:** the TypeScript memory store lists files in insertion order and gives each write the next integer of a counter as its mtime (`testing/index.ts`, `memoryFileStore`). The Rust memory store lists in the trait's order (per-folder UTF-16, D-8 item 5) and uses the same counter. The harness therefore inserts the files into both stores in the Rust store's list order, so both cores see the same order and the same integer mtimes.
- **The dump:** JSON Lines, one script per side. First `sqlite_master` (`type`, `name`, `sql`) sorted by name, so the DDL must match. Then every table in a fixed order: `meta`, `files`, `entries`, `aliases`, `tags`, `blocks`, `links`, `relations`, `templates`, `generators`, `assets`, `problems`, `fts_words`, `fts_trigram`. Every value carries its SQLite storage class, so `1` (INTEGER) and `1.0` (REAL) differ. Columns that are not compared are left out of the dump before sorting: `problems.message` always, and `start_offset` and `data` of the parser-error codes (`frontmatter.invalid-yaml`, `settings.invalid`, `template.invalid`), because parser messages and error positions differ. Rows are then sorted by their encoded dump line, compared as UTF-8 bytes (memcmp order, the same in both languages), except `aliases` and `tags`, which keep their insertion order within each `entry_id` because `q_entries` aggregates in `rowid` order.
- **What must match:** the dumps byte for byte. So problems match by path, code and severity, and by offset and data except for the parser-error codes.
- **Where it runs:** the hand-made worlds against the committed dumps in both suites on every PR. The generated worlds in one CI job that has Node and Rust, on PRs that touch `crates/core/**`, `packages/core/**` or `fixtures/parity/**`. When `packages/core` is removed, the committed dumps stay as Rust regression fixtures.

**10. Module groups and order.** One core-port plan task per group, so several people can work in parallel. Tests are the behaviour spec: each module's TypeScript tests are translated into Rust first, run red, then made green, with recognisable names.

| Group | Modules (TypeScript → Rust) | Tests to translate | Starts when |
|---|---|---|---|
| Foundations | `adapters` → `core-ports` (traits, `CoreError`, in-memory stores); `problems`; `ids/ulid`; `testing` (memory adapters, `generateWorld`, sha256); new `text`, `json_text`, `time` | `ulid`, `memory-adapters`, `memory-file-store` (with the contract), `generate-world`, `boundary`, `file-not-found-guard`; new fixture tests for item 8 | first |
| Parsing | `parse/frontmatter`, `markdown/parse`, `markdown/wikilink`, `markdown/comments`; new `markdown/blocks` | `frontmatter`, `markdown`; `fixtures/parity/yaml/` and `markdown/` | Foundations' traits and `text` exist; Q-22 answered (markdown crate); Q-17 considered for the YAML reader |
| Model | `visibility/audience`, `visibility/regions`, `templates/template`, `world/settings`, `world/classify`, `world/entry-facts`, `world/load`, `links/resolve` | `audience`, `regions`, `template`, `settings`, `classify`, `entry-facts`, `scan`, `resolve` | Foundations' traits exist; consumes Parsing's types (agreed in the plan's Interfaces blocks) |
| Index | `index/schema`, `index/writer`, `index/incremental`, `index/world-index` | `index-build`, `index-sync`; the differential test | Foundations' traits exist; the differential test needs Parsing and Model done |
| CLI | `adapter-node` (461 lines) and `packages/cli` (163 lines) → `crates/cli` | the CLI tests | Index done; Q-20 answered |

Dependency order inside core: Foundations ← Parsing ← Model ← Index. Foundations goes first; the other groups may overlap once its traits exist, working against the traits and the fixtures. `core-api`'s first commands (the Index-group rows in item 5) follow the Index group. Plan 1 Part B (`world-fs`) and plan 2 (`index-db`) run alongside at the new location.

**11. The TypeScript core during the port.** `packages/core` is frozen at parity start: fixes only, each mirrored in Rust with a fixture or test. It stays until the differential test and B1 to B5 pass (G-11). In-app B2 needs the change API and B3 needs search, so removal also waits for the change-API and search plans. Then `packages/core` is removed, and `adapter-node` and `packages/cli` with the Node CLI (D-9). `bench/index-10k.bench.ts` stays as the TypeScript baseline until then.

- **Agreed by:** Jethro, 2026-12-11 (ADR 0004): D-1 option D, all of core in Rust, and "Decided before parallel work starts". The details in items 1 to 11 are recommended and are approved with this amendment. The time row of item 8 (Q-21) and the parser in item 7 (Q-22) were answered on 2026-12-12.
- *Amended (ADR 0004, 2026-12-11): new decision.*

---

## 6. Why it's safe

### 6.1 The one fact it's safe because of

**The web view can reach the disk and the database only by asking core, through the `CoreApi` commands in `core-api`'s table, and every file operation core makes is confined to the open world (or a granted export folder) by a resolver that fails closed.** The capability config test (D-12 item 4) and the command-table parity test (D-11) prove the web view holds no other permission. The proptest and adversarial regression tests (D-12 item 5) prove the resolver never returns or touches a path outside the root. The SQL authorizer tests (D-5) prove no SQL reaches another file.

*Amended (ADR 0004, 2026-12-11): the web view reaches only `CoreApi` commands, not file and SQL primitives.*

### 6.2 Blast radius

- **Files users already have:** unchanged format. Write semantics are the same contract as `adapter-node`, proven by the shared suites. New: names that are not portable to Windows are refused for new files (D-6), and existing ones raise a problem instead of being silently skipped.
- **The index:** same schema. A different SQLite build writes it (rusqlite's bundled SQLite instead of Node's). It is derived; any reader that cannot use it rebuilds (D-4).
- **Core:** ported to Rust (D-16), same behaviour, proven by the differential parity test. The trait contract tests gain: list order (D-8), rescan reconciliation (D-7). The frozen TypeScript core gets no interface change.
- **`adapter-node`:** one environment variable removed (D-9), and `mtime_ms` read as integer milliseconds from the BigInt `stat` (D-16 item 8, Q-21). Removed with the Node CLI once the Rust CLI and MCP reach parity.
- **Exports:** written through staging and a grant, same output (M1 §10.5). The canary leak suite runs unchanged on the export output.
- **Other docs:** the M1 spec sections listed in §2.2, ADR 0001's "Constraints" paragraph, the roadmap line that still says the first task is a spike confirming `node:sqlite` inside Electron, and the architecture rules list (§7) need follow-up edits after approval.
- **What a text search won't find:** the JSON text of the public views' columns, which must stay byte-identical (D-16 item 8); UTF-16 offsets in the index and in `CoreApi`, while Rust works in bytes (D-16 item 7); string order and case folding that differ between runtimes (D-16 item 8); WebKit and WebView2 behaviour differences in the editor (side spec §6); the memory profile (D-13, B4).
- *Amended (ADR 0004, 2026-12-11): the Core, `adapter-node` and "text search" bullets follow the port; the worker hop and the trust-zone exposure of D-1 A are gone.*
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
| 9 | Bounded IPC payloads | D-8 items 1 and 3 (the kept caps; no SQL crosses IPC, so there is no `runMany` to chunk) | Rust unit: oversize `CoreApi` body → `ipc.payload_too_large`; oversize file read fails cleanly |
| 10 | Chunked `randomBytes` | No longer applies: Rust's `Platform` uses the OS generator (D-8 item 4) | Unit: `random_bytes(200_000)` succeeds |
| 11 | Watcher: rescan on directory events; existence checks on Create/Modify | D-7 | Unit + contract: folder move-in and move-out; create-then-delete burst |
| 12 | Navigation lock: block navigation and new windows | D-2 item 5 | Linux/Windows smoke test; macOS checklist |
| 13 | Policy for integers above 2^53 | D-5 item 6 | Unit: `SELECT 9007199254740993` → `db.integer_out_of_range` |
| 14 | UTF-8 vs UTF-16 order for `FileStore` list sorting | D-8 item 5, inside Rust: one comparator for every string sort in core (D-16 item 8) | Trait contract test: non-BMP name in list order; `fixtures/parity/string-order/` in both suites |

*Amended (ADR 0004, 2026-12-11): MUST 9 is met by the kept D-8 caps; MUST 10 no longer applies; MUST 14 stays, inside Rust.*

**Asset scheme rules** (`purana-asset://`, from the spike's `asset.rs` plus MUST 6): GET only; decode, then confine through `WorldScope`; refuse any dot-segment; serve only image types from an allowlist; send `X-Content-Type-Options: nosniff` on every response and `Content-Security-Policy: sandbox` for SVG; every failure is an empty 404 with no path in the body.

---

## 7. Architecture rules

| Rule | How this design keeps it |
|---|---|
| **Pure core** | **Wording changes:** `purana-core` does no I/O of its own; it reaches the outside only through its traits (`FileStore`, `Watcher`, `Database`, `Platform`, `ImageCodec`). Enforced by clippy `disallowed-methods` and `disallowed-types` (no `std::fs`, `std::net`, `std::process`, environment or clock calls, D-12 item 2) and cargo-deny (no `rusqlite`, no `tauri`, D-12 item 3). Until it is removed, `packages/core` keeps its TypeScript import lint (D-9). |
| **Change API** | Core's change API, now in Rust, is still the only thing that decides writes (M1 §7). World write primitives live in one module, `world-fs::change` (`reset_index` in `index-db` is the one index exception, D-5 item 7), enforced by `disallowed-methods` (D-12). The web view has no write primitive to call; it can only send `CoreApi` commands. |
| **`project()` is the only exit** | Unchanged. Exports are written through staging into a granted folder, from a `ProjectedWorld` only. `open_external` (D-2) carries a URL the user confirms, never world content chosen by code. |
| **Fail-closed visibility** | Unchanged; it lives in core. |
| **Derived index** | Nothing new is stored in the index. `db_reset_index` rebuilds it. Two SQLite builds read one file safely because a reader that cannot use it rebuilds (D-4, D-5). |
| **ULID references** | Unchanged. World ids for recent worlds and export grants are new app-level ids stored outside any world. |
| **Files written only on real change** | Unchanged; core decides. The shell never writes a world file on its own (no metadata files, no thumbnails). |
| **No logic in the UI** | Unchanged. The UI's core client only calls `CoreApi` and holds no decisions; block boundaries are decided by core (D-16 item 7). |
| **Renderer isolation** | Restated for Tauri as D-2: no `fs:*`, `shell:*` or other plugin permissions; minimal per-window capabilities; the web view reaches files, SQLite and the watcher only through `CoreApi` commands; strict CSP; `withGlobalTauri` false; navigation and new windows blocked; paths chosen by native dialogs in Rust. **This rule's wording changes** from Electron settings to the D-2 list. |
| **No native Node modules** (M1 §2.2) | **Wording changes:** no native Node modules anywhere; native code only in the Rust crates (`crates/*` and `apps/desktop/src-tauri`), never in `packages/*`. The TypeScript workspace still installs and tests without any C/C++ or Rust toolchain (G-10). Building the desktop app, the CLI or core needs Rust and the platform C toolchain. |

The wording changes take effect when this spec is approved; the documents that state these rules are updated in the same follow-up change.

*Amended (ADR 0004, 2026-12-11): the "Pure core" and "No native Node modules" rows are rewritten for the Rust core and the root workspace. The "Change API" and "No logic in the UI" rows no longer mention direct primitive access or the bridge.*

---

## 8. Verification plan

- **Checks** (CI on macOS, Windows, Linux):
  - Existing: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`, `pnpm bench`. These must pass on a machine with no Rust toolchain.
  - New, Rust: `cargo fmt --check`; `cargo clippy --workspace --all-targets --all-features -- -D warnings`; `cargo test` (or `cargo nextest run`); `cargo deny check`; the `disallowed_methods` allow-location script; the capability/CSP config test; the release-build ACL check (D-15).
  - New, contract: bindings regeneration plus `git diff --exit-code`; command-table/`build.rs`/capability parity test (D-11); the differential parity test while `packages/core` exists (D-16 item 9).
- **Behaviour tests** (each maps to a goal):
  - G-1: the `FileStore`, `Watcher` and `Database` trait contract tests pass against the in-memory implementations and against `world-fs`, `index-db` and `watch`, on all three OSes; the in-app IPC smoke run passes (D-14 item 2).
  - G-2: config test; smoke test that a navigation attempt and a `window.open` stay in the app; a test that `invoke` of a non-granted command (for example a core window command) is refused.
  - G-3: `world_pick` is the only way to set a root (no command accepts an absolute path, checked from the generated command table); refused roots (`/`, home, the config folder, inside or above it).
  - G-4: authorizer denial tests on read-write, read-only and in-memory handles; a second writer is refused; `.purana/index.sqlite` is refused by every file command and by the asset scheme.
  - G-5: atomic write under injected failure at every step (create, write, fsync, rename) leaves either the old or the new file and no temp file the shell did not create; symlink-swap and hard-link tests; proptest.
  - G-6: the 14 tests in §6.3.
  - Drag and drop (D-2 item 8): a test that the web view never receives a dropped absolute path (the drop reaches the UI only as an import id and file names); dropped files land in `.purana/imports/<id>/` and reach the world only through a journalled change-API change; a dropped folder, an oversize file and a disallowed type are each refused.
  - G-8: the measurement job (D-13) with idle and peak numbers per OS.
  - G-9: Playwright flows in Chromium and WebKit with axe, against the core stand-in; Linux and Windows smoke tests; macOS checklist.
  - G-11: B1 to B5 with their baselines, headless and in-app, on macOS arm64 first, then Windows and Linux.
  - Leak coverage: this spec adds no new way for content to leave the world. The canary leak suite (M1 §15.3) runs unchanged against exports written through the Rust staging commands, and against the "View as player" render backed by the in-memory projected database.
- *Amended (ADR 0004, 2026-12-11): G-1 now names the trait contract tests and the IPC smoke run; G-9 uses the core stand-in; G-11 and the differential parity test are new.*
- **Evidence for reviewers:**
  - CI logs for all three OSes, including the IPC smoke-run JSON and the parity report.
  - The B1 to B5 results with their before values (G-11).
  - Measurement JSON and the compare table, idle and peak, with the before values from ADR 0002 (231.9 MB macOS idle median; 9.8 s rebuild; 70 ms edit; 4.1 MB installer).
  - The macOS manual checklist with screenshots, attached to the PR.
  - The ADR 0003 draft with the passing SQLite checks per OS.

---

## 9. Open questions

| # | Question | Who answers | Status |
|---|---|---|---|
| Q-1 | Accept the core-in-web-view trust model (D-1 A: the web view is one trust zone, the Rust surface is the boundary), or require a separate hidden core web view (D-1 B) before M1 ships? | Jethro | answered (Jethro, 2026-12-03): A: core in a Web Worker; B stays the upgrade path. *Amended (ADR 0004, 2026-12-11): moot. Core runs in Rust (D-1 D); the web view reaches only `CoreApi`* |
| Q-2 | Memory budget (D-13): headroom above the re-measured median, whether the budget blocks merges or only releases, and the provisional macOS ceiling of 251 MB. Also the initial payload caps in D-8 (1 MiB chunks, 8 MiB JSON, 256 MiB per file). | Jethro | answered (Jethro, 2026-12-03): Budget = re-measured idle median + 15 %, blocks releases only; provisional macOS idle ceiling 251 MB; D-8 caps accepted as initial values |
| Q-3 | Is a manual macOS checklist acceptable for M1 real-app coverage (D-14 B), or should an embedded WebDriver on macOS be evaluated now? | Jethro | answered (Jethro, 2026-12-03): B, plus a time-boxed macOS embedded WebDriver evaluation in M1 (D-14 item 5) |
| Q-4 | Adopt `cap-std` for openat-style resolution (D-3), subject to its licence passing cargo-deny and the contract suite passing on Windows? | Jethro | answered (Jethro, 2026-12-03): Yes, if its licence passes cargo-deny and the contract suite passes on Windows; otherwise hardened no-follow opens. Amended (Jethro, 2026-12-09): check `cap-std` on Windows before any confinement or change-primitive code is written (plan 1 Part B). A throwaway probe runs on the GitHub `windows-latest` runner and covers opening the root, no-follow opens through a junction and a directory symlink, rename and remove, `..` refusal and case-insensitive names. If any check fails, the confinement code uses hardened no-follow opens from the start and this row is updated. The contract suite on Windows still runs later |
| Q-5 | `FileStore.list` order: UTF-16 code-unit order (D-8 item 5), or Unicode code-point order (equal to UTF-8 byte order) with a custom comparator in core? | Jethro | answered (Jethro, 2026-12-03): UTF-16 code-unit order |
| Q-6 | Integers above 2^53 in query results: error (D-5 item 6) or return as strings? | Jethro | answered (Jethro, 2026-12-03): Error (`db.integer_out_of_range`) |
| Q-7 | Cargo workspace under `apps/desktop/` (D-10 A) or at the repo root? | Jethro | answered (Jethro, 2026-12-03): Under `apps/desktop/`. *Amended (ADR 0004, 2026-12-11): re-answered: at the repo root, with crates under `crates/` and `apps/desktop/src-tauri` as a member (D-10)* |
| Q-8 | Bindings generator: `ts-rs` (D-11 B) or `tauri-specta`? | Jethro | answered (Jethro, 2026-12-03): `ts-rs`. *Amended (ADR 0004, 2026-12-11): still `ts-rs`, now generating `CoreApi` commands, events and DTOs into `packages/ui/src/generated/core-api.ts` (D-11)* |
| Q-9 | Minimum OS versions: minimum WebKitGTK version (needs the Linux run; ADR 0002 "Not yet run"), minimum macOS version, Windows 10 support. | Jethro | answered (Jethro, 2026-12-03): Provisional floors from Tauri 2's baseline (to verify): macOS 10.15+, Windows 10/11 with WebView2, WebKitGTK 4.1; confirmed after the platform runs |
| Q-10 | WebView2 distribution on Windows (bootstrapper, embedded offline installer, or fixed version), which changes installer size. | Jethro | answered (Jethro, 2026-12-03): Download bootstrapper: WebView2 is downloaded only if it's missing |
| Q-11 | Record desktop SQLite as a new ADR 0003 (D-4) or as an amendment to ADR 0001? | Jethro | answered (Jethro, 2026-12-03): New ADR 0003 |
| Q-12 | Hard-linked files: warning problem only (D-6 item 3), or refuse to read them? | Jethro | answered (Jethro, 2026-12-03): Warning only |
| Q-13 | External links: is a native confirmation dialog for every external link acceptable UX (D-2 item 6)? | Jethro | answered (Jethro, 2026-12-03): Yes, always confirm |
| Q-14 | When will the Windows and Linux measurement runs happen (they need a CI remote; ADR 0002 "Not yet run"), and do they block M1 Plan 6 or only the memory budget? | Jethro | answered (Jethro, 2026-12-03): Run the Windows and Linux workflow now; results set the memory budget and Q-9 and don't block plan work |
| Q-15 | Turn on drag-and-drop import in M1 (needs its own design), or keep it off (D-2 item 8)? | Jethro | answered (Jethro, 2026-12-03): Needed in M1, handled in Rust (D-2 item 8) |
| Q-16 | **Export rendering.** M1 renders the export site with the UI's React article components (M1 §2.2, §18.2 item 9). A Rust CLI cannot run React. Render in the web view and write through the export staging commands (the CLI `export` command then needs the app), or render HTML in Rust with templates (two renderers to keep in step)? | Jethro | open. Recommended: render in the web view from a `ProjectedWorld` that core hands over, and write through core's export staging; the CLI's `export` reports that it needs the app until a Rust renderer is justified. Keeps one renderer and the shared article components. **Blocks only the export plan**, not the core-port plan |
| Q-17 | **YAML editor.** The `yaml` package keeps comments, key order and quoting of untouched keys when one field is set (M1 §7.1, §15.2 property 3). No Rust crate is known to do this (ADR 0004, "Migration" item 5). Adopt a crate if one passes the round-trip corpus, or edit frontmatter as text around a CST of core's own? | Jethro | open. Recommended: core's own CST-based text editor for frontmatter, proven by the round-trip corpus; adopt a crate only if it passes the same corpus. Reading YAML (D-16 item 8) keeps its rules either way, but the choice may change the Parsing group's YAML crate: if core builds its own CST for editing, reading can use the same CST instead of a second crate. **Blocks the change-API plan** (field edits); **to be considered before the Parsing group picks its YAML reader** |
| Q-18 | **Plugins (M4).** How do JavaScript plugins reach a Rust core? | Jethro | open. Recommended: plugins stay JavaScript in a Worker or iframe and call core over IPC through a capability-filtered subset of `CoreApi`; `@purana/plugin-api` (MIT) is a TypeScript package over the generated types. WebAssembly plugins inside Rust are possible later. **Blocks only the M4 spec** |
| Q-19 | **Browser-test stand-in.** Browser-level tests and the UI workbench (D-14 item 1, M1 §18.2 item 6) ran the TypeScript core with in-memory adapters. Use a fixture-backed `CoreApi` stand-in in TypeScript, or core compiled to WebAssembly only for tests? | Jethro | open. Recommended: the TypeScript stand-in, typed by the generated bindings and fed from fixture worlds, so UI contributors need no Rust. **Blocks only plan 3 and the UI plans**, not the core-port plan |
| Q-20 | **CLI shipping.** How is the Rust `purana` binary distributed, and what does the MCP client config point at (M1 §12.1)? | Jethro | **Answered (Jethro, 2026-12-12):** one `purana` binary, released on its own and also bundled with the app so the MCP config can point at it; Node is not needed at runtime |
| Q-21 | **Integer `mtime_ms`.** D-16 item 8 makes `mtime_ms` integer milliseconds (nanoseconds divided by 1 000 000, truncated toward zero) in both cores. This changes plan 1 Task 9's `FileInfo.mtime_ms: f64` (Node's formula, unrounded) to `i64`, makes `adapter-node` read `mtimeNs` from a BigInt `stat` and divide by 1 000 000, and makes two edits within the same millisecond with the same size look unchanged to a rescan by size and mtime (the watcher still reports them). Accept, or keep plan 1's float and compare REAL values in the dumps? | Jethro | **Answered (Jethro, 2026-12-12): the integer rule.** The schema already declares the columns `INTEGER`; JSON, the dumps and `ts-rs` stay free of float formatting. Plan 1 Part B Task 9 changes `FileInfo.mtime_ms` to `i64` |
| Q-22 | **Purana's markdown syntax in Rust.** markdown-rs (`markdown` crate, MIT, byte positions, GFM) has no extension API, and the TypeScript core recognises wikilinks and embeds with a custom micromark tokenizer (`wikilink.ts`). Comments, visibility markers and tags are already passes outside the parser (D-16 item 7). Options: **A.** markdown-rs plus a pass over the source ranges of its inline text, skipping code spans, autolinks and raw HTML, to find `[[…]]` and `![[…]]`; **B.** `comrak`, which has a wikilink extension and source positions as line and column (licence believed BSD-2-Clause; whether its wikilinks cover embeds, `#heading`, `^block` and `\|` labels, and whether its columns are bytes, to verify); **C.** a maintained fork of markdown-rs with a wikilink construct; **D.** core's own block and inline parser. | Jethro | **Answered (Jethro, 2026-12-12): B, `comrak`** (1.4.0, BSD-2-Clause, default features off; it and its dependencies pass `cargo deny` before adoption). A comparison on 10,000 synthetic 1 KB notes (release build, macOS arm64) parsed to a tree in about 130 ms with comrak and about 1,275 ms with markdown-rs. Core adds a pass over comrak's wikilink nodes so they match the TypeScript rules: `[[ ]]`, `[[]]` and targets that span a line break stay text; `#heading` and `#^block` parts are split off; whitespace around target and label is trimmed. `%% comments %%` stay a text pass before parsing (comrak's comment option does not hide an unclosed `%%`), and visibility regions stay line-based. comrak gives line and column positions; core converts them to UTF-16 offsets with a line-start table |
