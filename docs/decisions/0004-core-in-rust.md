# 0004 — Core in Rust, interface in TypeScript

Status: **Accepted by Jethro, 2026-12-11; takes effect when this ADR merges.**

Related: [ADR 0002](0002-desktop-shell.md) (Tauri 2, spike numbers), [ADR 0003](0003-desktop-sqlite-engine.md) (rusqlite), [ADR 0001](0001-sqlite-engine.md) (`node:sqlite` in `adapter-node`), M1 spec [`2026-11-06-milestone-1-core-design.md`](../specs/2026-11-06-milestone-1-core-design.md), desktop-shell spec [`2026-12-03-tauri-desktop-shell-design.md`](../specs/2026-12-03-tauri-desktop-shell-design.md), plans [01](../plans/2026-12-03-desktop-shell-plan-01-rust-foundations.md) and [02](../plans/2026-12-03-desktop-shell-plan-02-index-db.md).

## Decision

- **Core is a Rust library crate**, `purana-core`. The CLI and the MCP server become Rust binaries on top of it.
- **The interface stays web and TypeScript** (React, TipTap) inside Tauri. It talks to core only through a typed command and event API. The M1 spec's `CoreApi` (§18.2 item 2) becomes that IPC contract: Rust defines it, and the TypeScript types are generated from it.
- **Core runs in the Tauri (Rust) process**, not in a Web Worker. It calls `world-fs`, `index-db` and `watch` directly, as Rust functions. The web view no longer gets generic file or SQL commands, only core commands.
- **The Cargo workspace moves to the repo root**, with crates under `crates/` and the Tauri crate in `apps/desktop/src-tauri` as a member. Reason: core, the CLI and MCP are not part of the desktop app, and a root workspace gives one `Cargo.lock`, one `deny.toml` and one lint table for all of them. This reopens spec Q-7 (answered "under `apps/desktop/`"). Part A's files move, and every path that names `apps/desktop` is updated: `scripts/check-allow-locations.mjs` (scans `apps/desktop`), `scripts/desktop-check.mjs` (runs `cargo` there), the ESLint ignores (`apps/desktop/target/**`), the paths and working directory in `.github/workflows/desktop-rust.yml`, and spec D-12 item 1 (`apps/desktop/Cargo.toml`). The rules themselves do not change.

```
Cargo.toml  clippy.toml  deny.toml          workspace (moved from apps/desktop/)
crates/
  core/        purana-core: parsing, visibility, links, index writer, change API, project(), generators
  core-api/    CoreApi commands, events, DTOs, error codes; ts-rs export (replaces shell-api)
  world-fs/    index-db/    watch/           as in plans 1 and 2
  cli/         purana binary: check, index, export, mcp
  mcp/         read-only MCP server (M1 §12)
apps/desktop/src-tauri/   Tauri builder, command wrappers, asset scheme, navigation lock
packages/ui/              React UI; src/generated/core-api.ts (generated, committed)
fixtures/parity/          golden fixtures read by both the TypeScript and the Rust test suites
```

**Not in scope: a native Rust UI.** The latency this decision targets is in core and I/O (indexing, saving, search), not in drawing the interface. A native UI would mean rewriting the editor, IME, right-to-left and screen-reader support that the web view provides, and would break the shared article components between app and export site (M1 §18.2 item 9). It would need its own spec and measurements.

## Why

The maintainer's priorities, in order: a fast, responsive app first; ease of community modding second. He expects code to move toward lower-latency languages over time.

- **The measured slow paths are IPC.** The cold 10 000-entry rebuild took 9.8 s in Tauri with core in the worker, 3.3 s in Electron and 4.7 s with `adapter-node` in plain Node (ADR 0002, ADR 0001). ADR 0002 puts the difference on about 10 000 `fs_read` calls and per-entry inserts crossing IPC. With core in Rust those calls are function calls.
- **The measured memory problem is WebContent.** WebContent held 87–168 MiB at idle with core in the worker; Electron's renderer, with core elsewhere, held 18–19 MiB (ADR 0002, breakdown). These numbers are without the planned D-8 and D-13 fixes (chunked payloads, buffered `entries`); option A was never measured with them. Moving core out of the web view removes core's heap and its IPC copies from that process, and moves core's heap into the Rust process (about 53 MB before). Benchmark B4 tests both effects.
- **A stronger trust boundary.** Under spec D-1 A, the web view can call file and SQL primitives directly, bypassing the journal and reading `.purana/export.key`. With core in Rust, the web view can only ask core to do things core already allows.
- **The port is small now.** `packages/core` has about 3,300 lines of source and 18 test files. The change API, `project()`, search, export and MCP are not written yet, so they are written in Rust once instead of in TypeScript and then ported.

## Options weighed

Numbers are macOS arm64, 10 000-entry synthetic world (`generateWorld`, seed 1), from ADR 0001 and ADR 0002. Column A is the spike, without the D-8/D-13 fixes. "Not measured" means no source exists yet.

| | A. TS core in worker (approved spec) | B. Rust index and search only | **C. Rust core, web UI (chosen)** | D. Rust core as WASM in worker |
|---|---|---|---|---|
| Cold rebuild | 9.8 s measured | parsing stays in TS, rows still cross IPC: near A, not measured | no IPC on the path; expected near or below Node's 4.7 s, not measured | file reads still cross IPC: near A, not measured |
| Edit to index | 70 ms measured | near A | expected near or below Node's 53 ms, not measured | near A |
| WebContent memory | 87–168 MiB idle measured | slightly lower than A | core's heap leaves the web view (B4) | stays in WebContent, as A |
| Code duplication | none | parsing and visibility rules in two languages | markdown parsing in two places: core owns block boundaries, the editor parses block contents (see "Markdown") | as C |
| CLI and MCP | Node package | Node package plus Rust index | Rust binaries, no Node | can be native from the same source |
| Plugins (M4) | JS API in-process with core | as A | JS plugins call core over IPC, filtered by capability | as A |
| Export-site search | browser JS over `search.json` | same | same | could share the tokenizer as WASM |
| Scope of work | spec as approved | Rust index plus a TS/Rust split to keep in sync | port 20 modules and 18 test files; rewrite plan 3 | port as C plus a WASM I/O layer over IPC |

C wins because it is the only option that removes both measured costs (IPC on the hot path and core's memory in WebContent) without keeping core's rules in two languages. D keeps core in the process that failed the memory gate and keeps every read on IPC. B duplicates the parsing and visibility rules, which must never disagree.

## What carries over unchanged

- The world file format, ULID ids, the visibility model and its fail-closed rules (M1 §9), the leak checklist (M1 §10.3), and the `date` field shape (M1 §5.3).
- `project(world, viewer)` as the only exit, and the canary leak tests (rewritten in Rust, same cases).
- The index schema (M1 §6.2) and the public SQL views `q_entries`, `q_links`, `q_tags`, `q_aliases`, `q_relations` and the FTS tables, including the text of their JSON columns.
- The MCP tool interface (M1 §12.3), players-only mode on the projected database, and the DM-mode privacy warning (M1 §12.1–12.2).
- Plan 1 Part A (workspace, lints, `disallowed-methods`, cargo-deny, config test, CI), apart from its location.
- Most of `world-fs` (plan 1 Part B) and all of `index-db` (plan 2).
- Spec decisions D-3, D-4, D-13 and D-15, and goals G-2 to G-6 and G-8, as written.
- ADR 0003 (rusqlite, bundled).

## What changes, per document

**Desktop-shell spec** (`docs/specs/2026-12-03-tauri-desktop-shell-design.md`), by amendment:

- Header scope and §1.2: "does not change the core" and "No change to core logic" are removed. "No bundled Node; CLI and MCP stay a separate npm package" becomes "no Node at runtime; CLI and MCP are Rust binaries".
- G-1: becomes "Rust core; the `FileStore`, `Watcher` and `Database` contracts are Rust trait contract tests, run against `world-fs`, `index-db`, `watch` and in-memory implementations on all three OSes". The in-app JS contract run is dropped.
- G-7: bindings parity now covers `CoreApi`, not shell primitives.
- G-9: browser-level flows need a core stand-in (open question 3).
- G-10: kept for the UI only. UI contributors work from generated types and the stand-in without Rust. Once `packages/core` is removed, a change to core needs Rust, and CI runs `cargo test` on every PR that touches `crates/**` (plan 1 Task 5's path filter grows from `apps/desktop/**`).
- §2.1 diagram, §2.2 table, §3.1 and §3.2 sequences: redrawn. Core sits in the Rust process; the worker, the main-thread bridge and `adapter-host` are gone.
- **D-1:** changes from A to D (port core to Rust), extended to all of core. B and C are dropped. The trust-zone paragraph is replaced: the web view reaches only `CoreApi` commands. **Q-1** becomes moot.
- **D-2:** kept. The capability lists `CoreApi` commands, not `fs_*` or `db_*`.
- **D-5:** kept. Option C (a writer statement allowlist) becomes cheap, since the writer SQL lives in the same workspace; whether to adopt it is decided in the plan.
- **D-6:** option B (journal and transactions in Rust) becomes the choice, because core itself is Rust. `world-fs::change` stays the only module that writes; core's change API sits on top of it.
- **D-7:** kept. Events go to core in Rust; `rescan` is added to core's Rust event type, not to a TypeScript `FsEvent`. The UI receives core events.
- **D-8:** the worker → main thread → `invoke` transport is replaced by `CoreApi` over `invoke`. Item 1: `runMany` chunking is dropped (no SQL crosses IPC); the 8 MiB JSON body cap and `ipc.payload_too_large` are kept for `CoreApi`. Item 2 (buffered `entries`) becomes an internal batching choice in core. Item 3 (256 MiB raw-body cap) is kept, applied to `world-fs` reads and to the raw bodies that still cross (imports, images). Item 4 (chunked `randomBytes`) is dropped; Rust uses the OS generator. Item 5 (UTF-16 list order) is kept, see "Decided before parallel work starts". Item 6: the `adapter-host` queue is dropped; `index-db`'s per-handle mutex stays.
- **D-9:** `adapter-node` is kept until the Rust CLI and MCP reach parity, then removed.
- **D-10:** workspace at the repo root (above). `shell-api` becomes `core-api`. `packages/adapter-host` is not created. **Q-7** is re-answered.
- **D-11:** kept with `ts-rs` (**Q-8**), now generating `CoreApi` commands, events and DTOs into `packages/ui/src/generated/core-api.ts`. Error codes add core's problem codes (M1 §14).
- **D-12:** item 2 (clippy `disallowed-methods`) adds `std::fs`, `std::net` and `std::process` for `purana-core`; item 3 (cargo-deny `bans`, `wrappers`) forbids `rusqlite` and `tauri` as dependencies of `purana-core`, so it reaches the outside only through its traits.
- **D-14:** item 1 uses the core stand-in; item 2 becomes `cargo test` plus a small in-app IPC smoke run.
- §6.3 MUSTs: 9 (bounded IPC) is met by the kept D-8 caps; 10 (chunked `randomBytes`) no longer applies; 14 (list order) stays, inside Rust.
- §7 rules table: "Pure core" and "No native Node modules" rows rewritten to match the AGENTS.md changes below.

**M1 spec:** §2.2 packages table (core, cli and mcp become crates; `adapter-node` is temporary); §2.3 adapter interfaces become Rust traits with in-memory implementations, and the jSquash WASM `ImageCodec` becomes a Rust image crate (licence to verify) that drops metadata; §8.2 gains the block-boundary rule under "Markdown"; §10.1 `project` is a Rust function; §12.1 the CLI path is the Rust binary; §12.3 `query_sql` uses `sqlite3_interrupt` after 2 s instead of a terminated worker; §15.1 headless tests run in Rust; §18.2 item 2 `CoreApi` is defined in Rust and generated for TypeScript. §6.2 is unchanged.

**AGENTS.md and REVIEW.md:** "What Purana is" (TypeScript + React becomes a Rust core with a TypeScript + React interface); the Decisions pointer adds ADR 0004; invariant 1 becomes "`purana-core` does no I/O of its own; it reaches the outside only through its traits (`FileStore`, `Watcher`, `Database`, `Platform`, `ImageCodec`)"; invariant 2 becomes "no native Node modules; native code only in the Rust crates"; invariant 9 names the generated `CoreApi`; invariant 10 lists only core commands for the web view. The Layout, Commands and licensing lines (Rust crates pass `cargo deny`) and REVIEW.md's "Architecture" items follow.

**ADR 0001:** superseded in full when `adapter-node` is removed; until then it governs the Node CLI. **ADR 0003:** "Two engines, one file" lapses at the same point.

**Roadmap:** the M1 paragraph names this ADR and the core port. M4's open questions add "plugin API over IPC". "Browser builds use browser adapters for core" (Beyond 1.0) becomes "browser builds need core as WASM or a server".

**Plans:**

- **Plan 1 Part A:** proceeds and merges as written. A follow-up moves the workspace to the repo root.
- **Plan 1 Part B (`world-fs`):** waits for this ADR and the spec amendment, then runs at the new location. Its interfaces stay; callers are core, not Tauri commands.
- **Plan 2 (`index-db`):** unchanged apart from location. Task 2's `core-sql.json` fixture is recorded from the TS core until the Rust core writes the index.
- **Plan 3 (shell):** rewritten. Dropped: `adapter-host`, bindings for `fs_*` and `db_*`, the in-app JS contract run. Added: `CoreApi` commands and event stream, `core-api` bindings, the core stand-in. Kept: watcher, asset scheme, navigation lock, drag and drop, `open_external`, test-only features.
- **New plan: core port**, written from "Migration" below, one task per module group so several people can work in parallel.

**Code:** `packages/core` is frozen at parity start (fixes only, each mirrored in Rust), then removed. `packages/adapter-node` is removed with the Node CLI. `packages/cli` is replaced by `crates/cli`. `packages/core/test/contracts/file-store.contract.ts` (14 checks) becomes Rust trait contract tests. `bench/index-10k.bench.ts` stays as the TypeScript baseline until `packages/core` is removed. `spikes/tauri-shell` and `spikes/shell-shared` are deleted after plan 3, as already decided; `spikes/measure` is reused for B4.

## Markdown: one authority for block boundaries

The editor parses the body with micromark/mdast, keeps each top-level block's `sourceRange`, and saves dirty blocks with remark-stringify (M1 §8.2); merge works per top-level block (M1 §7.4). Core in Rust will parse with a Rust parser, which reports byte offsets, not JavaScript UTF-16 offsets. Two parsers deciding block boundaries could disagree, and a wrong boundary rewrites bytes the user did not touch.

- **Core is the authority for top-level block boundaries.** It sends each block's range through `CoreApi` as UTF-16 offsets (converted in core).
- **The editor keeps a TypeScript parser only to render and serialise a block's contents**, never to decide where a block starts or ends.
- **Shared parity fixtures** in `fixtures/parity/markdown/` cover block boundaries (visibility markers, callouts, raw nodes, CJK and non-BMP text), and both suites read them.

## Decided before parallel work starts

Recommended here so the spec amendment can adopt them as written.

1. **Group order:** Foundations, then Parsing, Model and Index. Foundations goes first; the other groups may overlap once its traits exist.
2. **Trait shape:** core's API and its traits are synchronous Rust. The TypeScript `async` methods become plain functions returning `Result`; `FileStore.list`'s async iterable becomes a returned `Vec`. Tauri runs core on one dedicated thread that owns the world session; commands reach it over a channel, so the main thread never blocks. Watcher events arrive on the same channel. Reason: `rusqlite` and `std::fs` are synchronous, and core needs no async runtime.
3. **Error model:** one `CoreError` enum with stable dotted codes, and a `Problem` type carrying the M1 §14 problem codes, severity, path and offset, matching the `problems` table. "Not found" stays a distinct variant (as `FileNotFoundError` today).
4. **`core-api` owns the command and event list.** The Tauri wrappers, the `build.rs` command list and the capability file are checked against it (D-11 parity test).
5. **Bindings: `ts-rs`**, subject to the licence check (`scripts/check-licenses.mjs` and cargo-deny). `specta`/`tauri-specta` is rejected: its generated wrappers import `@tauri-apps/api`, and its Tauri 2 line has been pre-release for a long time (spec D-11 option C); the command table is checked by hand anyway.
6. **Parity fixtures live in `fixtures/parity/`** at the repo root, as plain files (synthetic worlds, expected index dumps, string-order, case-folding, YAML and markdown cases). Vitest and `cargo test` both read them.
7. **One string comparator.** Every string sort in core uses UTF-16 code-unit order, through one helper. Today's TypeScript sorts are all UTF-16 order: plain `.sort()` and `byCodePoint` (despite its name, it compares with `<`, which is UTF-16 order in JavaScript). Rust's default `str` order is code-point order and differs for non-BMP text.
8. **JSON columns keep their exact text**, because `q_entries.fields` is a public view: source key order, `JSON.stringify` number format and escaping. Core gets one writer for this, tested against fixtures.

## Migration

Scope of the port, from `packages/core/src` (20 modules, about 3,300 lines including 526 lines of test utilities) and `packages/core/test` (18 test files, 204 `it`/`test` blocks, 311 test cases at runtime because `it.each` expands, measured with `vitest run` on `develop` at 57d4ff3; this includes `memory-file-store.test.ts` running the 14-check `file-store.contract.ts`):

| Group | Modules | Tests to translate |
|---|---|---|
| Foundations | `adapters`, `problems`, `ids/ulid`, `testing` (memory adapters, `generateWorld`, sha256) | `ulid`, `memory-adapters`, `memory-file-store` (with the contract), `generate-world`, `boundary`, `file-not-found-guard` |
| Parsing | `parse/frontmatter`, `markdown/parse`, `markdown/wikilink`, `markdown/comments` | `frontmatter`, `markdown` |
| Model | `visibility/audience`, `visibility/regions`, `templates/template`, `world/settings`, `world/classify`, `world/entry-facts`, `world/load`, `links/resolve` | `audience`, `regions`, `template`, `settings`, `classify`, `entry-facts`, `scan`, `resolve` |
| Index | `index/schema`, `index/writer`, `index/incremental`, `index/world-index` | `index-build`, `index-sync` |

Then `adapter-node` (461 lines) and `packages/cli` (163 lines) become `crates/cli`.

1. **Tests are the behaviour spec.** Each module's TypeScript tests are translated into Rust tests first, run red, then made green. Test names stay recognisable so a reviewer can map them one to one.
2. **`generateWorld` is ported first**, with a test that both generators produce byte-identical worlds for the same seed. Every benchmark and differential test depends on it.
3. **Differential parity test.** Both cores index the same synthetic worlds and the round-trip corpus, using the in-memory file store with fixed integer mtimes. A script dumps every index table in a fixed order and the dumps must be identical; problems must match by code and path. Known sources of mismatch, each with golden fixtures in `fixtures/parity/` that both suites read:
   - **JSON text:** `JSON.stringify` writes `templates.def`, `problems.data` and `entries.fields` (`writer.ts:62,78,100`), and change detection compares that text (`incremental.ts:354`). `serde_json` differs in key order, number format and escaping unless matched (decision 8).
   - **Time:** `meta.built_at` from `toISOString()` (`world-index.ts:95`) and `mtimeMs`, which Node reports as a float; the plan fixes one integer-millisecond rule for both cores.
   - **Sort order:** UTF-16 `.sort()` in `resolve.ts:46,84,94`, `audience.ts:50` and `template.ts:279`, and `byCodePoint` in `incremental.ts`, not only `FileStore.list` (decision 7).
   - **Case folding and Unicode tables:** NFC plus `toLowerCase` (`resolve.ts:5`, `entry-facts.ts:78,198`) and the `\p{L}` tag pattern (`parse.ts:37`) depend on each runtime's Unicode version. Fixtures pin the tested set; differences from a Unicode update are reported, not hidden.
   - **YAML meaning:** the `yaml` package parses YAML 1.2. Rust YAML crates that follow YAML 1.1 read `yes`/`no` as booleans, read timestamps and big integers differently, and treat duplicate keys differently. Core needs YAML 1.2 core-schema results; fixtures cover each case.
4. **The TypeScript core stays alive** until parity and the benchmarks below pass. New M1 features (change API, `project()`, search, export, MCP) are written in Rust only.
5. **Dependencies** each pass `cargo deny` before adoption. Candidates, all to verify: `markdown` (markdown-rs, mdast with positions and GFM), `globset` for `picomatch`, `ulid`, `sha2` and `hmac`, `unicode-normalization`, an image crate for `ImageCodec`, `ts-rs`, and an MCP crate. **A comment- and order-preserving YAML editor is the main gap:** the `yaml` package keeps comments, key order and quoting of untouched keys (M1 §7.1). If no Rust crate does this, core edits frontmatter as text around a CST of its own, with round-trip corpus tests.

## Proof: the benchmarks

The move is confirmed by these numbers. Each runs on the synthetic 10 000-entry world (seed 1), release builds, macOS arm64 first, then Windows and Linux CI against a baseline measured on the same runner (plan 2, "Runner speed").

| # | Benchmark | How measured | Baseline (source) | Must show |
|---|---|---|---|---|
| B1 | Cold open: rebuild of the index | headless Rust bench, same steps as `bench/index-10k.bench.ts`; in the app, from `openWorld` to the "indexed" event | Node 4,707 ms (ADR 0001); Tauri worker 9,812 ms (ADR 0002) | headless and in-app ≤ Node |
| B2 | Edit to index | body edit, add, rename via incremental update; in the app, from `applyEdit` to the "saved" event | Node 53.0 / 40.2 / 52.5 ms (ADR 0001); Tauri 70 ms (ADR 0002) | ≤ Node, and in-app ≤ 70 ms |
| B3 | Search | p50 and p95 over a fixed query list (words, CJK 2- and 3-character, substring), headless and in-app | none yet; M1 §14 target < 100 ms | < 100 ms p95 in-app |
| B4 | Memory | `spikes/measure` with the D-13 harness fixes; WebContent, the Rust process and the total, idle and peak during rebuild | WebContent 87–168 MiB idle; Rust process about 53 MB; total 231.9 MB median (ADR 0002, without D-8/D-13 fixes) | WebContent idle ≤ 40 MiB; total idle median below 231.9 MB; Rust process reported |
| B5 | `CoreApi` round trip | p50 and p95 of a small query (open one entry) through `invoke` | not measured; M1 §14 target: open an entry < 100 ms | < 100 ms p95; reported so UI design can rely on it |

If B1, B2 or B4 misses its bar, the result goes to Jethro before `packages/core` is removed. The TypeScript core is still there to fall back to.

## Risks and open questions for Jethro

1. **Plugins (M4).** Recommended: plugins stay JavaScript in a Worker or iframe and call core over IPC through a capability-filtered subset of `CoreApi`; `@purana/plugin-api` (MIT) is a TypeScript package over generated types. WASM plugins inside Rust are possible later. Modding stays JavaScript.
2. **Export rendering.** M1 renders the export site with the UI's React article components (M1 §2.2, §18.2 item 9). A Rust CLI cannot run React. Options: render in the web view and write through the export staging commands (CLI `export` then needs the app), or render HTML in Rust with templates (two renderers to keep in step). Needs an answer before the export plan.
3. **Browser tests and the UI workbench** (D-14 item 1, M1 §18.2 item 6) ran the TS core with in-memory adapters. Options: a fixture-backed `CoreApi` stand-in in TypeScript, or core compiled to WASM only for tests. Recommended: the stand-in; generated types keep it honest.
4. **Export-site search** stays browser JavaScript over `search.json`; its tokenizer must match core's on CJK and diacritics. A shared WASM tokenizer is possible later.
5. **Frontend state latency.** Every query is now an IPC round trip (B5). The UI keeps editor state local and autosaves on a debounce; lists and results are cached in the behaviour layer and refreshed from core events.
6. **CLI shipping.** Recommended: a Rust `purana` binary, released on its own and bundled with the app so the MCP config can point at it. Node is then not needed at runtime; it stays only for the UI build.
7. **Contributors.** Core changes now need Rust. This trades some community reach for speed, which matches the stated priority.

## Recommendation and sequencing

C, as decided: the measured costs are IPC and WebContent memory, and only C removes both without keeping core's rules in two languages; most of M1 core is not yet written, so the port is cheapest now.

1. Plan 1 Part A's PR proceeds and merges as is.
2. This ADR merges; then the spec amendment, AGENTS.md and REVIEW.md changes listed above, in one PR, adopting "Decided before parallel work starts".
3. Workspace move to the repo root, with the path updates listed under "Decision".
4. The core-port plan (parallel tasks by module group), with `generateWorld`, `fixtures/parity/` and the differential test first; plan 1 Part B and plan 2 run alongside at the new location.
5. Plan 3 rewritten against `core-api`. Benchmarks B1–B5 run before `packages/core` and `adapter-node` are removed.
