# Desktop Shell Plan 2: `index-db` (hardened SQLite layer)

> Steps use checkbox (`- [ ]`) syntax for tracking.

- **Status:** Draft for approval. No code is written before the maintainer approves this plan.
- **Depends on:** Part A of [plan 1](2026-12-03-desktop-shell-plan-01-rust-foundations.md) (Tasks 1 to 5: the workspace, the lints, `disallowed-methods`, `cargo-deny`, CI). It does not need Part B (`world-fs`): `index-db` is independent of it.
- **Also depends on:** ADR 0003 (open PR) and the D-9 adapter-node change (open PR). Neither is on `develop` yet. Task 1 starts after ADR 0003 is merged, so the engine pin can be recorded against it.

**Goal:** A SQLite layer (`index-db`) that opens only the world's index file, allows one writer, refuses every statement that could reach another file, and caps results. It is proven by a denial matrix on every handle kind. It needs no Tauri.

**Architecture:** One library crate, `apps/desktop/crates/index-db`, using `rusqlite` 0.43.0 with `features = ["bundled", "hooks", "limits"]` (SQLite 3.54.1, verified 2026-12-03). `bundled` gives the engine, `hooks` gives the authorizer and `limits` gives `set_limit`. The crate returns its own typed error with stable dotted codes. It does not depend on `world-fs`, `tauri` or `shell-api`. The index file path is built inside the crate from the canonical world root, so no function takes an arbitrary database path.

**Spec:** `docs/specs/2026-12-03-tauri-desktop-shell-design.md` (D-4, D-5, D-11, G-4). ADR 0002 MUST 8 and MUST 13. Background: `docs/decisions/0001-sqlite-engine.md`, `docs/decisions/0002-desktop-shell.md`, ADR 0003 (desktop SQLite engine).

## Global Constraints

- The Global Constraints of plan 1 apply here (SPDX lines, `git commit -s`, synthetic content, the TypeScript workspace never calls `cargo`, **Verify** for every "to verify", "check" or "may").
- `rusqlite` connections are opened only in `index-db/src/open.rs`, the only file in this crate with the module-level `#![allow(clippy::disallowed_methods)]`. Test code may call disallowed methods (plan 1, Task 2).
- Error values and messages never hold an absolute path. rusqlite open errors include the full path, so `open.rs` maps them to fixed messages.
- The crate needs only the platform C compiler to build.

## Review Focus

1. **A cloned world with `.purana` or `index.sqlite` as a symlink.** Must not give a read-write handle or WAL files outside the world, and `reset_index` must not delete outside it. Test in Task 1.
2. **`VACUUM INTO` and `ATTACH` on every handle kind** (read-write, read-only, in-memory). Test in Task 2.
3. **A tampered or old index file** opened under `trusted_schema = OFF` and the defensive flag. Test in Task 1.
4. **Allowlists that come from real statements,** not from a text search. Test in Task 2.

---

## File Structure

```
apps/desktop/crates/index-db/
  Cargo.toml                                features bundled, hooks, limits
  src/lib.rs, error.rs, open.rs, authorizer.rs, query.rs
  tests/authorizer.rs                       denial matrix
  tests/fixtures/core-sql.json              statements recorded from core (Task 2)
```

## Ported from the spike

| Spike item (`spikes/tauri-shell/src-tauri/src/db.rs`) | What happens |
|---|---|
| Value mapping, `run_many` savepoint, `InterruptHandle`, close loop, handle table | **Ported** into `open.rs` and `query.rs`. |
| Opens any path, no authorizer, no limits | **Replaced:** fixed target, authorizer, limits, one writer, integer check. |
| Spike tests | **Ported** as listed in Task 3, including the five that ADR 0003's checks table relies on. |

---

### Task 1: Fixed open target, one writer, no-follow opens, hardened setup, reset

Spec: D-4, D-5 items 1, 2, 3 (limits and flags) and 7. G-4. MUST 8 (part). Spec section 6.3 row 8.

**Files:**
- Create: `crates/index-db/src/{error.rs,open.rs,lib.rs}` (`open.rs` has the module-level allow); Modify: `Cargo.toml`
- Test: unit tests in `open.rs`

**Interfaces:**
- Produces:
  - `pub enum DbError { WriterBusy, Denied, QueryTimeout, IntegerOutOfRange, UnknownHandle, Sql(String), Io(String) }` with `code()` returning `db.writer_busy`, `db.denied`, `db.query_timeout`, `db.integer_out_of_range`, `db.unknown_handle`, `db.sql`, `io.other`. The first five are the spec's D-11 list; `db.sql` for a plain SQL error is an addition (open point 2). `Sql` and `Io` hold sanitised text: no absolute path, as rusqlite open errors would otherwise pass through.
  - `pub struct IndexDb` with `IndexDb::new(canonical_world_root: PathBuf) -> IndexDb`, `open_index(&self, mode: Mode) -> Result<HandleId, DbError>`, `open_memory(&self) -> Result<HandleId, DbError>`, `reset_index(&self) -> Result<(), DbError>`, `close(&self, HandleId)`, `close_all(&self)`. `Mode` is `ReadWrite` or `ReadOnly`. `HandleId` is a `u32`. The caller (`shell-api`, Plan 3) passes the canonical root of the open world; the crate derives `<root>/.purana/index.sqlite` itself. The root must be canonical, because no-follow opens refuse a symlink in any path component, and on macOS the temp folder itself is behind one (`/var` to `/private/var`).
  - `reset_index` is the delete behind `db_reset_index` (D-5 item 7). It lives here because `world-fs` refuses the reserved paths. It refuses while any handle is open, uses no-follow checks, and removes only `index.sqlite`, `-wal`, `-shm` and `-journal`.
  - Setup applied to every connection: `SQLITE_OPEN_NOFOLLOW`, `SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_DBCONFIG_DEFENSIVE` on, `PRAGMA trusted_schema = OFF` (also through `SQLITE_DBCONFIG_TRUSTED_SCHEMA`), WAL for a read-write file handle, `SQLITE_OPEN_READ_ONLY` plus `query_only = ON` for read-only handles, `SQLITE_OPEN_NO_MUTEX`. A read-write open is refused (`db.denied`) when the file's link count is above 1.
- Consumes: nothing from plan 1 except the workspace and checks; the crate does not use `world-fs`.

- [ ] **Step 1: Verify the engine pin and the flags.** **Verify** (D-4): with `features = ["bundled", "hooks", "limits"]`, `SELECT sqlite_version()` returns `3.54.1`; `SQLITE_DBCONFIG_TRUSTED_SCHEMA`, `set_db_config`, `set_limit` and `SQLITE_OPEN_NOFOLLOW` exist in rusqlite 0.43.0 (verified 2026-12-03); `SQLITE_OPEN_NOFOLLOW` refuses a symlink in any path component with "unable to open database file" (verified 2026-12-03 on macOS); `DEFENSIVE` blocks `writable_schema` (verified 2026-12-03). Re-confirm each in the crate's first test, and confirm the build needs only the platform C compiler (a clean `cargo build -p index-db` on a machine with Xcode tools and no extra packages). If the version differs, update this plan and ADR 0003 to the real one.
- [ ] **Step 2: Write failing tests:**
  - `index_path_is_fixed` (no function accepts a path; `open_index` on a world root without `.purana` creates the folder for read-write and fails with `io.other` for read-only without creating anything).
  - `second_readwrite_open_is_writer_busy`; after `close` the next read-write open succeeds; `readonly_opens_can_coexist_with_the_writer`.
  - `memory_handles_are_independent_and_not_counted_as_the_writer`.
  - `readwrite_file_uses_wal` (the test module reads `PRAGMA journal_mode` on its own connection).
  - `readonly_open_of_missing_file_fails_and_does_not_create_it`.
  - `attached_limit_is_zero_and_defensive_is_on`.
  - **Review Focus 1:** `purana_folder_symlink_is_refused` (`.purana` is a symlink to an outside folder: read-write and read-only opens fail, nothing is created outside); `index_file_symlink_is_refused` (`index.sqlite` is a symlink to an outside file); `wal_symlink_is_refused` (**Verify** that no-follow also covers the `-wal` and `-shm` names; if not, the open checks them first and the test proves it); `reset_does_not_delete_through_a_symlink` (the outside target survives); `readwrite_open_refuses_a_hard_linked_index` (Unix; on Windows see open point 3).
  - **Review Focus 3:** `tampered_schema_is_not_executed`. Build an index file whose schema holds a view that calls `fts3_tokenizer` (not `random()` or `json_group_array`, which still run under `trusted_schema = OFF`, verified 2026-12-03; `fts3_tokenizer` fails with "unsafe use" there), and a second file whose schema holds a trigger that calls it. Open each read-write and read-only; selecting from the view, or firing the trigger, fails with `db.denied` or `db.sql`, and the function does not run.
  - `errors_hold_no_absolute_path` (a failed open and a failed statement: the error text contains neither the temp root nor any path separator sequence from it).
  - `reset_removes_the_four_files_and_nothing_else`, `reset_refuses_while_a_handle_is_open`.
  - `fts5_unicode61_and_trigram`, `json1` (ported from the spike's `db.rs` tests: MATCH `cafe` finds `Café harbour`; trigram MATCH `見の港` finds `潮見の港町`).
  - `like_finds_one_and_two_character_cjk_terms` (ADR 0001's check: trigram needs three characters, so core falls back to `LIKE`; `LIKE '%港%'` and `LIKE '%港町%'` find `潮見の港町`).
- [ ] **Step 3: Run** `cargo test -p index-db` — Expected: FAIL. **Step 4: Implement** (port the handle table, `Arc<Handle>`, `InterruptHandle` and `closing` flag from the spike). Note that rusqlite 0.43's `authorizer` takes `&mut self`, so the authorizer is installed (Task 2) on a `&mut Connection` before it is wrapped in the handle's mutex. **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): fixed open target, single writer, no-follow opens, hardened setup"`

---

### Task 2: The authorizer and its denial matrix

Spec: D-5 items 3 and 4, G-4. MUST 8. Spec section 6.3 row 8. Review Focus 2 and 4.

**Files:**
- Create: `crates/index-db/src/authorizer.rs`, `tests/authorizer.rs`, `tests/fixtures/core-sql.json`; Modify: `open.rs` (install the authorizer on every handle), `lib.rs`

**Interfaces:**
- Produces:
  - `pub struct PragmaRule { pub name: &'static str, pub read: bool, pub write_values: &'static [&'static str] }`, `pub const ALLOWED_PRAGMAS: &[PragmaRule]` and `pub const ALLOWED_FUNCTIONS: &[&str]`, each entry with a comment naming the core statement that needs it. A PRAGMA is allowed by name plus allowed values: `journal_mode = WAL` is allowed on a read-write handle, `journal_mode = DELETE` is not; `user_version` is read-only (D-5 item 3). A read with no value is checked against `read`.
  - `pub fn install(conn: &mut Connection, mode: Mode) -> rusqlite::Result<()>`. The authorizer:
    - denies `SQLITE_ATTACH` and `SQLITE_DETACH`;
    - denies every `SQLITE_PRAGMA` outside the rules above;
    - denies every `SQLITE_FUNCTION` outside `ALLOWED_FUNCTIONS`, including `load_extension` and `fts3_tokenizer`;
    - denies `AuthAction::Unknown` by default;
    - allows creation of a virtual table only for the `fts5` module;
    - denies `CREATE TEMP` actions (table, index, trigger, view) and any insert, update or delete in the `temp` schema;
    - on a read-only handle, additionally denies every write action (insert, update, delete, create, drop, alter) and every `BEGIN`.
    - A subtlety: rusqlite maps `COMMIT` to `TransactionOperation::Unknown`, so the default-deny rule must allow that one case on read-write handles (and deny it on read-only handles, where no transaction can start).
  - A denied statement surfaces as `DbError::Denied` (`db.denied`).
- Consumes: Task 1 handles.
- There is no statement pre-check for `VACUUM`. `VACUUM INTO` raises `SQLITE_ATTACH` at step time, and `SQLITE_LIMIT_ATTACHED = 0` also blocks it ("too many attached databases - max 0"); plain `VACUUM` is blocked the same way (all verified 2026-12-03). ADR 0003 records this.

- [ ] **Step 1: Record the statements core really runs.** **Verify** (D-5 item 3): an allowlist built from a text search of `packages/core/src/index/` and `packages/adapter-node/src/database.ts` is wrong, because FTS5 runs `PRAGMA data_version` internally on every `INSERT` and `MATCH`, and the SQL functions SQLite reports include `match`, `like`, `->>`, `coalesce`, `quote` and `json_group_array` (verified 2026-12-03). Instead, run core's real statements against a database wrapped to log each statement: the DDL (and `dropSchema`, `packages/core/src/index/schema.ts:83`), a full rebuild, and the incremental path, on the sample world *The Shattered Coast*. Save them to `tests/fixtures/core-sql.json` (statements with parameters, plus a `_note` field naming how it was produced). Then replay them in a Rust test under a logging authorizer and list every action, PRAGMA (name and value) and function seen. `ALLOWED_PRAGMAS` and `ALLOWED_FUNCTIONS` are exactly that list. Also record whether core ever issues `BEGIN` or a temp-schema write on a read-only handle; the answer settles open point 4 (`BEGIN` on read-only handles) and the temp rule.
- [ ] **Step 2: Write the failing denial matrix** in `tests/authorizer.rs`. A table of statements run on three handle kinds (read-write file, read-only file, in-memory), each case named. For every case on every kind, the call returns `db.denied` and has no effect (checked by a follow-up read). Where a statement names a file (`ATTACH`, `VACUUM INTO`), use an absolute path inside a temp folder: relative paths resolve against the process working directory, so a relative check proves nothing. The target file does not exist afterwards.
  - `ATTACH DATABASE '<abs>/x.sqlite' AS a`, `ATTACH ':memory:' AS a`, `DETACH DATABASE a`.
  - `VACUUM INTO '<abs>/out.sqlite'`, `VACUUM`, `vacuum into '<abs>/out.sqlite'` (case), `/* c */ VACUUM INTO '<abs>/out.sqlite'` (leading comment), and `VACUUM INTO` after a leading `;` or newline.
  - `SELECT load_extension('x')`, `SELECT load_extension('x','y')`, `SELECT fts3_tokenizer('x')`. (`readfile` and `writefile` are not used here: they fail with "no such function" before the authorizer runs, so they prove nothing.)
  - PRAGMAs outside the rules: `PRAGMA writable_schema = ON`, `PRAGMA query_only = OFF` (read-only handles must not be able to switch the layer off), `PRAGMA journal_mode = DELETE` on a read-write handle, `PRAGMA trusted_schema = ON`, `PRAGMA database_list`, `PRAGMA mmap_size = 1`, `PRAGMA user_version = 5` (write; the read is a positive control).
  - Table-valued `pragma_*` functions: `SELECT * FROM pragma_database_list` (reports `SQLITE_PRAGMA`, verified 2026-12-03).
  - Temp objects: `CREATE TEMP TABLE t(x)`, then `INSERT INTO temp.t VALUES (1)`, `CREATE TEMP VIEW`, `CREATE TEMP TRIGGER`, on every handle kind including read-only (where a temp table plus insert succeeds if left alone).
  - Virtual tables: `CREATE VIRTUAL TABLE v USING fts4(x)` denied; `USING fts5(x)` allowed on read-write and in-memory handles.
  - Read-only handles only: `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE`, `INSERT ... RETURNING 1` (the spike case), and `BEGIN`, `BEGIN IMMEDIATE`, `SAVEPOINT s` (a plain `BEGIN IMMEDIATE` succeeds on a read-only handle if only writes are denied: the authorizer sees `Transaction{Begin}` only, so every `BEGIN` is denied; open point 4).
  - Positive controls, so the authorizer is not simply denying everything: on all three handle kinds, every statement in `tests/fixtures/core-sql.json` that is legal for that kind runs, the FTS5 `MATCH` query runs, and every `ALLOWED_PRAGMAS` read succeeds; a read-write handle can `INSERT`, `CREATE TABLE`, `BEGIN`, `COMMIT` and `ROLLBACK`; a statement that uses a function not on the list but present in no core statement is denied (`SELECT random()` is the control that the list is not "everything"; keep or drop `random` according to Step 1).
- [ ] **Step 3: Run** `cargo test -p index-db --test authorizer` — Expected: FAIL.
- [ ] **Step 4: Implement** `authorizer.rs` and install it in `open.rs` before the handle is stored (so no handle ever exists without it; add a test `no_handle_is_created_without_an_authorizer` that fails the open if installing fails).
- [ ] **Step 5: Run** the matrix — Expected: PASS for every row on every kind. Run `cargo test -p index-db` — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): SQL authorizer with denial matrix on every handle kind"`

---

### Task 3: Query limits, integer policy, atomic `run_many`, interrupt and close

Spec: D-5 items 5 and 6, D-4 (interrupt), Q-6 (answered: error), G-4. MUST 13 and the rest of D-5. Spec section 6.3 row 13.

**Files:**
- Create: `crates/index-db/src/query.rs`; Modify: `lib.rs`
- Test: unit tests in `query.rs`

**Interfaces:**
- Produces, as methods on `IndexDb` taking a `HandleId`:
  - `exec(h, sql) -> Result<(), DbError>`, `begin(h)`, `commit(h)`, `rollback(h)`.
  - `run(h, sql, params: &[serde_json::Value]) -> Result<u64, DbError>`.
  - `run_many(h, sql, rows: &[Vec<serde_json::Value>]) -> Result<u64, DbError>`: one savepoint, all-or-nothing, returns summed changes.
  - `all(h, sql, params, timeout_ms: Option<u64>, max_rows: Option<usize>, max_bytes: Option<usize>) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, DbError>`: `None` means no cap. Only query blocks pass a limit, and `max_bytes` is 1 MB there (D-5 item 5, M1 section 12.3); core's internal scans pass `None` and must not break. `timeout_ms` calls the handle's `InterruptHandle` and returns `db.query_timeout`, and the handle stays usable.
  - Value mapping: null, integer, real, text. An integer outside ±(2^53 − 1) in a result returns `db.integer_out_of_range` instead of a rounded number. A blob returns `db.sql` with a clear message (the index stores none).
  - Parameter policy: a JSON number that is an `i64` binds as an integer; one that is a `u64` above `i64::MAX` returns `db.integer_out_of_range`; a float binds as real; a string binds as text.
  - `close(h)` interrupts a running query and waits for it; `close_all` does this for every handle.
- Consumes: Task 1 handles and Task 2 authorizer (every statement runs under it).
- Contract for Plan 3: these method names and signatures are what `shell-api` wraps for the `db_*` commands. They match the spike's `db_*` commands so `adapter-host` changes stay small.

- [ ] **Step 1: Write failing tests** (ported from the spike, plus new):
  - `run_many_is_atomic` (UNIQUE violation on row 2: error, count 0), `run_many_sums_changes` (1000 rows), `rollback_discards`, `commit_keeps`, `run_many_inside_a_transaction_nests`.
  - `timeout_interrupts_runaway_query` (recursive CTE, `timeout_ms` 500 → `db.query_timeout` within 1.5 s; then `SELECT 1` works), `max_rows_caps_results` (5000-row CTE, cap 1000 → 1000), `max_bytes_caps_results`, `none_means_no_cap` (the same CTE with all caps `None` returns all 5000 rows).
  - The five spike tests that ADR 0003's checks table relies on: `timeout_does_not_start_while_waiting_for_the_lock` (a second caller waiting for the handle lock does not burn its timeout), `close_immediately_after_query_start_never_hangs`, `value_mapping_round_trips` (null, integer, real, text, and the blob error), `readonly_rejects_writes`, `handles_are_unique_and_unknown_handle_errors`.
  - `close_during_query_returns_promptly` (a runaway query on a thread; `close` interrupts it; both return within 2 s), `close_all_closes_every_handle`, `calls_after_close_are_unknown_handle`.
  - **MUST 13:** `integer_above_2_pow_53_is_an_error` (`SELECT 9007199254740993` → `db.integer_out_of_range`), `integer_at_the_limit_is_returned` (`9007199254740991` → exact), `negative_limit_is_an_error` (`-9007199254740993`), `parameter_u64_above_i64_max_is_an_error` (a JSON `u64` such as `18446744073709551615` → `db.integer_out_of_range`), `parameter_i64_max_binds_exactly`.
  - `calls_on_one_handle_are_serialised` (two threads; no interleaving of a `begin … commit` pair).
  - `readonly_handle_still_runs_all_with_limits` (the limits apply to read-only handles too).
- [ ] **Step 2: Run** `cargo test -p index-db query::` — Expected: FAIL. **Step 3: Implement** (port the spike's value mapping, `run_many` savepoint, interrupt loop). **Step 4: Run** `cargo test -p index-db` — Expected: PASS; fmt, clippy, `cargo deny check` exit 0.
- [ ] **Step 5: Run the whole set** from the repo root: `pnpm desktop:check` — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): limits, integer policy, atomic run_many, interrupt and close"`

---

## Spec decision and MUST coverage

| Spec item | Where in this plan |
|---|---|
| D-4 (rusqlite bundled; ADR 0003 records it; engine pin verified) | Task 1 |
| D-5 item 1 (fixed open targets) | Task 1 |
| D-5 item 2 (one writer, read-only flags) | Task 1 |
| D-5 item 3 (authorizer, limits, defensive, `VACUUM INTO`) | Tasks 1, 2 |
| D-5 item 4 (read-only write denial) | Task 2 |
| D-5 item 5 (limits) | Task 3 |
| D-5 item 6 (integers above 2^53) | Task 3 |
| D-5 item 7 (`db_reset_index`) | Task 1 (`reset_index`; the command is Plan 3) |
| D-11 (`db.*` codes) | Tasks 1, 3 (enums and codes; generation in Plan 3) |
| G-4 (SQL cannot reach another file) | Tasks 1, 2 |
| G-1 (SQL contract) | Task 3 (ported tests; contract run in Plan 3) |

| MUST | Status after this plan |
|---|---|
| 8 SQL authorizer, `LIMIT_ATTACHED = 0`, open limited to the index | Tasks 1, 2 |
| 13 Integers above 2^53 | Task 3 |

The other MUSTs are covered by plan 1 or by Plan 3.

## Next plans

**Plan 3: the shell** (not written yet; it is written after plans 1 and 2 land, against the real crates). Outline:

- **Watcher (D-7).** Port the spike's `watch.rs` into the `watch` crate with three changes: `rescan` events on any directory create, remove or rename, an existence and regular-file check before `add` and `change`, and `{ type: "rescan", path: "" }` on overflow or error. Add the 200-file burst test and a folder move-in and move-out test, and the `FsEvent` `rescan` interface change in `packages/core` with its contract test.
- **`shell-api` and the Tauri commands (D-2, D-5, D-6, D-8, D-15).** Session state (the lifecycle diagram in spec section 4), `world_pick` and `world_reopen` with native dialogs, export grant persistence, `open_external` with confirmation, `db_reset_index`, payload caps (MUST 9), the `contract-run` Cargo feature and the release-build ACL check (MUST 7). Every command is added through the plan 1 Task 4 contract.
- **Asset scheme and navigation lock (MUST 6, MUST 12).** The `purana-asset://` scheme on `WorldScope`, and the Rust-built window with the navigation lock.
- **Drag and drop (D-2 item 8).** The Rust drop handler and its staging folder. Blocked on open point 4 of plan 1 (`dragDropEnabled`).
- **Bindings and `adapter-host` (D-8, D-11).** `ts-rs` generation into `packages/adapter-host/src/generated/shell.ts`, the regenerate-and-diff check, the command table, `build.rs` and capability parity test, `packages/adapter-host` (transport, `FileStore`, `Watcher`, `Database`, chunked `runMany`, buffered `entries`, chunked `randomBytes` for MUST 10), error mapping by code. Generated-bindings parity (the G-7 half that plan 1 cannot check) belongs here.
- **The in-app contract run on all three OSes.** Includes the non-BMP list-order contract test (D-8 item 5) and the Windows race case from plan 1 open point 6.

## Open points for the maintainer

1. **Plan split.** See plan 1, open point 1: three plans, with this one needing only Part A of plan 1. Recommended: keep the split.
2. **`db.sql` code.** D-11's error list has no code for an ordinary SQL error (a syntax error, a constraint failure). Task 1 adds `db.sql`. Recommended: confirm the name.
3. **No-follow and link-count policy for the index.** Task 1 opens every index handle with `SQLITE_OPEN_NOFOLLOW` and refuses a read-write open when the link count is above 1, so a cloned world cannot send the writer outside it. Windows has no stable std API for the link count, and `unsafe` is denied. Recommended: make the link-count check Unix-only, keep no-follow everywhere, and record the Windows gap in ADR 0003.
4. **`BEGIN` on read-only handles.** A `BEGIN` succeeds on a read-only handle unless the authorizer denies it. Task 2 denies all of them. Recommended: deny, unless Task 2 Step 1 shows core starts a transaction on a read-only handle; then allow `BEGIN` only (never `BEGIN IMMEDIATE` or `EXCLUSIVE`).
5. **Where `db_reset_index` deletes.** `world-fs` refuses the reserved index paths, so it has no primitive for the delete. Task 1 puts `reset_index` in `index-db/src/open.rs`. Recommended: keep that, and update D-5 item 7 to say so.
