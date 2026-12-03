# 0001 — SQLite engine: built-in `node:sqlite`

Status: accepted (2026-11-06); partly superseded by [ADR 0003](0003-desktop-sqlite-engine.md)

## Decision

Use Node's built-in `node:sqlite` (`DatabaseSync`). No native addon and no wasm fallback (`node-sqlite3-wasm`) is needed.
Read-write connections run in-process with WAL; read-only connections run in a forked child process (`child_process.fork` of `query-worker`, `execPath: process.execPath`). Until 2026-12-03 the fork also set `ELECTRON_RUN_AS_NODE=1` for an Electron host; that was removed when the shell became Tauri (desktop-shell spec D-9).
A runaway query is stopped with `SIGKILL` on timeout and a fresh child is started on the next call. `open(..., 'readonly')` waits for a ready/error handshake from the child and rejects if the file cannot be opened; a child that dies while idle is forgotten and respawned on the next query.
Why not `worker_threads`: `node:sqlite` (Node 24.22) has no interrupt or progress-handler API, and `worker.terminate()` cannot interrupt a native `sqlite3_step` loop (the query kept burning CPU and the host could not exit). A process kill is the only reliable stop.

## Constraints

> Superseded (2026-12-03) by [ADR 0003](0003-desktop-sqlite-engine.md): the desktop shell is Tauri 2 and opens SQLite in Rust, so no Electron spawner is planned. The rest of this record still governs `adapter-node`, except `ELECTRON_RUN_AS_NODE`, which spec D-9 removes.

The `child_process.fork` + `ELECTRON_RUN_AS_NODE=1` path is for plain Node and development only. Packaged Electron builds are hardened with the `RunAsNode` fuse disabled, so `ELECTRON_RUN_AS_NODE` has no effect there. The packaged Electron host is therefore expected to inject a `utilityProcess.fork`-based spawner for the read-only query child (the spike above shows `node:sqlite` and every check passing in a utility process). That injection point belongs to the desktop shell milestone; no code change is made in Plan 1.

## Runtimes tested

| | Plain Node | Electron utility process |
|---|---|---|
| Runtime | Node 24.22.2 | Electron 45.2.3 (Chromium 156.0.8078.80), embedded Node 24.22.2 |
| `SELECT sqlite_version()` | 3.53.4 | 3.53.4 |

All Electron results below come from the child-process design (spike re-run after fix round 1; the earlier worker-era run is superseded). Electron was run headless (no BrowserWindow): `main.mjs` forks `checks.mjs` via `utilityProcess.fork`; `pnpm --filter electron-sqlite start` printed `{"ok":true,"failures":[]}` and exited 0.
The Electron binary is not fetched by `pnpm install` (build scripts are not run); it was fetched once with `node spikes/electron-sqlite/node_modules/electron/install.js`.

## Checks (all pass in both runtimes)

| # | Check | Node (vitest) | Utility process |
|---|---|---|---|
| 1 | FTS5 `unicode61 remove_diacritics 2` and `trigram` | pass | pass |
| 2 | JSON1 (`json_extract`) | pass | pass |
| 3 | WAL on file databases | pass | pass |
| 4 | Read-only connection rejects writes | pass | pass |
| 5 | Runaway query: child process SIGKILLed, `QueryTimeoutError` within timeout + 1s, connection usable afterwards (respawned child); a standalone Node process exits on its own after a timeout | pass | pass |
| 6 | `maxRows` caps returned rows | pass | pass |

## Findings for later tasks

- FTS5 `trigram` `MATCH` needs at least 3 characters: `MATCH '港町'` (2 chars) returns no rows. The index still accelerates `LIKE '%港町%'`, so the search layer must use `LIKE` for 1-2 character CJK terms. The spec's check used the 2-char term; it was changed to a 3-char `MATCH` plus an explicit `LIKE` assertion.
- `timeoutMs` only applies to read-only connections (child process kill). Read-write `all` is synchronous in-process; `maxRows` still applies.

## Index performance

`pnpm bench` (`bench/index-10k.bench.ts`) indexes a synthetic 10 000-entry world (`generateWorld({ seed: 1, entries: 10_000 })`) with the Node adapters on a temporary directory. It fails when a cold rebuild exceeds 30 s or a single-file body edit exceeds 200 ms (the spec section 14 targets).

Measured on Node 24.22.2, macOS (Apple silicon):

| Operation | Time |
|---|---|
| Cold `rebuild()` | 4707 ms |
| Body edit via `updatePaths` | 53.0 ms |
| Add one entry via `updatePaths` | 40.2 ms |
| Rename one entry via `updatePaths` | 52.5 ms |
