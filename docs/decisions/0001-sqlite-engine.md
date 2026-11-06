# 0001 — SQLite engine: built-in `node:sqlite`

Status: accepted (2026-11-06)

## Decision

Use Node's built-in `node:sqlite` (`DatabaseSync`). No native addon and no wasm fallback (`node-sqlite3-wasm`) is needed.
Read-write connections run in-process with WAL; read-only connections run in a `worker_threads` worker so a runaway query can be killed with `worker.terminate()`.

## Runtimes tested

| | Plain Node | Electron utility process |
|---|---|---|
| Runtime | Node 24.22.2 | Electron 45.2.3 (Chromium 156.0.8078.80), embedded Node 24.22.2 |
| `SELECT sqlite_version()` | 3.53.4 | 3.53.4 |

Electron was run headless (no BrowserWindow): `main.mjs` forks `checks.mjs` via `utilityProcess.fork`; `pnpm --filter electron-sqlite start` printed `{"ok":true,"failures":[]}` and exited 0.
The Electron binary is not fetched by `pnpm install` (build scripts are not run); it was fetched once with `node spikes/electron-sqlite/node_modules/electron/install.js`.

## Checks (all pass in both runtimes)

| # | Check | Node (vitest) | Utility process |
|---|---|---|---|
| 1 | FTS5 `unicode61 remove_diacritics 2` and `trigram` | pass | pass |
| 2 | JSON1 (`json_extract`) | pass | pass |
| 3 | WAL on file databases | pass | pass |
| 4 | Read-only connection rejects writes | pass | pass |
| 5 | Runaway query terminated with `QueryTimeoutError` within timeout + 1s, connection usable afterwards | pass | pass |
| 6 | `maxRows` caps returned rows | pass | pass |

## Findings for later tasks

- FTS5 `trigram` `MATCH` needs at least 3 characters: `MATCH '港町'` (2 chars) returns no rows. The index still accelerates `LIKE '%港町%'`, so the search layer must use `LIKE` for 1-2 character CJK terms. The spec's check used the 2-char term; it was changed to a 3-char `MATCH` plus an explicit `LIKE` assertion.
- `timeoutMs` only applies to read-only connections (child process kill). Read-write `all` is synchronous in-process; `maxRows` still applies.
