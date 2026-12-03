# 0003 — SQLite engine in the desktop shell: `rusqlite` (bundled)

Status: accepted (2026-12-03, decided by the maintainer in the desktop-shell spec, D-4 and Q-11)

Related: [ADR 0001](0001-sqlite-engine.md) (SQLite in `adapter-node`), [ADR 0002](0002-desktop-shell.md) (desktop shell: Tauri 2), desktop-shell spec [`docs/specs/2026-12-03-tauri-desktop-shell-design.md`](../specs/2026-12-03-tauri-desktop-shell-design.md) (D-4, D-5).

## Decision

The desktop app opens SQLite in Rust, with the `rusqlite` crate and its `bundled` feature. The bundled feature compiles SQLite from C source into the app, so the SQLite version is the same on every OS and does not depend on the system library.

| Item | Value | Source |
| --- | --- | --- |
| `rusqlite` | 0.43.0, `features = ["bundled"]` | spike `spikes/tauri-shell/src-tauri/Cargo.toml` and `Cargo.lock` |
| `libsqlite3-sys` | 0.40.0 | spike `Cargo.lock` |
| Bundled SQLite | 3.54.1 (source id `2026-10-16 14:45:20 555e07ef…`) | `SQLITE_VERSION` in `libsqlite3-sys-0.40.0/sqlite3/sqlite3.h` |

The web view never holds a database handle and never names a database file. It reaches SQLite only through Purana's own Rust commands, which open fixed targets and install the authorizer below on every handle (spec D-5).

Query timeouts use `sqlite3_interrupt` through `rusqlite`'s `InterruptHandle`. The app does not need ADR 0001's child-process design.

Options considered (spec D-4):

- **SQLite's WebAssembly build in the core's worker.** Rejected. The index must live at `.purana/index.sqlite` in the world, where the CLI and MCP read it. WebAssembly reaches that file only through a custom file layer over IPC, which is slower. It also moves the database's memory into the web view process, the one that failed the macOS memory gate in ADR 0002.
- **Tauri's SQL plugin.** Rejected. It exposes SQL to JavaScript through plugin permissions, is not confined to the index path, and has no authorizer or interrupt behaviour that Purana controls.

## What happens to ADR 0001

- ADR 0001 still governs `adapter-node`: `node:sqlite`, with read-only queries in a forked child that is killed on timeout. That serves the CLI, the MCP server, the tests and the bench.
- ADR 0001's "Constraints" paragraph (a packaged Electron host injecting a `utilityProcess.fork` spawner) is **superseded** by this record. Electron is no longer planned (ADR 0002), and the desktop app does not use `node:sqlite`.

## Two engines, one file

The app writes `.purana/index.sqlite` with the bundled SQLite. The CLI and MCP may read the same file with `node:sqlite` (SQLite 3.53.4 in Node 24.22.2, ADR 0001). Both are SQLite 3, and the index is derived, so a mismatch never loses data.

- The index records its `schema_version` (M1 spec §6.2, `meta` table).
- Both engines run the same index test suite.
- The minimum SQLite version for both engines is the higher of two floors: what FTS5 `trigram` needs (SQLite 3.34.0) and the oldest version CI tests (now 3.53.4, `node:sqlite`). Today that floor is **3.53.4**.
- A reader that cannot use the file rebuilds the index in memory, as M1 spec §12.1 already says for MCP.

## The authorizer and handle rules (spec D-5)

These are requirements for the shell's `index-db` crate. The spike did not have them; ADR 0002 lists their absence as a MUST fix. Each one gets a denial test on read-write, read-only and in-memory handles.

1. **Fixed open targets.** `db_open_index(mode)` opens only `<world>/.purana/index.sqlite`. `db_open_memory()` opens an in-memory database (the projected database for "View as player" and export). No command takes a database path.
2. **One writer.** At most one read-write index handle per world session. A second read-write open returns `db.writer_busy`. Read-only handles open with `SQLITE_OPEN_READ_ONLY` and also set `PRAGMA query_only = ON`.
3. **Authorizer on every handle** (`rusqlite`'s authorizer hook):
   - deny `SQLITE_ATTACH` and `SQLITE_DETACH`;
   - deny every `SQLITE_PRAGMA` not on an allowlist (the PRAGMAs core actually uses, listed during implementation);
   - deny `SQLITE_FUNCTION` calls to `load_extension` and to any function not on an allowlist.
4. **Engine settings on every handle:** `SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_DBCONFIG_DEFENSIVE` on, `trusted_schema = OFF`. A tampered index file then cannot run unexpected schema code.
5. **`VACUUM INTO` is denied, by test.** Which authorizer action it raises is to verify during implementation. If no action covers it, Rust rejects statements that start with `VACUUM` before preparing them.
6. **Read-only handles** also deny every write action in the authorizer (insert, update, delete, create, drop, alter, and transaction control other than read), as a second layer under the open flag.
7. **Limits.** `timeout_ms` and `max_rows` as in M1 spec §12.3, and results capped at 1 MB for query blocks.
8. **Integers above 2^53.** A result value outside ±(2^53 − 1) returns the error `db.integer_out_of_range` instead of a rounded number (Q-6).
9. **Derived.** Nothing new is stored in the index. Rust deletes and recreates the file only on core's explicit `db_reset_index` call, which is confined to the reserved index paths.

## Checks

The spike's `db.rs` tests mirror ADR 0001's checks plus the shell's own handle rules. Re-run on 2026-12-03 with `cargo test db::` in `spikes/tauri-shell/src-tauri`: 16 passed, 0 failed.

| # | Check (spike test) | macOS 26.6.2 arm64 | Windows | Linux |
| --- | --- | --- | --- | --- |
| 1 | FTS5 `unicode61` and `trigram` (`fts5_unicode61_and_trigram`) | pass | not yet run | not yet run |
| 2 | JSON1 (`json1`) | pass | not yet run | not yet run |
| 3 | WAL on file databases (`readwrite_file_uses_wal`) | pass | not yet run | not yet run |
| 4 | Read-only handle rejects writes (`readonly_rejects_writes`) | pass | not yet run | not yet run |
| 5 | Runaway query interrupted, handle usable afterwards (`timeout_interrupts_runaway_query`) | pass | not yet run | not yet run |
| 6 | `max_rows` caps results (`max_rows_caps_results`) | pass | not yet run | not yet run |
| 7 | `run_many` is atomic, also inside an explicit transaction (two tests) | pass | not yet run | not yet run |
| 8 | Rollback discards (`rollback_discards`) | pass | not yet run | not yet run |
| 9 | Value mapping round-trips (`value_mapping_round_trips`) | pass | not yet run | not yet run |
| 10 | Close during a query returns promptly, never hangs (two tests) | pass | not yet run | not yet run |
| 11 | Timeout starts only after the handle's lock is held (`timeout_does_not_start_while_waiting_for_the_lock`) | pass | not yet run | not yet run |
| 12 | Handles, unknown handles, open without a world, close all (three tests) | pass | not yet run | not yet run |
| 13 | Authorizer and handle rules above | not built yet | not built yet | not built yet |

Windows and Linux results come from the shell's CI. Check 13 is added with the `index-db` crate. This record is updated with each OS's results when they exist.

## Consequences

- Building the desktop app needs a C compiler, to build the bundled SQLite. Tauri's platform prerequisites already require one. This fits the spec's wording of the "no native Node modules" rule (§7): native code lives only in the Rust crates under `apps/desktop`, and the TypeScript workspace still installs and tests without a C or Rust toolchain.
- The SQLite version moves only when the `rusqlite` / `libsqlite3-sys` versions in `apps/desktop` move. A version bump updates the table above and re-runs the checks.
- `rusqlite`'s `load_extension` feature stays off.
