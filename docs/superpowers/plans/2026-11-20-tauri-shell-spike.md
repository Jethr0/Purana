# Tauri Shell Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure whether a Tauri 2 shell running Purana's TypeScript core in a Web Worker meets the speed, size and memory gates of the desktop shell side spec on macOS, Windows and Linux, and record the outcome in `docs/decisions/0002-desktop-shell.md`.

**Architecture:** A throwaway Tauri 2 app (`spikes/tauri-shell`) whose Rust side implements world-confined files, SQLite (read-write and read-only handles with interrupt) and file watching, plus a `purana-asset://` scheme. Its web side runs `@purana/core` in a Web Worker against a new `adapter-host` that reaches the shell through a main-thread bridge. An Electron baseline (`spikes/electron-baseline`) runs the same page and scenario with `adapter-node`. A Node measurement script launches each app, reads its scenario results, samples memory and installer size, and applies the gates.

**Tech Stack:** Tauri 2 (latest 2.x), Rust stable (`rusqlite` with `bundled`, `notify`, `serde`), TypeScript, React, Vite, `@vitest/expect` + `chai` (in-app contract run), Electron + electron-builder (baseline), Node 24, pnpm.

**Spec:** `docs/superpowers/specs/2026-11-19-desktop-shell-alternatives-design.md` (§4 common architecture, §7 spike and gates, §9 decisions). Background: `docs/superpowers/specs/2026-11-06-milestone-1-core-design.md` §2, §6, §14.

## Preconditions (resolve before Task 1)

- **Branch:** create `spike/tauri-shell` from the tip of `m1/plan-01-foundations` (the spike needs Plan 1's core, `generateWorld`, the FileStore contract suite and `adapter-node`), then cherry-pick the side-spec commit and this plan's commit from `spec/desktop-shell`.
- **Rust toolchain:** `rustup` with stable Rust is not installed on the maintainer's Mac; installing it needs the maintainer's OK. Xcode Command Line Tools are present.
- **Windows and Linux runs:** the repo has no remote. The gates must be measured on all three operating systems (spec §9.3), which needs GitHub Actions runners (a GitHub remote) or the maintainer's own Windows and Linux machines. macOS can be measured locally.

## Global Constraints

- UI end-to-end tests (spec §6) belong to the migration plan, not this spike; the spike page has no UI to test.
- The spike code is **throwaway**: it lives under `spikes/` and is not imported by any package. The only production change is `runMany` (Task 1).
- `packages/core/src` stays pure TypeScript; no Node, Electron, Tauri or DOM imports there.
- Every new source file starts with `// SPDX-License-Identifier: AGPL-3.0-or-later` (`.ts`, `.tsx`, `.mjs`, `.rs`). Every commit uses `git commit -s`.
- Every shell file command is confined to the open world folder; export writes only to a granted export destination; anything else is refused (spec §4).
- No Node.js in the Tauri app.
- Synthetic content only; the measurement world comes from `generateWorld` (Plan 1).
- Gates, verbatim from spec §7, each on **macOS, Windows and Linux**: cold build under 30 s; single-file edit under 200 ms; installer at most 25 % of the Electron baseline's size; idle memory (app open, 10k world indexed, no editing) at most 50 % of the Electron baseline's; the FileStore contract suite passes.
- Electron baseline = the same minimal page, core in Electron's utility process with `adapter-node`, packaged with electron-builder.
- New Rust dependencies must be AGPL-compatible: `cargo deny check licenses` with the allowlist of `scripts/check-licenses.mjs`.
- Shell commands run with `export PATH="$HOME/.local/share/fnm/aliases/default/bin:$HOME/.cargo/bin:$PATH";`.

## Review Focus

1. **World folder path with spaces and non-ASCII characters** (e.g. `…/My Worlds/Côte Brisée`): every command must work and paths in results must stay world-relative POSIX. Test added in Task 2.
2. **A symlink inside the world pointing outside it**: reads, writes and listing must refuse to follow it out of the world. Test added in Task 2.
3. **Large binary files through IPC** (a 5 MB image): read and write must round-trip byte-exact without base64. Test added in Task 5.
4. **The app quitting while a read-only query is running**: the query is interrupted and the process exits promptly. Test added in Task 3.
5. **A burst of rapid writes** (200 files in under a second): the watcher reports every path at least once. Test added in Task 4.

---

## File Structure

```
packages/core/src/adapters.ts                  + DbConnection.runMany
packages/core/src/index/writer.ts              bulk inserts through runMany
packages/adapter-node/src/database.ts          runMany (loop in a transaction)
spikes/shell-shared/                           shared by both shells (Vite library)
  src/scenario.ts                              runScenario(): timings → SpikeResult
  src/result.ts                                SpikeResult, Measurement types
  src/page.tsx                                 minimal React status page (+ test image)
spikes/tauri-shell/
  src-tauri/Cargo.toml, tauri.conf.json, capabilities/default.json, deny.toml
  src-tauri/src/main.rs, lib.rs                app builder, command registration
  src-tauri/src/world.rs                       WorldScope: confinement + export grants
  src-tauri/src/fs_cmds.rs                     file commands, case-exact stat/read
  src-tauri/src/db.rs                          SQLite handles, transactions, interrupt
  src-tauri/src/watch.rs                       notify watcher → events
  src-tauri/src/asset.rs                       purana-asset:// resolver
  src-tauri/src/spike.rs                       automation: open world, report, exit, temp worlds
  web/src/bridge.ts                            main thread: invoke/listen ⇄ worker
  web/src/adapter-host/{transport,file-store,watcher,database,errors}.ts
  web/src/worker.ts                            core host: scenario or contract run
  web/src/contract-shim.ts                     describe/it/expect for the in-app contract run
  web/test/adapter-host.test.ts                Vitest with a fake transport
spikes/electron-baseline/{package.json,main.mjs,preload.mjs,core-host.mjs,electron-builder.yml}
spikes/measure/{make-world.mjs,measure.mjs,compare.mjs,compare.test.mjs}
.github/workflows/spike-shell.yml
docs/decisions/0002-desktop-shell.md
```

---

### Task 1: `runMany` on `DbConnection`

Spec §4: the index writer must send bulk inserts in one call.

**Files:**
- Modify: `packages/core/src/adapters.ts` (`DbConnection`), `packages/adapter-node/src/database.ts`, `packages/core/src/index/writer.ts`
- Test: `packages/adapter-node/test/database.test.ts`, existing `packages/core/test/index-*.test.ts`

**Interfaces:**
- Produces: `DbConnection.runMany(sql: string, rows: unknown[][]): Promise<{ changes: number }>` — runs the prepared statement once per row, atomically (all or nothing), returns the summed changes. On a read-only connection it rejects like `run`.

- [ ] **Step 1: Write failing tests** in `database.test.ts`:

```ts
it('runMany inserts every row and sums changes', async () => {
  const c = await db.open(':memory:', 'readwrite');
  await c.exec('CREATE TABLE t (a INTEGER, b TEXT)');
  const rows = Array.from({ length: 1000 }, (_, i) => [i, `r${i}`]);
  expect(await c.runMany('INSERT INTO t VALUES (?, ?)', rows)).toEqual({ changes: 1000 });
  expect(await c.all('SELECT count(*) AS n FROM t')).toEqual([{ n: 1000 }]);
});
it('runMany is all-or-nothing', async () => { /* second row violates a UNIQUE constraint → rejects; count stays 0 */ });
it('runMany rejects on a readonly connection', async () => { /* tmp file db, readonly → rejects */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/adapter-node/test/database.test.ts` — Expected: FAIL (`runMany` is not a function).
- [ ] **Step 3: Implement** `runMany` in `adapters.ts` and `adapter-node` (prepare once, loop inside a savepoint so it nests inside an outer `transaction`). In `writer.ts`, replace per-row `run` loops for `aliases`, `tags`, `blocks`, `links`, `relations`, `fts_words`, `fts_trigram`, `files` and `problems` with one `runMany` per table per write round.
- [ ] **Step 4: Run** `pnpm lint && pnpm typecheck && pnpm test` — Expected: all pass, including the incremental-equals-rebuild tests (unchanged index content). Then `pnpm bench` — Expected: limits still hold; note the timings.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): DbConnection.runMany for bulk inserts"`

---

### Task 2: Tauri app scaffold, world confinement and file commands

**Files:**
- Create: `spikes/tauri-shell/package.json`, `src-tauri/{Cargo.toml,tauri.conf.json,capabilities/default.json,deny.toml,build.rs}`, `src-tauri/src/{main.rs,lib.rs,world.rs,fs_cmds.rs}`
- Test: Rust unit tests in `world.rs` and `fs_cmds.rs` (`cargo test`)

**Interfaces:**
- Produces (Rust):
  - `pub struct WorldScope` with `fn open(root: PathBuf) -> io::Result<Self>`, `fn resolve(&self, rel: &str) -> Result<PathBuf, ShellError>`, `fn grant_export(&mut self, dir: PathBuf)`, `fn resolve_export(&self, dest: &Path, rel: &str) -> Result<PathBuf, ShellError>`.
  - `#[derive(Serialize)] #[serde(tag = "kind", rename_all = "snake_case")] pub enum ShellError { NotFound { path: String }, OutsideWorld { path: String }, NoWorld, Io { message: String }, QueryTimeout, Sql { message: String } }` — every command returns `Result<_, ShellError>`.
  - Tauri commands (JS names identical): `fs_list(dir: String) -> Vec<FileInfo>` (`FileInfo { path, size, mtime_ms }` serialised camelCase), `fs_read(path) -> tauri::ipc::Response` (raw bytes), `fs_write_atomic` (raw request body; path in header `x-purana-path`), `fs_rename(from, to)`, `fs_remove(path)`, `fs_mkdirp(path)`, `fs_stat(path) -> Option<FileInfo>`.
- Semantics: identical to the Plan 1 FileStore contract — world-relative POSIX paths; `read`/`rename`/`remove` of a missing path → `NotFound { path }`; `stat` → `None` for missing paths and for a name differing only in case (last segment compared exactly against the parent's directory listing); `list` yields files only, skips any dot-segment; `write_atomic` writes `<dir>/.<name>.purana-tmp-<random>`, fsyncs, renames, fsyncs the directory (not on Windows), removes the temp file on failure.
- Confinement (`resolve`): reject absolute paths, `\`, NUL, any `..` or `.` segment, empty segments; join to root; canonicalise the deepest existing ancestor and require it to start with the canonical root (symlink escape → `OutsideWorld`).

- [ ] **Step 1: Scaffold** a Tauri 2 app by hand (no template code beyond an empty window): `identifier` `org.purana.spike`, bundle targets `dmg`, `nsis`, `appimage`; Vite dev/build wired to `web/`. Capabilities: allow only the commands of this plan.
- [ ] **Step 2: Write failing Rust tests:**

```rust
#[test] fn resolve_rejects_escapes() {
    let (_t, w) = temp_world();
    for bad in ["../x", "/etc/passwd", "a/../../x", "a\\b", "", "a//b", "./a"] {
        assert!(matches!(w.resolve(bad), Err(ShellError::OutsideWorld { .. })), "{bad}");
    }
}
#[test] fn resolve_refuses_symlink_escape() { /* world/link -> /tmp/outside; resolve("link/f.md") → OutsideWorld; fs_list skips link */ } // Review Focus 2
#[test] fn works_under_unicode_and_space_root() { /* root "My Worlds/Côte Brisée": write_atomic, list → ["People/Maren.md"], read round-trips */ } // Review Focus 1
#[test] fn stat_is_case_exact() { /* write "People/Maren Vos.md"; stat("People/maren vos.md") → None */ }
#[test] fn write_atomic_leaves_no_temp() { /* after write, no ".purana-tmp-" entry in dir */ }
#[test] fn missing_paths_are_not_found() { /* read/rename/remove("nope.md") → NotFound { path: "nope.md" } */ }
#[test] fn export_writes_need_a_grant() { /* resolve_export(ungranted) → OutsideWorld; after grant_export → Ok; "../" escape still OutsideWorld */ }
```

- [ ] **Step 3: Run** `cargo test --manifest-path spikes/tauri-shell/src-tauri/Cargo.toml` — Expected: FAIL (missing items).
- [ ] **Step 4: Implement** `world.rs` and `fs_cmds.rs`; register the commands in `lib.rs`.
- [ ] **Step 5: Run** `cargo test …` — Expected: PASS on macOS. Then `cargo deny --manifest-path … check licenses` — Expected: pass.
- [ ] **Step 6: Commit** `git commit -s -m "spike(tauri): scaffold, world confinement and file commands"`

---

### Task 3: SQLite handles in Rust

**Files:**
- Create: `spikes/tauri-shell/src-tauri/src/db.rs`; Modify: `lib.rs`
- Test: Rust unit tests in `db.rs`

**Interfaces:**
- Produces Tauri commands: `db_open(path: String, mode: "readwrite" | "readonly") -> u32` (`path` world-relative, resolved through `WorldScope`, or `":memory:"`; read-write opens enable WAL), `db_begin(h)`, `db_commit(h)`, `db_rollback(h)`, `db_exec(h, sql)`, `db_run(h, sql, params: Vec<Value>) -> { changes }`, `db_run_many(h, sql, rows: Vec<Vec<Value>>) -> { changes }` (savepoint, all-or-nothing), `db_all(h, sql, params, timeout_ms: Option<u64>, max_rows: Option<usize>) -> Vec<Map<String, Value>>`, `db_close(h)`. Values map JSON ↔ SQLite: null, integer, real, text (blobs are not used by the index).
- Read-only handles open with `SQLITE_OPEN_READ_ONLY`; `timeout_ms` runs the query on a blocking thread and calls the connection's `InterruptHandle::interrupt()` when it elapses → `ShellError::QueryTimeout`; the handle stays usable. Calls on one handle are serialised by a per-handle mutex.

- [ ] **Step 1: Write failing tests** (mirroring ADR 0001's checks):

```rust
#[test] fn fts5_unicode61_and_trigram() { /* MATCH 'cafe' finds 'Café harbour'; trigram MATCH '見の港' finds '潮見の港町' */ }
#[test] fn json1() { /* SELECT json_extract('{"a":2}','$.a') → 2 */ }
#[test] fn readwrite_file_uses_wal() { /* PRAGMA journal_mode → "wal" */ }
#[test] fn readonly_rejects_writes() { /* db_all("INSERT … RETURNING 1") on readonly → Sql error; row count unchanged */ }
#[test] fn timeout_interrupts_runaway_query() { /* recursive CTE, timeout 500 → QueryTimeout within 1.5 s; next "SELECT 1" works */ }
#[test] fn max_rows_caps_results() { /* 5000-row CTE, max_rows 1000 → 1000 */ }
#[test] fn run_many_is_atomic() { /* UNIQUE violation on row 2 → error, count 0 */ }
#[test] fn rollback_discards() { /* begin; run insert; rollback → count 0 */ }
#[test] fn close_during_query_returns_promptly() { /* start a runaway query on a thread; db_close(h) interrupts it; both return within 2 s */ } // Review Focus 4
```

- [ ] **Step 2: Run** `cargo test db::` — Expected: FAIL.
- [ ] **Step 3: Implement** `db.rs` with `rusqlite` (`bundled` feature) and a handle table in Tauri state; on app exit, interrupt and close every handle.
- [ ] **Step 4: Run** `cargo test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "spike(tauri): SQLite handles with transactions and interrupt"`

---

### Task 4: Watcher, asset scheme and automation commands

**Files:**
- Create: `src-tauri/src/{watch.rs,asset.rs,spike.rs}`; Modify: `lib.rs`, `tauri.conf.json` (CSP)
- Test: Rust unit tests in each file

**Interfaces:**
- `watch_start()` / `watch_stop()`: `notify` recursive watcher on the world root; emits Tauri event `purana://fs` with payload `{ type: "add" | "change" | "unlink", path }` (world-relative POSIX; dot-segments dropped).
- `purana-asset` URI scheme (`register_asynchronous_uri_scheme_protocol`): `purana-asset://localhost/<url-encoded world-relative path>` (on Windows Tauri serves it as `http://purana-asset.localhost/<path>`); resolves through `WorldScope::resolve`; 404 outside the world or missing; content type from the extension. CSP: `img-src 'self' purana-asset: http://purana-asset.localhost`.
- Automation (`spike.rs`): on start, if `PURANA_SPIKE_WORLD` is set, open it as the world; `spike_config() -> { mode: "scenario" | "contract" | "idle", out: Option<String> }` from `PURANA_SPIKE_MODE` / `PURANA_SPIKE_OUT`; `spike_report(json: String)` writes it to `PURANA_SPIKE_OUT`; `spike_exit(code: i32)`; `spike_reset_temp_world() -> ()` (contract mode only: new empty temp dir, opened as the world).

- [ ] **Step 1: Write failing tests:** `asset_resolver_confines` (`../x`, symlink escape → 404; `assets/pic.png` → bytes with `image/png`); `watcher_reports_burst` — write 200 files within 1 s; within 3 s every path has been reported at least once (Review Focus 5); `watcher_ignores_dot_segments` (`.purana/x` produces no event).
- [ ] **Step 2: Run** `cargo test` — Expected: FAIL.
- [ ] **Step 3: Implement** the three modules and register them.
- [ ] **Step 4: Run** `cargo test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "spike(tauri): watcher, asset scheme, automation commands"`

---

### Task 5: `adapter-host` and the main-thread bridge

Tauri's `invoke` is not available inside a Web Worker, so the worker reaches the shell through the main thread.

**Files:**
- Create: `spikes/tauri-shell/web/src/bridge.ts`, `web/src/adapter-host/{transport.ts,file-store.ts,watcher.ts,database.ts,errors.ts}`
- Test: `spikes/tauri-shell/web/test/adapter-host.test.ts` (Vitest, Node, fake transport)

**Interfaces:**
- `transport.ts`: `interface Transport { call<T>(cmd: string, args?: Record<string, unknown>, body?: ArrayBuffer, headers?: Record<string, string>): Promise<T>; on(event: string, cb: (payload: unknown) => void): () => void }`; `workerTransport(port: MessagePort | Worker-global): Transport` (posts `{ id, cmd, args, body, headers }`, transfers `body`; resolves on `{ id, ok, value | error }`).
- `bridge.ts` (main thread): `installBridge(worker: Worker): void` — forwards calls to `@tauri-apps/api/core` `invoke` (raw `ArrayBuffer` responses transferred back), forwards `purana://fs` events from `listen`.
- `errors.ts`: maps `ShellError` → `FileNotFoundError` (from `@purana/core`) for `not_found`, `QueryTimeoutError` (exported here, `name = 'QueryTimeoutError'`) for `query_timeout`, `Error` otherwise.
- `createHostFileStore(t: Transport): FileStore`, `createHostWatcher(t: Transport): Watcher`, `createHostDatabase(t: Transport): Database` — `DbConnection` calls on one handle are queued (one at a time); `transaction(fn)` = `db_begin`, `fn()`, `db_commit` / `db_rollback` on throw.

- [ ] **Step 1: Write failing tests** with a fake transport that records calls and returns canned results:

```ts
it('maps not_found to FileNotFoundError', async () => { /* fake rejects {kind:'not_found',path:'a.md'} → isFileNotFoundError(e) && e.path === 'a.md' */ });
it('reads and writes bytes without base64', async () => { // Review Focus 3
  const big = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
  await fs.writeAtomic('assets/big.bin', big);
  expect(fake.last.body!.byteLength).toBe(big.byteLength);
  expect(fake.last.headers).toEqual({ 'x-purana-path': 'assets/big.bin' });
  // fake fs_read returns that ArrayBuffer → read() equals big byte-for-byte
});
it('serialises calls on one connection', async () => { /* two all() calls issued together reach the fake in order, second only after first resolves */ });
it('transaction rolls back on throw', async () => { /* calls: db_begin, db_run, db_rollback; rejects with the thrown error */ });
it('maps query_timeout to QueryTimeoutError', async () => { /* … */ });
it('watcher forwards purana://fs events and dispose unsubscribes', async () => { /* … */ });
```

- [ ] **Step 2: Run** `pnpm vitest run spikes/tauri-shell/web/test` — Expected: FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "spike(tauri): adapter-host and main-thread bridge"`

---

### Task 6: Shared scenario, worker host and in-app contract run

**Files:**
- Create: `spikes/shell-shared/{package.json,src/result.ts,src/scenario.ts,src/page.tsx}`, `spikes/tauri-shell/web/{index.html,src/main.tsx,src/worker.ts,src/contract-shim.ts,vite.config.ts}`, `spikes/measure/make-world.mjs`

**Interfaces:**
- `make-world.mjs --entries <n> --out <dir>`: writes `generateWorld({ seed: 1, entries: n })` to disk plus `assets/probe.png` (a valid 16×16 PNG). Measurement worlds live under a path containing a space and non-ASCII (`…/Spike Worlds/Côte Brisée`).
- `result.ts`:

```ts
export interface SpikeResult {
  shell: 'tauri' | 'electron'; os: 'macos' | 'windows' | 'linux';
  entries: number; coldRebuildMs: number; editMs: number; imageLoaded: boolean;
  contract?: { passed: number; failed: number; failures: string[] };
}
export interface Measurement { shell: SpikeResult['shell']; os: SpikeResult['os']; installerBytes: number; idleMemoryBytes: number; result: SpikeResult }
```

- `scenario.ts`: `runScenario(deps: { fs: FileStore; db: Database; platform: Platform; now: () => number }): Promise<Pick<SpikeResult, 'entries' | 'coldRebuildMs' | 'editMs'>>` — `openIndex` on `.purana/index.sqlite`, time `rebuild()`, then append a line to the body of the first entry's file (sorted by path) via `fs.writeAtomic`, time `updatePaths([thatPath])`, count rows in `entries`, close.
- `page.tsx`: `SpikePage({ status: string })` — status text plus `<img id="probe" src={assetUrl('assets/probe.png')}>`; `assetUrl(rel)` produces the platform URL from Task 4 (Tauri) or `purana-asset://` (Electron baseline registers the same scheme). `imageLoaded` = probe `naturalWidth > 0` after load.
- `worker.ts`: builds `adapter-host` adapters over `workerTransport`; `Platform` from WebCrypto (`crypto.subtle.digest('SHA-256')`, HMAC via `importKey`/`sign`, `getRandomValues`, `Date.now`); reads `spike_config()`; `scenario` mode → `runScenario`, posts result to the page, which adds `imageLoaded`, calls `spike_report`, then `spike_exit(0)`; `idle` mode → runs the scenario and stays open (for memory sampling); `contract` mode → runs Plan 1's `fileStoreContract('tauri-shell', make)` where `make(files)` calls `spike_reset_temp_world()` then writes each seed file, collects results through the shim, reports `{ contract }`, exits non-zero if any failed.
- `contract-shim.ts`: exports `describe`, `it`, `beforeEach`, `afterEach` (sequential async runner recording pass/fail with names) and `expect` from `@vitest/expect` (`chai.use(JestExtend); chai.use(JestChaiExpect)`); Vite aliases `vitest` → this file for the worker build only.

- [ ] **Step 1: Build** `pnpm --filter tauri-shell build` (Vite + `tauri build --debug`) — Expected: builds on macOS.
- [ ] **Step 2: Contract run:** `PURANA_SPIKE_MODE=contract PURANA_SPIKE_OUT=/tmp/c.json <debug app>` — Expected: exit 0, `/tmp/c.json` has `contract.failed: 0` and `passed` equal to the number of contract tests in Plan 1's suite (case-exact stat included).
- [ ] **Step 3: Scenario run** on a 1k world (`node spikes/measure/make-world.mjs --entries 1000 --out "/tmp/Spike Worlds/Côte Brisée"`): `PURANA_SPIKE_MODE=scenario PURANA_SPIKE_WORLD="/tmp/Spike Worlds/Côte Brisée" PURANA_SPIKE_OUT=/tmp/s.json <app>` — Expected: exit 0, `entries ≈ 1000`, `imageLoaded: true`.
- [ ] **Step 4: Commit** `git commit -s -m "spike(tauri): worker host, scenario and in-app contract run"`

---

### Task 7: Electron baseline

**Files:**
- Create: `spikes/electron-baseline/{package.json,main.mjs,preload.mjs,core-host.mjs,electron-builder.yml}`

**Interfaces:**
- Same page bundle (`spikes/shell-shared` built for the Electron renderer), same env variables (`PURANA_SPIKE_MODE` `scenario|idle`, `PURANA_SPIKE_WORLD`, `PURANA_SPIKE_OUT`), same `SpikeResult` JSON with `shell: 'electron'`.
- `core-host.mjs` runs in `utilityProcess.fork`, uses `createNodeFileStore`, `createNodeDatabase`, `createNodePlatform` and `runScenario`; the renderer loads the page with `contextIsolation`, `sandbox`, no `nodeIntegration`; `purana-asset://` registered with `protocol.handle`, confined to the world. Packaging: electron-builder `dmg` / `nsis` / `AppImage`, default compression.

- [ ] **Step 1: Build and run** the scenario on the 1k world — Expected: exit 0, result JSON with `imageLoaded: true`.
- [ ] **Step 2: Package** `pnpm --filter electron-baseline dist` — Expected: a `.dmg` on macOS.
- [ ] **Step 3: Commit** `git commit -s -m "spike(electron): baseline app for measurement"`

---

### Task 8: Measurement, gate evaluation and CI

**Files:**
- Create: `spikes/measure/{measure.mjs,compare.mjs,compare.test.mjs}`, `.github/workflows/spike-shell.yml`

**Interfaces:**
- Consumes: `make-world.mjs` (Task 6).
- `measure.mjs --shell tauri|electron --app <launch command> --installer <file> --world <dir> --out <file>`: runs the app in `scenario` mode (records `SpikeResult`), then in `idle` mode; after the result file appears plus 30 s, sums resident memory of the app's process tree — on macOS also the `com.apple.WebKit.*` processes started after launch; on Windows via `Get-CimInstance Win32_Process` (`ParentProcessId`, `WorkingSetSize`); on Linux/macOS via `ps -A -o pid=,ppid=,rss=,lstart=,comm=` — then kills the tree; `installerBytes` = size of `--installer`; writes a `Measurement`.
- `compare.mjs`: `evaluate(tauri: Measurement, electron: Measurement): { pass: boolean; checks: { name: string; value: number; limit: number; pass: boolean }[] }` with checks `coldRebuildMs < 30000`, `editMs < 200`, `installerBytes ≤ 0.25 × electron.installerBytes`, `idleMemoryBytes ≤ 0.5 × electron.idleMemoryBytes`, `contract.failed === 0`, `imageLoaded`; CLI prints a Markdown table and exits 1 on any failure.

- [ ] **Step 1: Write failing tests** (`compare.test.mjs`, Vitest): a passing pair → `pass: true`, six checks; installer at exactly 25 % passes, 25.1 % fails; memory at exactly 50 % passes; `editMs: 200` fails (strict); missing `contract` fails.
- [ ] **Step 2: Run** `pnpm vitest run spikes/measure` — Expected: FAIL. **Step 3: Implement** `compare.mjs`, then `measure.mjs`. **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: CI workflow** `spike-shell.yml` (manual `workflow_dispatch`), matrix `macos-latest`, `windows-latest`, `ubuntu-22.04`: install Node 24, pnpm, Rust stable, Linux packages for Tauri (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `xvfb`); `cargo test`; `cargo deny check licenses`; build both apps in release; `make-world --entries 10000`; contract run; `measure` both shells (Linux under `xvfb-run`); `compare`; upload all JSON and the compare table as artifacts; record `pkg-config --modversion webkit2gtk-4.1` on Linux.
- [ ] **Step 6: Local macOS run:** release builds, then `make-world`, `measure` (both shells), `compare` — Expected: a printed table; note results.
- [ ] **Step 7: Commit** `git commit -s -m "spike: measurement, gate evaluation and CI workflow"`

---

### Task 9: Run the gates and write the decision record

**Files:**
- Create: `docs/decisions/0002-desktop-shell.md`

- [ ] **Step 1: Collect** the three per-OS compare tables (CI artifacts, or the maintainer's machines for Windows and Linux).
- [ ] **Step 2: If any speed gate fails and the result JSON shows the time is in index writes** (profile: most of `coldRebuildMs` inside IPC `db_run_many` / `db_run` calls), apply the spec's one allowed fallback: add a Rust command `db_write_scan(h, payload)` that performs the whole rebuild write in one call (payload = the rows `writeScan` would insert, grouped by table) and switch the scenario's rebuild to it; re-measure once. Any other failure: do not iterate.
- [ ] **Step 3: Write `0002-desktop-shell.md`:** context (link the side spec), method (scenario, machines, versions: Tauri, Electron, Rust, Node, WebView2 / macOS / WebKitGTK versions), the three result tables, gate outcome per OS, the minimum WebKitGTK version (the version measured on `ubuntu-22.04`, unless the run showed a problem), the fallback (if used), and the outcome: **Accepted** (all gates pass on all three OSes) or **Not accepted — maintainer decision needed** (with the numbers).
- [ ] **Step 4: Commit** `git commit -s -m "docs(decisions): 0002 desktop shell spike results"` and report the outcome to the maintainer. Do not start the migration (spec §8); it gets its own plan after the maintainer accepts the decision record.
