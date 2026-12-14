# Desktop Shell Plan 2: `index-db` (hardened SQLite layer)

> Steps use checkbox (`- [ ]`) syntax for tracking.

- **Status:** Approved by Jethro (PR #9 merged 2026-12-09); open points answered 2026-12-09 (see "Decisions" at the end).

- **Location:** *Amended (core-port plan, 2026-12-13): the Cargo workspace is at the repo root since core-port task T0. Wherever this plan says `apps/desktop/crates/index-db`, read `crates/index-db`; `shell-api` is `core-api`; cargo runs from the repo root. The original text below is kept as approved.*
- **Depends on:** Part A of [plan 1](2026-12-03-desktop-shell-plan-01-rust-foundations.md) (Tasks 1 to 5: the workspace, the lints, `disallowed-methods`, `cargo-deny`, CI), the Windows probe in Plan 1 Task 6 and the licence check in Plan 1 Task 8 Step 1. `reset_index` uses `cap-std`, so the probe result applies to it. It does not need the rest of Part B (`world-fs`): `index-db` does not use that crate.
  - *Amended (core-port plan, 2026-12-13): this dependency list applies from Task 1 on (the file layer: `cap-std`, the Windows probe, the licence check). Task 3a needs only Part A at the repo root.*
- **Also depends on:** [ADR 0003](../decisions/0003-desktop-sqlite-engine.md), which is merged, and the D-9 adapter-node change, which is done. The engine pin in Task 1 is recorded against ADR 0003. ADR 0003 does not yet record the open-race risk; Task 1 Step 7 adds it.

**Goal:** A SQLite layer (`index-db`) that opens only the world's index file, allows one writer, refuses every statement that could reach another file, and caps results. It is proven by a denial matrix on every handle kind and by tests that hard-linked, symlinked and junctioned index files are refused. It needs no Tauri.

**Architecture:** One library crate, `apps/desktop/crates/index-db`, using `rusqlite` 0.43.0 with `features = ["bundled", "hooks", "limits"]` (SQLite 3.54.1, verified 2026-12-03). `bundled` gives the engine, `hooks` gives the authorizer and `limits` gives `set_limit`. The crate returns its own typed error with stable dotted codes. It does not depend on `world-fs`, `tauri` or `shell-api`. The index file path is built inside the crate from the canonical world root, so no function takes an arbitrary database path. On Windows the crate also uses `winapi-util` 0.1.11 (`Unlicense OR MIT`, already in the registry, verified 2026-12-03) for the link count and file identity through a safe API, because `std` has none on stable and `unsafe` is denied. `reset_index` and the folder checks use `cap-std`, adopted in Plan 1 Task 7.

**Spec:** `docs/specs/2026-12-03-tauri-desktop-shell-design.md` (D-4, D-5, D-11, G-4). ADR 0002 MUST 8 and MUST 13. Background: `docs/decisions/0001-sqlite-engine.md`, `docs/decisions/0002-desktop-shell.md`, [ADR 0003](../decisions/0003-desktop-sqlite-engine.md) (desktop SQLite engine). User-written SQL: M1 spec §8.5 (query blocks) and §12.3 (`query_sql`).

## Global Constraints

- The Global Constraints of plan 1 apply here (SPDX lines, `git commit -s`, synthetic content, the TypeScript workspace never calls `cargo`, **Verify** for every "to verify", "check" or "may").
- `rusqlite` connections are opened only in `index-db/src/open.rs`. That file has no module-level allow: `#[allow(clippy::disallowed_methods, reason = "...")]` sits on each named function that needs one, and the allow-location script (Plan 1, Task 2) checks that those functions call only `Connection::open_with_flags`, `Connection::open_in_memory_with_flags`, `Dir::open_ambient_dir`, `Dir::remove_file`, `std::fs::symlink_metadata` and, on Windows, `std::fs::OpenOptions::open` with `custom_flags`. Test code may call disallowed methods (plan 1, Task 2).
- Error values and messages never hold an absolute path. rusqlite open errors include the full path, so `open.rs` maps them to fixed messages.
- The crate needs only the platform C compiler to build.

## Review Focus

1. **A cloned world where `.purana` or any index file is a symlink, a Windows junction or a hard link.** Must not give a handle that writes `-wal`, `-shm`, `-journal` or the database outside the world, and `reset_index` must not delete outside it. `SQLITE_OPEN_NOFOLLOW` stops a symlink on Unix only and never a hard link, so the crate checks explicitly. Test in Task 1.
2. **`VACUUM INTO` and `ATTACH` on every handle kind** (read-write, read-only, in-memory). Test in Task 2.
3. **A tampered or old index file** opened under `trusted_schema = OFF` and the defensive flag. Test in Task 1.
4. **Allowlists that come from real statements,** not from a text search, and that do not break user-written query blocks (M1 §8.5, §12.3). Test in Task 2.

---

## File Structure

```
apps/desktop/crates/index-db/
  Cargo.toml                                features bundled, hooks, limits
  src/lib.rs, error.rs, open.rs, authorizer.rs, query.rs
  tests/authorizer.rs                       denial matrix
  tests/fixtures/core-sql.json              statements recorded from core (Task 2)
  tests/fixtures/query-blocks.json          user-written read-only queries, positive controls (Task 2)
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
- Create: `crates/index-db/src/{error.rs,open.rs,lib.rs}` (`open.rs` has item-level allows on named functions only); Modify: `Cargo.toml`, `scripts/check-allow-locations.mjs` and its node test (add the `open.rs` function names to the table), `docs/decisions/0003-desktop-sqlite-engine.md` (Step 7)
  - *Amended (core-port plan, 2026-12-13): `error.rs` and `open.rs` are created and `lib.rs` is modified by Task 3a, so here all three are Modify. Task 1 adds the file-handle code to `open.rs` and the remaining `DbError` use; `Cargo.toml` already has `rusqlite` and `serde_json` from 3a.*
- Test: unit tests in `open.rs`

**Interfaces:**
- Produces:
  - `pub enum DbError { NoWorld, WriterBusy, Denied, QueryTimeout, IntegerOutOfRange, UnknownHandle, Sql(String), Io(String) }` with `code()` returning `world.none_open`, `db.writer_busy`, `db.denied`, `db.query_timeout`, `db.integer_out_of_range`, `db.unknown_handle`, `db.sql`, `io.other`. All are in the spec's D-11 list; `db.sql` for a plain SQL error was added to that list on 2026-12-09. `Sql` and `Io` hold sanitised text: no absolute path, as rusqlite open errors would otherwise pass through.
  - `pub struct IndexDb` with `IndexDb::new(canonical_world_root: Option<PathBuf>) -> IndexDb`, `open_index(&self, mode: Mode) -> Result<HandleId, DbError>`, `open_memory(&self) -> Result<HandleId, DbError>`, `reset_index(&self) -> Result<(), DbError>`, `close(&self, HandleId) -> Result<(), DbError>`, `close_all(&self)`. With `None` (no world open, spec section 4) `open_memory` works and `open_index` and `reset_index` return `world.none_open`. `close` returns `DbError::UnknownHandle` for a handle that does not exist. `Mode` is `ReadWrite` or `ReadOnly`. `HandleId` is a `u32`. The caller (`shell-api`, Plan 3) passes the canonical root of the open world; the crate derives `<root>/.purana/index.sqlite` itself. The root must be canonical, because no-follow opens refuse a symlink in any path component, and on macOS the temp folder itself is behind one (`/var` to `/private/var`).
  - `reset_index` is the delete behind `db_reset_index` (D-5 item 7). It lives here because `world-fs` refuses the reserved paths. It refuses while any handle is open. It opens `.purana` as a `cap_std` `Dir` handle without following links; if `.purana` is a symlink or a reparse point it returns `db.denied` and removes nothing. For each of `index.sqlite`, `-wal`, `-shm` and `-journal` it does a no-follow stat through that handle and then unlinks the entry through the handle if it is any non-directory entry: a regular file, a hard link or a symlink. Unlinking a hard link or a symlink removes only the name and never changes its target, so reset can recover from exactly the state that the open check refuses. It does not check the link count. If the entry is a directory (or a directory link), it returns `db.denied` and removes nothing: reset never descends into or follows a directory. It removes nothing else.
  - **Index file check, before every open (read-write and read-only):** `check_index_files(root)` looks at `.purana` and the four names `index.sqlite`, `index.sqlite-wal`, `index.sqlite-shm` and `index.sqlite-journal` without following links. It refuses (`db.denied`, fixed message) a symlink or a Windows reparse point (junction included) at `.purana` or at any of the four names that exists, and a link count above 1 on any of the four names that exists. SQLite opens `-wal` and `-shm` itself, so the link check on `index.sqlite` alone is not enough, and read-only connections write `-shm` too. It returns the identity (device and inode, or volume serial and file ID) of `index.sqlite` if it exists. How, in the **production** check (not only in tests):
    - Unix: `symlink_metadata().file_type().is_symlink()` and `MetadataExt::nlink()`.
    - Windows: `symlink_metadata()` reports a junction as a symlink (the name-surrogate tag; to verify on the Windows runner, Step 1), and the check also tests `std::os::windows::fs::MetadataExt::file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT`. The `File` used to read the link count and identity is opened with `OpenOptionsExt::custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)`, so a link swapped in after `symlink_metadata` is not followed. The link count and identity come from `winapi_util::file::information(&File)` (`number_of_links()`, `volume_serial_number()`, `file_index()`), a safe call.
  - **Close the open race: re-check after setup.** The check and the open are not atomic, and the web view can win the gap. A read-only handle creates `-wal` and `-shm` at its first read, not at open; a read-write handle creates them at `PRAGMA journal_mode=WAL` (verified 2026-12-03). On APFS, `index.ſqlite-wal` (long s) opens the same file as `index.sqlite-wal`, so a web view that moves a hard link to that name between the check and the open gets SQLite to write outside the world. On a probe (check passes, open, move the planted link, setup, one INSERT) an outside file went from 18 to 4152 bytes, and a hard-linked `-shm` was truncated and rewritten even by a read-only handle (verified 2026-12-03). So `open.rs` does this, in order:
    1. `check_index_files` (above), keeping the `index.sqlite` identity (or "absent").
    2. Open and run the setup.
    3. Force the WAL and SHM files open now: `PRAGMA journal_mode=WAL` on a read-write handle, `SELECT 1 FROM sqlite_schema LIMIT 1` on a read-only handle. Task 2 installs the authorizer after this step, and it allows both statements.
    4. Run `check_index_files` again and compare the `index.sqlite` identity with the one from step 1. A new file that the read-write open created is accepted. On a changed identity, or any failed check, close the connection and return `db.denied`.
    The re-check runs before the handle is stored and before any caller statement. Plan 1 Tasks 7 and 12 also make the web view's `fs_rename` unable to plant a link at these names (reserved names with full case folding, and no hard-linked source into `.purana/`), so two layers must both fail.
  - Setup applied to every connection, before any statement that reads the schema: `SQLITE_OPEN_NOFOLLOW` (effective on Unix only; on Windows the explicit check above is the protection), `SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_DBCONFIG_DEFENSIVE` on, `PRAGMA trusted_schema = OFF` (also through `SQLITE_DBCONFIG_TRUSTED_SCHEMA`), WAL for a read-write file handle, `SQLITE_OPEN_READ_ONLY` plus `query_only = ON` for read-only handles, `SQLITE_OPEN_NO_MUTEX`.
- *Amended (core-port plan, 2026-12-13): Task 1 also consumes Task 3a's handle table and memory-handle open path (see the note under Task 3), and `open_memory`, `close` and `close_all` are produced by Task 3a, not here.*
- Consumes: nothing from plan 1 except the workspace, the checks and the `cap-std` pin; the crate does not use `world-fs`. `open.rs` opens the world root with `cap_std::fs::Dir::open_ambient_dir` in a named function with an item-level allow (spec D-12 item 2).

- [ ] **Step 1: Verify the engine pin and the flags.** **Verify** (D-4): with `features = ["bundled", "hooks", "limits"]`, `SELECT sqlite_version()` returns `3.54.1`; `SQLITE_DBCONFIG_TRUSTED_SCHEMA`, `set_db_config`, `set_limit` and `SQLITE_OPEN_NOFOLLOW` exist in rusqlite 0.43.0 (verified 2026-12-03); `SQLITE_OPEN_NOFOLLOW` refuses a symlink in any path component with "unable to open database file" (verified 2026-12-03 on macOS); `DEFENSIVE` blocks `writable_schema` (verified 2026-12-03). Re-confirm each in the crate's first test, and confirm the build needs only the platform C compiler (a clean `cargo build -p index-db` on a machine with Xcode tools and no extra packages). If the version differs, update this plan and ADR 0003 to the real one.
  - *Amended (core-port plan, 2026-12-13): the `sqlite_version()` pin check (`3.54.1`) and the `cargo deny check` run, for `rusqlite` with `features = ["bundled", "hooks", "limits"]`, move to Task 3a, which first brings `rusqlite` in. Task 1 keeps the NOFOLLOW, Windows and `winapi-util` verifications below.*
  - **Verify** (B2): in the bundled source, only the Unix VFS reports symlinks (`unixFullPathname`); `winFullPathname` and `winOpen` do not handle reparse points, so `SQLITE_OPEN_NOFOLLOW` does nothing on Windows (verified 2026-12-03 by reading sqlite3.c: the `SQLITE_OK_SYMLINK` result comes only from `unixFullPathname`, line 47688, and `winOpen`, line 53563, has no reparse-point handling). The Windows job proves the explicit check.
  - **Verify** (Windows runner): `std`'s `is_symlink()` on `symlink_metadata` reports a junction (the name-surrogate reparse tag). The production check does not depend on it, because it also tests the reparse-point attribute, but the test names should say which one caught the junction.
  - **Verify** (Windows runner): does refusing every reparse point refuse worlds in OneDrive folders? OneDrive marks cloud files with its own reparse tags. If a normal OneDrive world is refused, allow only OneDrive's cloud-file reparse tags and still refuse junctions and symlinks (Decisions, point 6).
  - **Verify:** SQLite on Windows opens the `\\?\` form of the canonical root (the form `canonicalize` returns there). If it does not, strip the prefix for the open only.
  - **Verify:** `winapi-util` 0.1.11 and its dependencies pass `cargo deny check licenses` as a `cfg(windows)` dependency; if not, stop and ask, as in Plan 1 Task 8 Step 1.
- [ ] **Step 2: Write failing tests:**
  - `open_without_world_fails_unless_memory` (ported from the spike's `db.rs` test of the same name; ADR 0003 checks table, row 12): `IndexDb::new(None)` gives `world.none_open` for `open_index`, and `open_memory` works.
  - `index_path_is_fixed` (no function accepts a path; `open_index` on a world root without `.purana` creates the folder for read-write and fails with `io.other` for read-only without creating anything).
  - `second_readwrite_open_is_writer_busy`; after `close` the next read-write open succeeds; `readonly_opens_can_coexist_with_the_writer`.
  - `memory_handles_are_independent_and_not_counted_as_the_writer`.
  - `readwrite_file_uses_wal` (the test module reads `PRAGMA journal_mode` on its own connection).
  - `readonly_open_of_missing_file_fails_and_does_not_create_it`. On Windows: `windows_link_count_file_is_opened_without_following_reparse_points` (a junction swapped in after `symlink_metadata` is not followed by the link-count read).
  - `attached_limit_is_zero_and_defensive_is_on`.
  - **Review Focus 1.** Each test plants an outside file with known bytes (`outside.txt`, "PRECIOUS USER DATA"), opens the index read-write and read-only where the case allows, writes through the read-write handle where it opens, and asserts both the refusal (`db.denied`) and that the outside file's bytes are unchanged and no new file appears outside the world. Verified 2026-12-03: with `.purana/index.sqlite-wal` hard-linked to such a file, a read-write open and one write left 12,392 bytes of WAL frames in it.
    - Symlinks (Unix; Windows where the runner allows directory symlinks, otherwise a reported gap): `purana_folder_symlink_is_refused`, `index_file_symlink_is_refused`, `wal_symlink_is_refused`, `shm_symlink_is_refused`, `journal_symlink_is_refused`.
    - Hard links (Unix and Windows): `index_hard_link_is_refused`, `wal_hard_link_is_refused`, `shm_hard_link_is_refused`, `journal_hard_link_is_refused`, on read-write and read-only opens.
    - Windows junction (`cmd /c mklink /J`, no admin rights): `purana_folder_junction_is_refused`, `reset_does_not_delete_through_a_junction`.
    - **The open race (F1).** `open_refuses_a_link_planted_after_the_check` for read-write and read-only: a `#[cfg(test)]` fault point between `check_index_files` and the open plants a hard link to the outside file at `.purana/index.sqlite-wal` (and a second case at `index.ſqlite-wal` on a case-folding file system, and a third at `-shm`). Expected: `db.denied`, no handle stored, and the outside bytes unchanged. **Verify:** whether the forced WAL open in step 3 already writes to a hard-linked `-wal` or truncates a hard-linked `-shm` before the re-check runs. If it does, the test asserts only what holds (no caller statement ever runs, the database file and the WAL are not written) and the exact residual goes into ADR 0003 in Step 7. `open_refuses_a_swapped_index_identity` (the hook replaces `index.sqlite` with another file between check and open: `db.denied`).
    - Reset recovers (F6). `reset_recovers_from_a_hard_linked_wal` (a hard-linked `-wal` makes `open_index` return `db.denied`; `reset_index` unlinks it; `open_index` then succeeds; the outside file's bytes are unchanged). `reset_unlinks_a_symlink_and_leaves_its_target` (each of the four names as a symlink to an outside file: the names are gone, the outside file survives). `reset_refuses_a_directory_entry` (a directory named `index.sqlite`: `db.denied`, nothing removed). `reset_does_not_delete_through_a_symlink` (`.purana` is a symlink: `db.denied`, the outside target survives). `reset_with_an_entry_swapped_for_a_hard_link_after_the_folder_check_leaves_the_target` (a test hook swaps an entry for a hard link between the folder check and the unlink; the unlink removes the link name only and the outside file survives).
  - **Review Focus 3:** `tampered_schema_is_not_executed`. Build an index file whose schema holds a view that calls `fts3_tokenizer` (not `random()` or `json_group_array`, which still run under `trusted_schema = OFF`, verified 2026-12-03; `fts3_tokenizer` fails with "unsafe use" there), and a second file whose schema holds a trigger that calls it. Open each read-write and read-only; selecting from the view, or firing the trigger, fails with `db.denied` or `db.sql`, and the function does not run. The `trusted_schema` part of this test runs with an allow-all authorizer (a test-only switch), because the real authorizer already denies `fts3_tokenizer` and would hide whether `trusted_schema = OFF` works.
  - `errors_hold_no_absolute_path` (a failed open and a failed statement: the error text contains neither the temp root nor any path separator sequence from it).
  - `reset_removes_the_four_files_and_nothing_else`, `reset_refuses_while_a_handle_is_open`.
  - `fts5_unicode61_and_trigram`, `json1` (ported from the spike's `db.rs` tests: MATCH `cafe` finds `Café harbour`; trigram MATCH `見の港` finds `潮見の港町`).
  - `like_finds_one_and_two_character_cjk_terms` (ADR 0001's check: trigram needs three characters, so core falls back to `LIKE`; `LIKE '%港%'` and `LIKE '%港町%'` find `潮見の港町`).
- [ ] **Step 3: Run** `cargo test -p index-db` — Expected: FAIL.
- [ ] **Step 3b: Add the `disallowed-methods` canary.** Temporarily call `rusqlite::Connection::open` (and `open_with_flags`, `open_in_memory`) outside `open.rs` and run clippy — Expected: FAIL naming the reason from Plan 1 Task 2. Remove it. The canary proves the Plan 1 entries resolve in this crate.
  - *Amended (core-port plan, 2026-12-13): moved to Task 3a, because 3a is the first task that brings `rusqlite` into the crate. Task 1 does not repeat it.*
- [ ] **Step 4: Implement** (port the handle table, `Arc<Handle>`, `InterruptHandle` and `closing` flag from the spike). Note that rusqlite 0.43's `authorizer` takes `&mut self`, so the authorizer is installed (Task 2) on a `&mut Connection` before it is wrapped in the handle's mutex. Run the dbconfig flags and limits before any statement that loads the schema. **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
  - *Amended (core-port plan, 2026-12-13): the handle table (`Arc<Handle>`, `InterruptHandle`, `closing` flag) exists from Task 3a. Task 1 adds to it the file-handle open path (`open_file_handle`, `open_index`), `check_index_files` and the post-open re-check, and `reset_index`, and reuses 3a's per-connection setup for file handles.*
- [ ] **Step 6: Update the allow-location table.** Add the `open.rs` function names (`check_index_files`, `open_file_handle`, `open_memory_handle`, `reset_files`) and their enumerated call set to the table in `scripts/check-allow-locations.mjs`, with node tests: a module-level allow in `open.rs` exits 1; a call to `std::fs::write` in `open_file_handle` exits 1. Run `node scripts/check-allow-locations.mjs .` — Expected: exit 0.
  - *Amended (core-port plan, 2026-12-13): the `open_memory_handle` entry is already in the table, from plan 1 Part A (`scripts/check-allow-locations.mjs`, `functions: ['check_index_files', 'open_file_handle', 'open_memory_handle', 'reset_files']`), so this step adds only what is not there yet (any enumerated call-set change that `check_index_files`, `open_file_handle` and `reset_files` need) and the node tests for them. Task 3a adds nothing to the table.*
- [ ] **Step 7: Record the residual risk in ADR 0003.** Add a short section to `docs/decisions/0003-desktop-sqlite-engine.md`, under "The authorizer and handle rules", that says: the index file check and the open are not atomic; the web view can trigger the gap through `fs_rename`; SQLite creates `-wal` and `-shm` at setup (read-write) or at the first read (read-only); on a case-folding file system a case-fold alias of a reserved name opens the same file; and the post-open re-check (the four-step open sequence in Task 1), with the reserved-name folding in Plan 1 Task 7, closes the window before any caller statement runs. Add whatever the Step 2 **Verify** found about the first open of a hard-linked `-wal` or `-shm`. Add check 13's new rows (hard-link, symlink and open-race refusals) to the checks table as "not run yet" for Windows and Linux. Run `pnpm lint` — Expected: exit 0.
- [ ] **Step 8: Commit** `git commit -s -m "feat(index-db): fixed open target, single writer, no-follow opens, hardened setup"`

---

### Task 2: The authorizer and its denial matrix

Spec: D-5 items 3 and 4, G-4. MUST 8. Spec section 6.3 row 8. Review Focus 2 and 4.

**Files:**
- Create: `crates/index-db/src/authorizer.rs`, `tests/authorizer.rs`, `tests/fixtures/core-sql.json`, `tests/fixtures/query-blocks.json`; Modify: `open.rs` (install the authorizer on every handle), `lib.rs`

**Interfaces:**
- Produces:
  - `pub struct PragmaRule { pub name: &'static str, pub read: bool, pub read_arg: bool, pub write_values: &'static [&'static str] }`, `pub const ALLOWED_PRAGMAS: &[PragmaRule]`, `pub const ALLOWED_FUNCTIONS: &[&str]` and `pub const DENIED_FUNCTIONS: &[&str]`, each `ALLOWED_PRAGMAS` entry with a comment naming the core statement that needs it. A PRAGMA is allowed by name plus allowed values: `journal_mode = WAL` is allowed on a read-write handle, `journal_mode = DELETE` is not; `user_version` is read-only (D-5 item 3). A read with no value is checked against `read`. A read that takes an argument (`PRAGMA table_info(t)`) is checked against `read_arg`, which is `false` unless Step 1 shows core uses it. **Matching is case-insensitive:** the authorizer receives the pragma name and value as typed (`JOURNAL_MODE`, `Delete`), possibly with a schema prefix (`main.journal_mode`) or in call form (`journal_mode('delete')`), and all of these must reach the same rule.
  - **Function allowlist.** `ALLOWED_FUNCTIONS` is SQLite's own built-in scalar, aggregate, window, date and time, math and JSON functions, plus the FTS5 auxiliary functions (`bm25`, `highlight`, `snippet`) and `match`. `DENIED_FUNCTIONS` holds the rest: `load_extension`, `fts3_tokenizer` and any other function that loads code or touches a file. It is not "exactly the functions in core's statements": query blocks (M1 §8.5) and `query_sql` (M1 §12.3) are user-written SQL, and an allowlist of only core's own statements would reject `SELECT COUNT(*), lower('A')` (verified 2026-12-03: it raises `Function{count}` and `Function{lower}`). The spec rules out user-visible behaviour changes. The test `every_builtin_function_is_decided` reads `pragma_function_list` on the bundled SQLite and fails if any function is in neither list, so a SQLite upgrade forces a decision.
  - `pub fn install(conn: &mut Connection, mode: Mode) -> rusqlite::Result<()>`. The authorizer:
    - denies `SQLITE_ATTACH` and `SQLITE_DETACH`;
    - denies every `SQLITE_PRAGMA` outside the rules above;
    - denies every `SQLITE_FUNCTION` not in `ALLOWED_FUNCTIONS`, including `load_extension` and `fts3_tokenizer`;
    - denies `AuthAction::Unknown` by default (`ATTACH 'x'||'y'` arrives as `Unknown{code:24}`, verified 2026-12-03);
    - allows creation of a virtual table only for the `fts5` module;
    - denies every create, drop, alter, insert, update and delete action whose `database_name` is `temp`, and the `CREATE TEMP` action kinds (table, index, trigger, view). The rule is keyed on the database name for every action, because `CREATE TABLE temp.t2` reports `CreateTable` with `database_name = Some("temp")`, not a temp-specific action;
    - **on a read-only handle, an allowlist instead of a denylist:** only `Select`, `Read`, `Recursive`, functions on `ALLOWED_FUNCTIONS`, PRAGMA reads on `ALLOWED_PRAGMAS`, and the transaction operations that Step 1 shows core needs on a read-only handle (none, unless Step 1 says otherwise). Everything else is denied, including every write action and every other transaction operation.
    - Transaction wording: rusqlite maps `COMMIT` and `END` to `Transaction { operation: TransactionOperation::Unknown }`, which is not `AuthAction::Unknown`, so the default-deny for `AuthAction::Unknown` does not hide it. On a read-write handle `Transaction` operations (begin, commit, rollback, and the `Unknown` operation for `COMMIT`/`END`) are allowed; on a read-only handle they are denied unless Step 1 allows them.
  - A denied statement surfaces as `DbError::Denied` (`db.denied`).
- Consumes: Task 1 handles.
- There is no statement pre-check for `VACUUM`. `VACUUM INTO` raises `SQLITE_ATTACH` at step time, and `SQLITE_LIMIT_ATTACHED = 0` also blocks it ("too many attached databases - max 0"); plain `VACUUM` is blocked the same way (all verified 2026-12-03). ADR 0003 records this.

- [ ] **Step 1: Record the statements core really runs.** **Verify** (D-5 item 3): an allowlist built from a text search of `packages/core/src/index/` and `packages/adapter-node/src/database.ts` is wrong, because FTS5 runs `PRAGMA data_version` internally; it shows up on the read-only handle that runs a `MATCH` query, not after an `INSERT` on the read-write one (verified 2026-12-03). Instead, run core's real statements against a database wrapped to log each statement: the DDL (and `dropSchema`, `packages/core/src/index/schema.ts:83`), a full rebuild, and the incremental path, on the sample world *The Shattered Coast*. Save them to `tests/fixtures/core-sql.json` (statements with parameters, plus a `_note` field naming how it was produced). Then replay them in a Rust test under a logging authorizer and list every action, PRAGMA (name and value) and function seen. `ALLOWED_PRAGMAS` is exactly the PRAGMAs seen (with read-with-argument forms recorded in `read_arg`). Every function seen must already be in `ALLOWED_FUNCTIONS`; a function seen that is not is a bug in the list, not a new entry to add blindly. Also record whether core ever issues `BEGIN` or a temp-schema write on a read-only handle; the answer settles the `BEGIN` rule on read-only handles (spec D-5 item 4) and the temp rule.
  - Add `tests/fixtures/query-blocks.json`: representative read-only queries as a user would write them for a query block or `query_sql`, from M1 §8.5 and §12.3, for example `SELECT id, title FROM q_entries WHERE template = 'npc' ORDER BY title`, `SELECT COUNT(*), lower('A')`, `group_concat`, `json_extract`, `strftime`, `coalesce`, `instr`, `printf`, a window function with `row_number() OVER`, a recursive CTE, and an FTS5 `MATCH` with `bm25` and `snippet`. They are positive controls in Step 2.
- [ ] **Step 2: Write the failing denial matrix** in `tests/authorizer.rs`. A table of statements run on three handle kinds (read-write file, read-only file, in-memory), each case named. For every case on every kind, the call returns `db.denied` and has no effect (checked by a follow-up read). Where a statement names a file (`ATTACH`, `VACUUM INTO`), use an absolute path inside a temp folder: relative paths resolve against the process working directory, so a relative check proves nothing. The target file does not exist afterwards.
  - `ATTACH DATABASE '<abs>/x.sqlite' AS a`, `ATTACH ':memory:' AS a`, `DETACH DATABASE a`.
  - `VACUUM INTO '<abs>/out.sqlite'`, `VACUUM`, `vacuum into '<abs>/out.sqlite'` (case), `/* c */ VACUUM INTO '<abs>/out.sqlite'` (leading comment), and `VACUUM INTO` after a leading `;` or newline.
  - `SELECT load_extension('x')`, `SELECT load_extension('x','y')`, `SELECT fts3_tokenizer('x')`. (`readfile` and `writefile` are not used here: they fail with "no such function" before the authorizer runs, so they prove nothing.)
  - PRAGMAs outside the rules: `PRAGMA writable_schema = ON`, `PRAGMA query_only = OFF` (read-only handles must not be able to switch the layer off), `PRAGMA journal_mode = DELETE` on a read-write handle, and its other spellings `PRAGMA JOURNAL_MODE=Delete`, `PRAGMA main.journal_mode='delete'` and `PRAGMA journal_mode('delete')`, `PRAGMA trusted_schema = ON`, `PRAGMA database_list`, `PRAGMA mmap_size = 1`, `PRAGMA user_version = 5` (write; the read is a positive control), and `PRAGMA table_info(t)` (denied unless Step 1 shows core uses it).
  - Table-valued `pragma_*` functions: `SELECT * FROM pragma_database_list` (reports `SQLITE_PRAGMA`, verified 2026-12-03).
  - Temp objects: `CREATE TEMP TABLE t(x)`, then `INSERT INTO temp.t VALUES (1)`, `CREATE TABLE temp.t2(x)`, `CREATE TEMP VIEW`, `CREATE TEMP TRIGGER`, on every handle kind including read-only. (On a read-only handle the engine already stops a temp table plus insert, with "attempt to write a readonly database" under `query_only = ON`, verified 2026-12-03, so the authorizer is the second layer there and the first on the others.)
  - Virtual tables: `CREATE VIRTUAL TABLE v USING fts4(x)` denied; `USING fts5(x)` allowed on read-write and in-memory handles.
  - Read-only handles only: `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE`, `INSERT ... RETURNING 1` (the spike case), and `BEGIN`, `SAVEPOINT s`, `COMMIT`, `END`, `ROLLBACK`, `RELEASE s` (denied by the allowlist unless Step 1 allows them; `BEGIN IMMEDIATE` and `BEGIN EXCLUSIVE` already fail in the engine on a read-only handle, and only a deferred `BEGIN` would succeed, verified 2026-12-03; spec D-5 item 4).
  - Positive controls, so the authorizer is not simply denying everything: on all three handle kinds, every statement in `tests/fixtures/core-sql.json` that is legal for that kind runs, the FTS5 `MATCH` query runs, and every `ALLOWED_PRAGMAS` read succeeds; every query in `tests/fixtures/query-blocks.json` runs on the read-only handle and on the in-memory handle (so the function allowlist cannot reject legitimate user-written SQL); a read-write handle can `INSERT`, `CREATE TABLE`, `BEGIN`, `COMMIT` and `ROLLBACK`; a statement that uses a function on `DENIED_FUNCTIONS` is denied (`load_extension` and `fts3_tokenizer` are the controls that the list is not "everything"). `every_builtin_function_is_decided` (above) is in this file.
- [ ] **Step 3: Run** `cargo test -p index-db --test authorizer` — Expected: FAIL.
- [ ] **Step 4: Implement** `authorizer.rs` and install it in `open.rs` before the handle is stored (so no handle ever exists without it; add a test `no_handle_is_created_without_an_authorizer` that fails the open if installing fails). *Amended (core-port plan, 2026-12-13): this test covers memory handles as well as file handles, since Task 3a opens memory handles in `open_memory_handle` before this task merges.*
- [ ] **Step 5: Run** the matrix — Expected: PASS for every row on every kind. Run `cargo test -p index-db` — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): SQL authorizer with denial matrix on every handle kind"`

---

### Task 3: Query limits, integer policy, atomic `run_many`, interrupt and close

*Amended (core-port plan, 2026-12-13): Task 3 is split in two so the core's index work does not wait for Tasks 1 and 2 on the critical path (core-port plan, Decisions point 1). Everything below keeps its signature and test name; the additions in Task 3a (`IndexDb::interrupt_handle`, `IndexInterrupt`, `IndexDb::all_rows`, `RowSet`, and the tests `interrupt_handle_stops_a_running_query` and `all_rows_keeps_column_order_and_duplicates`) are new, and nothing existing changes.*

- **Task 3a (first; needs only Part A of plan 1 at the root).** `IndexDb::new(None)`, `open_memory`, `close` and `close_all`, plus the whole query surface of this task (`exec`, `begin`, `commit`, `rollback`, `run`, `run_many`, `all` with `timeout_ms`, `max_rows` and `max_bytes`, the value mapping and integer policy, interrupt and close), on memory handles only. Tests: every Task 3 test that needs no file, namely `run_many_is_atomic`, `run_many_sums_changes`, `rollback_discards`, `commit_keeps`, `run_many_inside_a_transaction_nests`, `timeout_interrupts_runaway_query`, `max_rows_caps_results`, `max_bytes_caps_results`, `none_means_no_cap`, `timeout_does_not_start_while_waiting_for_the_lock`, `close_immediately_after_query_start_never_hangs`, `value_mapping_round_trips`, `handles_are_unique_and_unknown_handle_errors`, `close_during_query_returns_promptly`, `close_all_closes_every_handle`, `calls_after_close_are_unknown_handle`, the MUST 13 integer and parameter tests, and `calls_on_one_handle_are_serialised`. Memory handles are opened only in `open.rs`'s `open_memory_handle`, which is already in the allow-location table (from plan 1 Part A), so no new allow is needed. The handle table (`Arc<Handle>`, `InterruptHandle`, `closing` flag) is created here.
  - *Amended (core-port plan, 2026-12-13): Task 3a Files and Produces. Files: create `crates/index-db/src/{error.rs,open.rs,query.rs}` and modify `lib.rs` (it exists from Part A); `crates/index-db/Cargo.toml` (adds `rusqlite` 0.43.0 with `features = ["bundled", "hooks", "limits"]` and `serde_json`; the version and features are the ones Task 1 and the Architecture line name). Produces: `error.rs` with the full `DbError` enum and `code()` exactly as in Task 1's Interfaces (all variants, since `query.rs` and later tasks use them); `open.rs` with only `open_memory_handle`; `IndexDb::new(root: Option<PathBuf>)` (memory handles work with `None`), `Mode` and `HandleId` (`u32`) as in Task 1. `open.rs` puts Task 1's per-connection setup that does not depend on a file (`SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_DBCONFIG_DEFENSIVE` on, `PRAGMA trusted_schema = OFF` through `SQLITE_DBCONFIG_TRUSTED_SCHEMA`) in its own helper `fn apply_setup(conn: &Connection) -> Result<(), DbError>`, which opens nothing and so needs no allow; `open_memory_handle` opens with `SQLITE_OPEN_NO_MUTEX` and calls it, and Task 1's file-handle open calls `apply_setup` too. 3a also runs Task 1 Step 1's `sqlite_version()` pin check (`3.54.1`) and `cargo deny check`, and takes Task 1 Step 3b (the `disallowed-methods` canary), since it first brings `rusqlite` in.*
  - *Amended (core-port plan, 2026-12-13): Task 3a also produces `IndexDb::interrupt_handle(&self, h: HandleId) -> Result<IndexInterrupt, DbError>`, where `IndexInterrupt` is `Send + Sync` and has `fn interrupt(&self)`, wrapping `rusqlite::InterruptHandle` (core-port task A2 wraps it as spec D-16's `interrupt_handle`). Test: `interrupt_handle_stops_a_running_query` (a runaway recursive CTE on a thread; `interrupt()` from another thread makes it return `db.sql` (SQLite's interrupted error; `db.query_timeout` is only for a query whose own `timeout_ms` fired), and the handle stays usable). It also produces `IndexDb::all_rows(&self, h, sql, params, timeout_ms, max_rows, max_bytes) -> Result<RowSet, DbError>` with `pub struct RowSet { pub columns: Vec<String>, pub rows: Vec<Vec<serde_json::Value>> }`, same limits, value mapping and integer policy as `all`, because `core_ports::Rows` needs column order and duplicate column names, which `Vec<serde_json::Map>` loses. `all` stays for the Tauri command. Test: `all_rows_keeps_column_order_and_duplicates` (`SELECT 2 AS b, 1 AS a, 3 AS a` gives columns `["b", "a", "a"]` and one row `[2, 1, 3]`).*
  - *Amended (core-port plan, 2026-12-13): the six MUST 13 tests are in 3a by these names: `integer_above_2_pow_53_is_an_error`, `integer_at_the_limit_is_returned`, `negative_limit_is_an_error`, `parameter_u64_above_i64_max_is_an_error`, `parameter_i64_max_binds_exactly`, `parameter_bool_binds_as_integer`. 3a's tests live in `query.rs` and `open.rs`; the per-task test runs are `cargo test -p index-db`.*
  - *Amended (core-port plan, 2026-12-13): commit messages. Task 3a: `git commit -s -m "feat(index-db): memory handles, limits, integer policy, atomic run_many, interrupt and close"`. Task 3b: `git commit -s -m "feat(index-db): query surface on file handles under the authorizer"`. They replace the single message in Step 6 below.*
- **Task 3b (after Task 2).** The same surface on file handles (`open_index`, read-write and read-only), and the remaining Task 3 tests: `readonly_rejects_writes` and `readonly_handle_still_runs_all_with_limits`. Every statement runs under the Task 2 authorizer.
- **Task 1** then consumes Task 3a's handle table instead of creating it: it adds the file-handle open path (`open_index`, `reset_index`, the index file check and the re-check) on top of it. Its dependency on plan 1 Tasks 6 and 8 Step 1 stays, and so does the plan's dependency line.
- **Task 2** installs the authorizer on every handle kind. Its `no_handle_is_created_without_an_authorizer` covers memory handles too. Memory handles opened by Task 3a before Task 2 merges have no authorizer; that is a temporary, test-only state that ends when Task 2 merges.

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
  - Parameter policy: a JSON number that is an `i64` binds as an integer; one that is a `u64` above `i64::MAX` returns `db.integer_out_of_range`; a float binds as real; a string binds as text; a bool binds as an integer (0 or 1), as in the spike.
  - `close(h)` interrupts a running query and waits for it; `close_all` does this for every handle.
- Consumes: Task 1 handles and Task 2 authorizer (every statement runs under it).
  - *Amended (core-port plan, 2026-12-13): Task 3a consumes neither; it opens memory handles itself. Task 3b consumes Task 1's file handles and Task 2's authorizer.*
- Contract for Plan 3: these method names and signatures are what `shell-api` wraps for the `db_*` commands. They match the spike's `db_*` commands so `adapter-host` changes stay small.

- [ ] **Step 1: Write failing tests** (ported from the spike, plus new):
  - `run_many_is_atomic` (UNIQUE violation on row 2: error, count 0), `run_many_sums_changes` (1000 rows), `rollback_discards`, `commit_keeps`, `run_many_inside_a_transaction_nests`.
  - `timeout_interrupts_runaway_query` (recursive CTE, `timeout_ms` 500 → `db.query_timeout` within 1.5 s; then `SELECT 1` works), `max_rows_caps_results` (5000-row CTE, cap 1000 → 1000), `max_bytes_caps_results`, `none_means_no_cap` (the same CTE with all caps `None` returns all 5000 rows).
  - The five spike tests that ADR 0003's checks table relies on: `timeout_does_not_start_while_waiting_for_the_lock` (a second caller waiting for the handle lock does not burn its timeout), `close_immediately_after_query_start_never_hangs`, `value_mapping_round_trips` (null, integer, real, text, and the blob error), `readonly_rejects_writes`, `handles_are_unique_and_unknown_handle_errors`.
  - `close_during_query_returns_promptly` (a runaway query on a thread; `close` interrupts it; both return within 2 s), `close_all_closes_every_handle`, `calls_after_close_are_unknown_handle`.
  - **MUST 13:** `integer_above_2_pow_53_is_an_error` (`SELECT 9007199254740993` → `db.integer_out_of_range`), `integer_at_the_limit_is_returned` (`9007199254740991` → exact), `negative_limit_is_an_error` (`-9007199254740993`), `parameter_u64_above_i64_max_is_an_error` (a JSON `u64` such as `18446744073709551615` → `db.integer_out_of_range`), `parameter_i64_max_binds_exactly`, `parameter_bool_binds_as_integer`.
  - `calls_on_one_handle_are_serialised` (two threads; no interleaving of a `begin … commit` pair).
  - `readonly_handle_still_runs_all_with_limits` (the limits apply to read-only handles too).
- [ ] **Step 2: Run** `cargo test -p index-db query::` — Expected: FAIL. **Step 3: Implement** (port the spike's value mapping, `run_many` savepoint, interrupt loop). **Step 4: Run** `cargo test -p index-db` — Expected: PASS; fmt, clippy, `cargo deny check` exit 0.
- [ ] **Step 5: Run the whole set** from the repo root: `pnpm desktop:check` — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): limits, integer policy, atomic run_many, interrupt and close"`

---

## Spec decision and MUST coverage

| Spec item | Where in this plan |
|---|---|
| D-4 (rusqlite bundled; ADR 0003 records it; engine pin verified) | Task 1 *Amended (core-port plan, 2026-12-13): the pin check and `cargo deny check` run in Task 3a, the open-race notes in Task 1.* |
| D-5 item 1 (fixed open targets) | Task 1 (plus the link and reparse-point checks and the post-open re-check, spec D-5 item 1 as amended) |
| D-5 item 2 (one writer, read-only flags) | Task 1 |
| D-5 item 3 (authorizer, limits, defensive, `VACUUM INTO`) | Tasks 1, 2 (the function allowlist rule is in spec D-5 item 3) |
| D-5 item 4 (read-only write denial) | Task 2 |
| D-5 item 5 (limits) | Task 3 |
| D-5 item 6 (integers above 2^53) | Task 3 |
| D-5 item 7 (`db_reset_index`) | Task 1 (`reset_index`, unlinking non-directory entries through a folder handle, so it can recover from a hard-linked file; the command is Plan 3) |
| D-11 (`db.*` and `world.none_open` codes) | Tasks 1, 3 (enums and codes, plus `db.sql`; generation in Plan 3) *Amended (core-port plan, 2026-12-13): Task 3a creates `error.rs` with the enum and codes.* |
| Spec section 4 (`:memory:` works with no world) | Task 1 (`IndexDb::new(None)`) *Amended (core-port plan, 2026-12-13): Task 3a (`IndexDb::new(None)`), not Task 1.* |
| G-4 (SQL cannot reach another file) | Tasks 1, 2 (the open-time checks and the post-open re-check cover the index, `-wal`, `-shm` and `-journal` on Unix and Windows; the authorizer covers SQL) |
| G-1 (SQL contract) | Task 3 (ported tests; contract run in Plan 3) |

| MUST | Status after this plan |
|---|---|
| 8 SQL authorizer, `LIMIT_ATTACHED = 0`, open limited to the index | Tasks 1, 2 (ADR 0003 check 13 is added by these tests) |
| 13 Integers above 2^53 | Task 3 |

The other MUSTs are covered by plan 1 or by Plan 3.

## Next plans

**Plan 3: the shell** (not written yet; it is written after plans 1 and 2 land, against the real crates). Outline:

- **Watcher (D-7).** Port the spike's `watch.rs` into the `watch` crate with three changes: `rescan` events on any directory create, remove or rename, an existence and regular-file check before `add` and `change`, and `{ type: "rescan", path: "" }` on overflow or error. Add the 200-file burst test and a folder move-in and move-out test, and the `FsEvent` `rescan` interface change in `packages/core` with its contract test.
- **`shell-api` and the Tauri commands (D-2, D-5, D-6, D-8, D-15).** Session state (the lifecycle diagram in spec section 4), `world_pick` and `world_reopen` with native dialogs, export grant persistence (whenever a stored grant is loaded, it re-runs `check_export_target`, so a folder that has since become a link or moved into the world is refused), `open_external` with confirmation, `db_reset_index`, payload caps (MUST 9), the `contract-run` Cargo feature and the release-build ACL check (MUST 7). Every command is added through the plan 1 Task 4 contract.
- **Asset scheme and navigation lock (MUST 6, MUST 12).** The `purana-asset://` scheme on `WorldScope`, and the Rust-built window with the navigation lock.
- **Drag and drop (D-2 item 8).** The Rust drop handler and its staging folder. Depends on the check in plan 1, Decisions point 4 (`dragDropEnabled`).
- **Bindings and `adapter-host` (D-8, D-11).** `ts-rs` generation into `packages/adapter-host/src/generated/shell.ts`, the regenerate-and-diff check, the command table, `build.rs` and capability parity test, `packages/adapter-host` (transport, `FileStore`, `Watcher`, `Database`, chunked `runMany`, buffered `entries`, chunked `randomBytes` for MUST 10), error mapping by code. Generated-bindings parity (the G-7 half that plan 1 cannot check) belongs here.
- **The in-app contract run on all three OSes.** Includes the non-BMP list-order contract test (D-8 item 5) and the Windows race case from plan 1, Decisions point 6.
  - **Windows finding to resolve first.** In the `spike-shell` run 47051115942 (2026-12-03), the in-app contract suite registered **0 tests on Windows**, while macOS and Linux ran 14 of 14. The three-OS run must find out why, and must fail when the test count is zero or below the expected count on any OS. Q-4's Windows condition (the contract suite passing on Windows, spec D-3) is first checked by the cap-std probe in plan 1 Task 6, and this run covers the full suite.
  - **Runner speed.** GitHub's runners are about 6 times slower than a developer Mac for rebuild and edit timings. Any speed gate (for example the spec's rebuild and edit targets) needs a baseline measured on the same runner, or real hardware, and not the Mac numbers.
  - **Also in Plan 3.** Add the `./apps/*` filter to `scripts/check-licenses.mjs` when the web package arrives, install `tauri-cli` in CI (plan 1, Decisions point 2), and add the generated-ACL check for the release build (plan 1 Task 4's `release_config_enables_no_test_capability` covers only the config).

## Decisions (Jethro, 2026-12-09)

1. **Plan split.** Keep the three-plan split.
2. **`db.sql` code.** Added to spec D-11's error list.
3. **Link and reparse-point checks on the index.** Approved. Spec D-5 item 1: before every open and again right after setup, refuse a symlink, a reparse point or a link count above 1 on `.purana`, `index.sqlite`, `-wal`, `-shm` and `-journal`. The residual check-then-open window is recorded in ADR 0003 when Task 1 is done.
4. **Function allowlist and read-only transactions.** Approved. The allowlist is SQLite's built-in functions minus code-loading and file-touching ones, plus a test that forces a decision on new functions. Read-only handles deny every transaction operation unless Task 2 shows core needs a deferred `BEGIN` (spec D-5 items 3 and 4).
5. **`db_reset_index`.** Approved. `reset_index` lives in `index-db` and deletes through a no-follow folder handle. It removes any non-directory entry (hard links and symlinks too, never their targets) and refuses a directory entry or a link at `.purana` (spec D-5 item 7).
6. **OneDrive.** If the Windows check refuses OneDrive worlds, allow only OneDrive's cloud-file reparse tags; still refuse junctions and symlinks.
