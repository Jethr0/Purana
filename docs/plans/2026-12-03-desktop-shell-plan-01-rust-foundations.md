# Desktop Shell Plan 1: Rust Foundations (workspace, checks, confined file layer)

> Steps use checkbox (`- [ ]`) syntax for tracking.

- **Status:** Approved by Jethro (PR #9 merged 2026-12-09); open points answered 2026-12-09 (see "Decisions" at the end).

- **Location:** *Amended (core-port plan, 2026-12-13): the Cargo workspace is at the repo root since core-port task T0. Wherever this plan says `apps/desktop/crates/X`, read `crates/X`; `apps/desktop/{Cargo.toml,Cargo.lock,clippy.toml,deny.toml,rust-toolchain.toml}` are at the repo root; the `shell-api` crate is `core-api` (`crates/core-api`); cargo runs from the repo root. `apps/desktop/src-tauri` stays where it is. The original text below is kept as approved.*

**Goal:** A Cargo workspace under `apps/desktop` with the deterministic Rust checks switched on, and a confined, atomic file layer (`world-fs`) proven by tests. Neither needs a running Tauri app. The TypeScript workspace keeps installing and testing without a Rust toolchain.

**Architecture:** `apps/desktop` holds a Cargo workspace of four library crates (`world-fs`, `index-db`, `watch`, `shell-api`) and the Tauri crate `purana-desktop`. This plan builds the workspace, the checks, a minimal `purana-desktop` that exists to be checked (no commands yet), and `world-fs`. `index-db` is created here as an empty crate and filled by Plan 2. `watch` and `shell-api` stay empty until Plan 3. Each library crate returns its own typed error with a stable dotted code, so `shell-api` can map codes later without the lower crates depending on it.

**Tech Stack:** Rust stable (edition 2024, as in the spike), `cap-std` and `cap-fs-ext` (plus `winapi-util` on Windows if Task 9 needs it), `proptest`, `tempfile`, `getrandom`, `thiserror`, `serde` and `serde_json`, `tauri` 2 (skeleton only), `cargo-deny`, GitHub Actions on macOS, Windows and Linux. TypeScript tooling is unchanged.

**Spec:** `docs/specs/2026-12-03-tauri-desktop-shell-design.md` (decisions as D-n, goals as G-n, open questions as Q-n, ADR 0002 MUSTs as "MUST n" from its section 6.3). Background: `docs/decisions/0002-desktop-shell.md` ("Other findings" and the MUSTs list), `docs/plans/2026-11-20-tauri-shell-spike.md`.

## Scope and plan series

The spec's work is split into three plans. Each ends in working, tested software.

| # | Plan | Delivers | Needs |
|---|---|---|---|
| **1** | **Rust foundations (this plan)** | workspace and Rust checks (D-10, D-12, D-15 groundwork), confinement and change primitives (D-3, D-6) | spec approved |
| 2 | `index-db` ([plan 2](2026-12-03-desktop-shell-plan-02-index-db.md)) | hardened SQLite layer with the authorizer (D-4, D-5) | Part A of this plan (Tasks 1 to 5), the Windows probe in Task 6 and the licence check in Task 8 Step 1 |
| 3 | Shell (outline in plan 2, "Next plans") | watcher, `shell-api`, commands, asset scheme, navigation lock, drag and drop, bindings, `adapter-host`, three-OS contract run | 1 and 2 |

Plan 2 does not depend on the rest of Part B.

Later plans (not in this series yet): the memory work (D-13), end-to-end tests (D-14) and the follow-up edits to other documents (spec section 6.2).

**Dependencies on work outside this plan.** [ADR 0003](../decisions/0003-desktop-sqlite-engine.md) (the SQLite engine) is merged, and the D-9 change to `adapter-node` is done. Part A and Part B do not need either. Plan 2 and Plan 3 cite ADR 0003 and compare behaviour with `adapter-node`.

## Global Constraints

- Every new `.rs`, `.mjs`, `.toml` and `.yml` file starts with an SPDX line (`// SPDX-License-Identifier: AGPL-3.0-or-later`, or `#` in TOML and YAML). Every commit uses `git commit -s`. Synthetic content only; the sample world is *The Shattered Coast*.
- Dependency rules (D-10): `world-fs`, `index-db` and `watch` do not depend on `tauri` or on `shell-api`. `shell-api` does not depend on `tauri`. Only `purana-desktop` does.
- No logic in `purana-desktop` command wrappers (none exist in this plan).
- World writes happen only in `world-fs/src/change.rs`. Reads of the world happen only in `world-fs/src/read.rs`. Ambient directory opens (`cap_std::ambient_authority` and the `*_ambient*` functions) happen only in `world-fs/src/scope.rs` and, for the index folder, `index-db/src/open.rs`, and only in named functions that carry an item-level allow (spec D-12 item 2).
- All paths that cross a crate API are world-relative POSIX strings (`People/Maren Vos.md`). Error values and messages never hold an absolute path outside the world (D-11).
- `fs.not_found` is the only error that means "missing". Any other failure on the way to a path fails closed (D-3, MUST 1).
- New dependencies must pass `cargo deny check` on the AGPL-3.0-or-later allowlist (D-12 item 3). A dependency whose licence is not on the list is not added; the task stops and the maintainer decides.
- The TypeScript workspace must install, lint, typecheck and test with no Rust toolchain (G-10). The root `pnpm` scripts never call `cargo`.
- "To verify" items in the spec, and any "check" or "may" in this plan, are verification steps marked **Verify**. If a verification contradicts a spec decision, work stops and the finding goes back as a spec change.
- Cargo commands run from `apps/desktop` unless a step says otherwise. Shell commands that need Rust run with `export PATH="$HOME/.cargo/bin:$PATH";`.
  - *Amended (core-port plan, 2026-12-13): since T0 cargo commands run from the repo root, not `apps/desktop`; the rest of this constraint is unchanged.*

## Review Focus

1. **A directory swapped for a symlink between check and use.** Must not redirect a read or write outside the world. Test in Task 12.
2. **A pre-existing entry that has the temp file's name.** A failed write must not delete it. Test in Task 11.
3. **An unreadable or non-directory ancestor.** Must give `fs.outside_world`, not a walk up to a readable parent. Test in Task 9.
4. **Aliases of the reserved index files:** case variants, Windows stream and short-name forms, symlink and hard-link aliases, and an index file that is created or replaced after the world opens. Test in Tasks 7 and 9.
5. **Names with characters outside the Basic Multilingual Plane** in `list` order. Test in Task 10.
6. **Lint rules that the plan's own tests would trip, and lint rules that can be bypassed.** The allow-location rule must permit test fixtures and nothing else. Test in Task 2.
7. **Windows directory symlinks and junctions** leaving the world (no admin rights needed for a junction). Test in Tasks 9, 10, 11 and 12.
8. **Export targets and old outputs.** A grant must never let an export replace a folder that is not a Purana export (the home folder, the config folder, an unrelated folder). Test in Task 14.

---

## File Structure

```
.github/workflows/desktop-rust.yml          Rust jobs on macOS, Windows, Linux (Task 5)
package.json                                + "desktop:check" script (Task 5)
eslint.config.js                            ignores apps/desktop/target and src-tauri/gen (Task 5)
scripts/check-allow-locations.mjs           fails if lint rules are weakened or bypassed (Task 2)
scripts/check-allow-locations.node-test.mjs test for the script, run by node --test (Task 2)
scripts/desktop-check.mjs                   runs the Rust checks in order (Task 5)
apps/desktop/
  rust-toolchain.toml                       pins the stable channel and components
  Cargo.toml                                workspace members, [workspace.package], [workspace.lints], shared versions
  Cargo.lock                                committed
  clippy.toml                               disallowed-methods with reasons, allow-*-in-tests
  deny.toml                                 licences, bans, advisories (with ignores), sources
  src-tauri/                                crate purana-desktop (skeleton)
    Cargo.toml, build.rs, tauri.conf.json, capabilities/main.json, icons/, frontend-placeholder/
    src/main.rs, src/lib.rs
    tests/config.rs                         capability and CSP config test (Task 4)
    gen/                                    generated ACL files, ignored by git (Task 4)
  crates/
    world-fs/
      Cargo.toml
      src/lib.rs, error.rs, name.rs, scope.rs, read.rs, change.rs, export.rs
      tests/confinement_prop.rs, tests/adversarial.rs
    index-db/                               empty crate, filled by Plan 2
    watch/                                  empty crate, filled by Plan 3
    shell-api/                              empty crate, filled by Plan 3
```

The spec's `web/` folder and `packages/adapter-host/` are not created in this plan.

## Ported from the spike, and what is rewritten

The spike is `spikes/tauri-shell/src-tauri/src/`. It stays untouched and is deleted by a later change, not here.

| Spike file | What happens | Why |
|---|---|---|
| `world.rs` (`confine`) | **Rewritten.** The lexical checks are copied; resolution moves to `cap-std`. | The spike walks up on any metadata error and races between check and open (MUST 1, 5). |
| `fs_cmds.rs` (`write_atomic`, `list`, `stat`) | **Rewritten** into `read.rs` and `change.rs`. The case-exact `stat`, the world-relative POSIX output, `mtime_ms` as `f64` and the directory fsync rule are kept as behaviour. The `mtime_ms` formula changes to Node's (Task 9). *Amended (core-port plan, 2026-12-13): `mtime_ms` is now `i64`, truncated integer milliseconds, not `f64` (Q-21; Task 9). The "`mtime_ms` as `f64`" and "Node's formula" wording above is superseded.* | Temp clean-up on any failure (MUST 2), no hard-link handling, no Windows hardening, byte-order list (MUST 14). |
| `db.rs` | Not touched here. Ported in Plan 2. | |
| `watch.rs`, `asset.rs` | Not touched here. Ported in Plan 3. | |
| `spike.rs` | **Dropped.** Never carried over (D-15, MUST 7). | |
| `deny.toml` | **Ported** into `apps/desktop/deny.toml`, including `[licenses.private] ignore = true`. | |
| Spike tests | Their cases become the starting regression tests. | |

---

## Part A: Workspace and Rust checks (D-10, D-12, D-15 groundwork)

### Task 1: Cargo workspace, shared lints, formatting

Spec: D-10, D-12 items 1 and 6. G-7, G-10.

**Files:**
- Create: `apps/desktop/{rust-toolchain.toml,Cargo.toml,clippy.toml,.gitignore}`, `apps/desktop/crates/{world-fs,index-db,watch,shell-api}/{Cargo.toml,src/lib.rs}`
- Modify: `.gitignore` (add `apps/desktop/target/` and `apps/desktop/src-tauri/gen/`)

**Interfaces:**
- Produces: a workspace with members `crates/*` (and `src-tauri` from Task 4). `[workspace.package]` holds `edition = "2024"`, `license = "AGPL-3.0-or-later"` and `publish = false`; crates inherit them. `[workspace.lints]` as in spec D-12 item 1, inherited by every crate through `[lints] workspace = true`. Shared version pins for `serde`, `thiserror`, `tempfile`, `proptest` in `[workspace.dependencies]`. Crate names: `world-fs`, `index-db`, `watch`, `shell-api`.
- Consumes: nothing.
- Unsafe code rule (spec D-12 item 1): the workspace table sets `unsafe_code = "forbid"`, and each library crate's `lib.rs` also has `#![forbid(unsafe_code)]`. `purana-desktop` inherits `forbid`. The `deny` fallback for `purana-desktop` alone is used only if its build fails under `forbid` (Task 4 Step 5). Reading tauri-codegen and tauri-macros 2.7.6 shows `unsafe` only in `mobile.rs`, which desktop builds do not compile (verified 2026-12-03), so no fallback is expected.

- [ ] **Step 1: Create the workspace.** `rust-toolchain.toml` pins `channel = "stable"` with components `rustfmt` and `clippy`. `Cargo.toml`: `resolver = "3"`, then `[workspace.package]` as above. Copy the `[workspace.lints.rust]` and `[workspace.lints.clippy]` tables from spec D-12 item 1 (`unsafe_code = "forbid"`). Each library crate has a one-line `lib.rs` with the SPDX header and `#![forbid(unsafe_code)]`. `clippy.toml` sets `allow-unwrap-in-tests = true`, `allow-expect-in-tests = true`, `allow-panic-in-tests = true`.
- [ ] **Step 1b: Verify the test allowances.** **Verify** (D-12 item 1): whether clippy's `allow-unwrap-in-tests`, `allow-expect-in-tests` and `allow-panic-in-tests` cover helper functions (not marked `#[test]`) in `tests/*.rs` integration test files. Add a helper with `.unwrap()` to a scratch `tests/x.rs` and run clippy. If it fails, add a file-level `#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]` to each integration test file. The Task 2 script allows that exact form under `tests/` only.
- [ ] **Step 2: Write a failing lint canary.** Add a temporary function in `world-fs/src/lib.rs` (outside any test code) that calls `.unwrap()`. Run `cargo clippy --workspace --all-targets --all-features -- -D warnings`. Expected: FAIL (`clippy::unwrap_used`). Remove the canary.
- [ ] **Step 3: Run** `cargo fmt --check` — Expected: exit 0. Run `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: exit 0. Run `cargo test --workspace` — Expected: exit 0 (no tests yet).
- [ ] **Step 4: Verify G-10.** From the repo root: `pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm test` — Expected: all exit 0, and no `cargo` process starts (the workspace has no `package.json` yet, so pnpm sees nothing new).
- [ ] **Step 5: Commit** `git commit -s -m "chore(desktop): Cargo workspace with shared lints"`

---

### Task 2: `disallowed-methods` and the allow-location script

Spec: D-12 item 2. MUST 5 groundwork (writes confined to one module).

**Files:**
- Modify: `apps/desktop/clippy.toml`
- Create: `scripts/check-allow-locations.mjs`, `scripts/check-allow-locations.node-test.mjs`
- Create (for the proof only): placeholder files `crates/world-fs/src/{change.rs,read.rs}`, each with the module-level allow and a one-line comment, and `crates/world-fs/src/scope.rs` with an item-level allow on a placeholder `fn open_ambient_dir`

**Interfaces:**
- Produces:
  - `disallowed-methods` entries, each with a `reason`, for these groups:
    - std writes (the spec D-12 item 2 list, plus `std::fs::create_dir`, `std::fs::DirBuilder::create`, `std::fs::set_permissions`, `std::fs::soft_link`, `std::os::unix::fs::symlink`, `std::os::windows::fs::symlink_file` and `symlink_dir`);
    - std reads: `std::fs::read`, `read_to_string`, `read_dir`, `read_link`, `canonicalize`, `metadata`, `symlink_metadata`, `std::fs::File::open`, `std::fs::OpenOptions::open`, and the `std::path::Path` methods `exists`, `try_exists`, `metadata`, `symlink_metadata`, `canonicalize`, `read_dir`, `read_link`, `is_dir`, `is_file`, `is_symlink`;
    - `cap_std::fs::Dir` write methods: `write`, `open_with`, `create`, `set_permissions`, `rename`, `remove_file`, `remove_dir`, `remove_dir_all`, `remove_open_dir`, `remove_open_dir_all`, `create_dir`, `create_dir_all`, `hard_link`, `symlink`, `symlink_file` and `symlink_dir` (Windows), `copy`, and the `cap_fs_ext` symlink helpers. Allowed in `change.rs` only;
    - `cap_std::ambient_authority` and every function that takes it (`Dir::open_ambient_dir`, `Dir::create_ambient_dir_all`, `File::open_ambient`, `File::create_ambient`): allowed in `scope.rs` (and `index-db/src/open.rs`) only;
    - `rusqlite::Connection` opens, `std::process::Command::new`, `std::env::var` and `var_os`.
  - `scripts/check-allow-locations.mjs <repo root>`: prints each place that weakens the lint rules, and exits 1 for any that is not permitted. It scans `apps/desktop`, `.cargo` folders and `.github/workflows`. What counts as weakening:
    - `#[allow]`, `#![allow]`, `#[expect]` or `#![expect]` naming `clippy::disallowed_methods`, `clippy::style`, `clippy::all` or `unsafe_code`, and the same inside `#[cfg_attr(...)]`;
    - a `[lints.clippy]`, `[lints.rust]` or workspace equivalent entry in any `Cargo.toml` that sets `disallowed_methods`, `style`, `all` or `unsafe_code` below `deny` (below `forbid` for `unsafe_code`), or a crate `Cargo.toml` with its own `[lints]` table instead of `workspace = true`;
    - any `clippy.toml` or `.clippy.toml` other than `apps/desktop/clippy.toml`;
    - lint flags (`-A`, `--allow`, `rustflags` naming `clippy` or `unsafe_code`) in any `.cargo/config` or `.cargo/config.toml`;
    - `CLIPPY_CONF_DIR` or `CLIPPY_ARGS` in a workflow file or in the Rust check scripts.
  - Permitted places for a `disallowed_methods` allow:
    - a module-level allow in `world-fs/src/change.rs` and `world-fs/src/read.rs` only (the two modules that own all world writes and reads);
    - an **item-level** allow, on a named function, in `world-fs/src/scope.rs` and `index-db/src/open.rs` (Plan 2). A module-level allow in these two files exits 1, because it would let any function in them call any disallowed method. The script holds a table of file to permitted function names and, for each file, the enumerated set of calls those functions may make. For `scope.rs`: `Dir::open_ambient_dir`, `std::fs::canonicalize` and `cap_std::ambient_authority`. For `open.rs`: `Connection::open_with_flags`, `Connection::open_in_memory_with_flags`, `Dir::open_ambient_dir`, `Dir::remove_file`, `std::fs::symlink_metadata`, and on Windows `std::fs::OpenOptions::open` with `custom_flags`. The script scans the body of each permitted function and exits 1 if it names any other disallowed method (a text match on the paths in `clippy.toml`). It also exits 1 for an item-level allow on a function that is not in the table, or one without a `reason`;
    - the config-store module (path added by Plan 3; a module-level allow, as in spec D-12 item 2);
    - code under a `tests/` folder, and code inside a brace-matched `#[cfg(test)]` item (a test module or function). An allow that merely appears after a `#[cfg(test)]` line, outside that item's braces, is not permitted. The test-code rule is what lets fixtures call `std::fs::write`, `create_dir_all`, `hard_link` and `symlink`. Clippy has no "allow in tests" option for this lint, so the script carries it. `allow(unsafe_code)` has no permitted place.
- Consumes: workspace from Task 1.

- [ ] **Step 1: Write the failing test** `check-allow-locations.node-test.mjs` (Node test runner, run with `node --test scripts/check-allow-locations.node-test.mjs`; the name does not match the pattern vitest collects, so `pnpm test` is unaffected): a temp tree where `crates/world-fs/src/change.rs` has the allow exits 0; the same attribute in `crates/world-fs/src/other.rs` exits 1 and names that file; `#[expect(clippy::disallowed_methods, reason = "...")]` anywhere else exits 1; so do `#[allow(clippy::style)]`, `#![allow(clippy::all)]`, `#[allow(unsafe_code)]` anywhere, `#[cfg_attr(test, allow(clippy::disallowed_methods))]` outside test code, a crate `Cargo.toml` that overrides `[lints.clippy]`, a second `clippy.toml` (also `.clippy.toml`), a `.cargo/config.toml` with a lint flag, and a workflow that sets `CLIPPY_CONF_DIR`. A module-level allow in `scope.rs` exits 1; an item-level allow with a `reason` on `open_ambient_dir` in `scope.rs` exits 0; the same allow on another function in `scope.rs` exits 1; and a call to `std::fs::write` inside the body of `open_ambient_dir` exits 1 and names the call. An allow inside a `#[cfg(test)] mod tests { ... }` in `other.rs`, and one in `crates/world-fs/tests/x.rs`, exit 0. The same allow placed in `other.rs` after the closing brace of the test module (still after a `#[cfg(test)]` line) exits 1. Run the command — Expected: FAIL (script missing).
- [ ] **Step 2: Implement** the script, then rerun — Expected: PASS.
- [ ] **Step 3: Write the failing lint proofs.** Add `crates/world-fs/src/other.rs` (declared from `lib.rs`) that calls `std::fs::write`; run `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: FAIL (`clippy::disallowed_methods`, message quotes the reason). Add one canary per `clippy.toml` entry group the same way: a `std::fs` read, a `Path::exists`, a `std::fs::create_dir` and a `set_permissions`, a `cap_std::fs::Dir::write`, `Dir::create`, `cap_std::ambient_authority`, `Dir::open_ambient_dir`, `std::env::var`, `std::process::Command::new`. Add a canary in `scope.rs` that calls `std::fs::write` in a function outside the table: clippy fails, because the allow there is item-level. The `rusqlite::Connection::open*` canary is added in Plan 2 Task 1, where that path resolves. Each canary lives in the crate where its path resolves (see Step 5). Remove all canaries.
- [ ] **Step 4: Add the allows.** Put `#![allow(clippy::disallowed_methods)]` after the SPDX line of `change.rs` and `read.rs`, and `#[allow(clippy::disallowed_methods, reason = "...")]` on the placeholder `fn open_ambient_dir` in `scope.rs`. Then run the clippy command — Expected: exit 0. Run `node scripts/check-allow-locations.mjs .` — Expected: exit 0.
- [ ] **Step 5: Verify path resolution.** **Verify** (D-12 item 2): recent clippy only warns when a `disallowed-methods` path cannot be resolved in a crate (for example `rusqlite::...` in `world-fs`, or `cap_std::...` in `index-db`), and a warning under `-D warnings` fails the build. Run clippy and read the warnings. Where a path does not resolve in every crate, set `allow-invalid = true` on that entry. Every entry keeps its canary from Step 3, so an entry that silently matches nothing is caught. Record changes in the commit message.
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): clippy disallowed-methods with allow-location check"`

---

### Task 3: `cargo-deny`

Spec: D-12 item 3. G-7. Licence rule from `scripts/check-licenses.mjs`.

**Files:**
- Create: `apps/desktop/deny.toml`

**Interfaces:**
- Produces: `cargo deny check` (licences, bans, advisories, sources) passing for the workspace graph on `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`.
- Consumes: workspace from Task 1; the Tauri dependency tree arrives in Task 4, so the final proof is repeated there.

- [ ] **Step 1: Port** `spikes/tauri-shell/src-tauri/deny.toml`: the `[graph] targets`, the licence allowlist (mirrors `scripts/check-licenses.mjs`) with the documented additions `Unicode-3.0` and `Zlib`, the `target-lexicon` exception, and `[licenses.private] ignore = true` (our own `publish = false` crates carry no registry licence). Keep each addition's comment.
- [ ] **Step 2: Write the failing check.** Add a `[bans]` entry denying `tauri-plugin-fs`, `tauri-plugin-shell`, `tauri-plugin-sql`, `tauri-plugin-http` and `tauri-plugin-process`. Temporarily add `tauri-plugin-fs` as a dependency of `shell-api` and run `cargo deny check bans` — Expected: FAIL naming the crate. Remove the dependency.
- [ ] **Step 3: Restrict `tauri` to `purana-desktop`** with a `wrappers` rule. **Verify** (spec D-10): the exact `wrappers` syntax and that it denies a direct `tauri` dependency in `shell-api`. Add `tauri` to `shell-api` temporarily, run `cargo deny check bans` — Expected: FAIL. Remove it. Because `tauri` is not yet a dependency of anything, this check is repeated in Task 4 against the real graph.
- [ ] **Step 4: Set `[advisories]`** to fail on RustSec advisories and yanked crates (`yanked = "deny"`), with an `ignore` list in which every entry has a one-line reason, the dependency path that brings it in and a review date. `[sources]` allows crates.io only (`unknown-registry = "deny"`, `unknown-git = "deny"`). Known entry: RUSTSEC-2026-0594 (`cookie` 0.18.2, reached through Tauri) fails the advisories check on a copy of the spike (verified 2026-12-03), so it needs a reason, the dependency path and a review date (2027-03-09, three months out), or an upgrade. The policy for ignores is in spec D-12 item 3.
- [ ] **Step 5: Run** `cargo deny check` — Expected: exit 0, after Task 4 adds the Tauri tree (before that, run it and expect exit 0 on the library crates only). If the advisory database cannot be fetched in the environment, the run is reported as a gap, not a pass.
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): cargo-deny licences, bans, advisories, sources"`

---

### Task 4: `purana-desktop` skeleton and the capability and CSP config test

Spec: D-2 items 1 to 4 and 9, D-12 item 4, D-15 (release config enables no test capability). G-2, G-7. MUST 7 groundwork. Spec section 7 ("no native Node modules") is in force, so this task adds no npm package; the Tauri CLI is used as `cargo tauri` (Decisions, point 2).

**Files:**
- Create: `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json,capabilities/main.json,src/main.rs,src/lib.rs,tests/config.rs}`, `apps/desktop/src-tauri/icons/` (copied from `spikes/tauri-shell/src-tauri/icons/`; `generate_context!` needs them, and `tauri-build` on Windows needs `icons/icon.ico`), `apps/desktop/src-tauri/frontend-placeholder/index.html` (an empty page with the SPDX comment, used as `frontendDist` until Plan 3 adds the web app)
- Modify: `apps/desktop/Cargo.toml` (add `src-tauri` as a member)

**Interfaces:**
- Produces: crate `purana-desktop` that builds a Tauri app with **no commands** and one window labelled `main`. `capabilities/main.json` names window `main` and lists only `core:event:allow-listen` and `core:event:allow-unlisten`. `tauri.conf.json` has `build.frontendDist = "frontend-placeholder"`, `app.withGlobalTauri = false`, `app.security.capabilities = ["main"]`, `app.windows[0].dragDropEnabled = false`, and the D-2 item 3 CSP. `tests/config.rs` exposes `fn forbidden_prefixes() -> &'static [&'static str]` (`fs:`, `shell:`, `http:`, `sql:`, `dialog:`, `opener:`, `process:`, `updater:`, `clipboard-manager:`, `core:default`).
- No `.expect()` or `.unwrap()` in non-test code (`expect_used = "deny"`): `build.rs` has `fn main() -> Result<(), Box<dyn std::error::Error>>` and returns the result of `tauri_build::try_build(...)`; `run()` returns `tauri::Result<()>` (the result of `.run(tauri::generate_context!())`); `main` returns that result. The spike's `.expect(...)` calls in `build.rs` and `run()` are replaced this way.
- Consumes: Task 1 workspace, Task 3 `deny.toml`.
- Contract for Plan 3: later tasks add commands only by adding a name to `build.rs`, a permission `allow-<name>` to `capabilities/main.json`, and a wrapper. The command name maps to the permission by replacing `_` with `-` (`fs_list` becomes `allow-fs-list`). The config test accepts `allow-<name>` only when the matching `<name>` appears in the `build.rs` list (parsed by the test).
- Generated ACL files land in `src-tauri/gen/schemas/`; that folder is ignored by git (Task 1).

- [ ] **Step 1: Write the failing config test** `tests/config.rs` (parses the JSON with `serde_json`; reads `build.rs` as text for the command list). One `#[test]` per rule, each named after the rule:
  - `capability_permissions_are_own_commands_or_event_listen` (every entry is `allow-<command from build.rs>` with `_` mapped to `-`, `core:event:allow-listen` or `core:event:allow-unlisten`).
  - `no_forbidden_permission_prefix`.
  - `each_capability_names_exactly_one_window_and_no_remote` (the `windows` list has one literal label; a `"*"` or a glob entry fails; the file has no `webviews`, no `platforms` and no `remote` key).
  - `conf_enables_only_named_capabilities` (`app.security.capabilities` is a list of identifiers, not empty, and each has a file).
  - `with_global_tauri_is_false`, `drag_drop_is_disabled_on_the_window` (frozen here; see Decisions, point 4).
  - `csp_has_every_required_directive` (every directive of spec D-2 item 3), `csp_has_no_unsafe_eval_and_no_unsafe_inline_in_script_src`, `dangerous_disable_asset_csp_modification_absent`.
  - `release_config_enables_no_test_capability` (no identifier containing `test` in the release `app.security.capabilities` list, and none in the capability files that list names). It does not look at other files in `capabilities/`, because D-15 puts the test capability file there, enabled only by `tauri.test.conf.json` (Plan 3). The generated release ACL gets the same check in Plan 3.
  - `devtools_feature_is_off` (the `tauri` dependency in `src-tauri/Cargo.toml` does not list `devtools`).
  - A negative control: a helper that runs each rule on a deliberately bad JSON string (for example `"fs:default"` in permissions, a `"*"` window, a `webviews` key) and asserts the rule fails, so a rule that always passes is caught.
- [ ] **Step 2: Run** `cargo test -p purana-desktop --test config` — Expected: FAIL (crate and files missing).
- [ ] **Step 3: Implement** the skeleton: identifier `org.purana.app`, bundle targets `dmg`, `nsis`, `appimage` (as in the spike), window built from config for now (the Rust-built window with the navigation lock arrives in Plan 3), `build.rs` with an empty command list, `tauri` features empty (no `devtools`). There is no `package.json` in `apps/desktop`, so `pnpm-lock.yaml` does not change. Builds and bundles use `cargo tauri` (the `tauri-cli` Cargo tool; Plan 3 installs it in CI).
- [ ] **Step 4: Run** `cargo test -p purana-desktop --test config` — Expected: PASS.
- [ ] **Step 5: Verify Tauri behaviour that the spec marks "to verify".**
  - **Verify** (D-2 item 2): a capability file in `capabilities/` that is not named in `app.security.capabilities` is not applied. Add a temporary `capabilities/stray.json` granting an extra permission, build, and inspect the generated ACL in `src-tauri/gen/schemas/` and `target/**/acl-manifests.json`. Remove the file. Record the result in the commit message. The config test already checks the list, so the check holds either way.
  - **Verify** (D-2 item 3): the CSP is injected without `unsafe-inline` in `script-src` (Tauri appends nonces or hashes; confirm none weakens the policy). A `<style>` hash for the editor is decided in a later plan.
  - **Verify** (D-12 item 1): the crate compiles under the workspace lints, with `unsafe_code = "forbid"` and `generate_context!` expanding without tripping `expect_used` or `unwrap_used`. If the Tauri macros need `unsafe`, the spec's fallback applies (`deny` in `purana-desktop` only, by an exception the Task 2 script names); record the finding and tell the maintainer. Do not add a crate-level `allow` otherwise.
  - **Verify:** `cargo tauri --version` runs after `cargo install tauri-cli --locked`, and the tool's licence is AGPL-compatible (it is not in the crate graph, so `cargo deny` does not see it).
- [ ] **Step 6: Re-run the graph checks** from Task 3 against the real Tauri tree. Run `cargo deny check` — Expected: exit 0, with the advisory `ignore` entries from Task 3 Step 4 and, if needed, the `Unicode-3.0`, `Zlib` and `target-lexicon` entries from the spike. Add `tauri` to `shell-api` temporarily and run `cargo deny check bans` — Expected: FAIL; remove it.
- [ ] **Step 7: Run** `cargo fmt --check` and `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: exit 0 each.
- [ ] **Step 8: Commit** `git commit -s -m "feat(desktop): Tauri skeleton with capability and CSP config test"`

---

### Task 5: CI jobs, `pnpm desktop:check`, and the no-Rust guarantee

Spec: D-12 (CI on all three OSes), D-10 (last bullet), G-7, G-10.

**Files:**
- Create: `.github/workflows/desktop-rust.yml`, `scripts/desktop-check.mjs`
- Modify: `package.json` (add `desktop:check`), `eslint.config.js` (add `apps/desktop/target/**` and `apps/desktop/src-tauri/gen/**` to the ignores). `scripts/check-licenses.mjs` is not changed here: `apps/desktop` has no npm package yet, and Plan 3 adds the `./apps/*` filter with the web package.

**Interfaces:**
- Produces: root script `pnpm desktop:check` = `node scripts/desktop-check.mjs`, which runs, in this order: `node --test scripts/check-allow-locations.node-test.mjs`, then from `apps/desktop` `cargo fmt --check`, `cargo clippy --workspace --all-targets --all-features -- -D warnings`, `cargo test --workspace`, `cargo deny check`, then `node scripts/check-allow-locations.mjs .`, stopping at the first failure and printing its exit code. A workflow whose job matrix is `ubuntu-latest`, `macos-latest`, `windows-latest`, running the same steps as separate steps.
- Consumes: Tasks 1 to 4.

- [ ] **Step 1: Write `scripts/desktop-check.mjs`** with a clear message and exit 1 if `cargo` is not found ("Rust is only needed for the desktop app; the other checks do not need it").
- [ ] **Step 2: Write the workflow.** Steps per OS: checkout, `dtolnay/rust-toolchain@stable` with `rustfmt, clippy`, `swatinem/rust-cache@v2` (as in `spike-shell.yml`), on Linux install the Tauri system packages (the same list `spike-shell.yml` uses), `cargo install cargo-deny --locked` (cache it), then the six commands as separate steps so each shows its own result, including the `node --test` step for the allow-location script (it runs nowhere else in CI). `cargo-deny` and the allow-location steps run on Linux only, except that `cargo deny` also checks the Windows and macOS targets through the `[graph]` list.
- [ ] **Step 3: Edit the ESLint ignores and verify G-10 on a clean checkout.** Add the two ignores. In a fresh clone of the branch with `cargo` not on `PATH` (run with `env PATH=/usr/bin:/bin:<node dir>`), run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`. Expected: each exit 0. **Verify:** after a `cargo build` has run, `pnpm lint` still passes (Tauri writes `out/__global-api-script.js` under `apps/desktop/target/`, which ESLint would otherwise lint), and `pnpm test` does not collect `scripts/check-allow-locations.node-test.mjs`.
- [ ] **Step 4: Run** `pnpm desktop:check` locally — Expected: exit 0.
- [ ] **Step 5: Evidence.** The repo has a GitHub remote. Push is the maintainer's step; the workflow's first run on all three OSes is recorded as evidence in the PR description, not assumed.
- [ ] **Step 6: Commit** `git commit -s -m "ci(desktop): Rust checks on macOS, Windows and Linux; pnpm desktop:check"`

---

## Part B: Confinement and change primitives (D-3, D-6)

All Part B code is in crate `world-fs`. Its public API is synchronous and Tauri-free.

Task 6 is a gate. No other Part B code is written until the cap-std Windows probe has been run and its result recorded.

### Task 6: cap-std Windows probe

Spec: Q-4 (amended 2026-12-09: check `cap-std` on Windows before Part B), D-3 (choice C and its hardened no-follow fallback). MUST 5 groundwork. This task writes no `world-fs` code. It answers one question before any Part B code exists: does `cap-std` confine paths on Windows the way it does on Unix?

**Files:**
- Create: `spikes/cap-std-windows-probe/{Cargo.toml,.gitignore,tests/probe.rs}`, `.github/workflows/cap-std-windows-probe.yml`
- Test: `spikes/cap-std-windows-probe/tests/probe.rs` (seven named tests; the probe is the test)
- The probe is throwaway. It is not a member of the `apps/desktop` workspace or of the pnpm workspace, it is not built by the CI jobs from Task 5 and it is not shipped. It is removed in Step 6.

**Interfaces:**
- Produces: a pass or fail result per check, and a recorded decision (Step 5). Nothing else in the plan consumes code from this task.
- Consumes: nothing.
- The crate pins the same `cap-std` and `cap-fs-ext` versions that Task 8 will add, so the result applies to them. Dev-dependencies: `tempfile`. The crate's `Cargo.toml` has an empty `[workspace]` table so Cargo does not look for a parent workspace.

- [ ] **Step 1: Write the probe tests** in `tests/probe.rs`, each in a fresh temp folder named `My Worlds/Côte Brisée` (space and non-ASCII), with a sibling folder `outside/` that holds `secret.md`, and a world folder `world/` that holds `People/Maren Vos.md`. Each test opens `world/` once with `Dir::open_ambient_dir` and uses only that handle afterwards:
  - `open_root_and_read`: open the root, read `People/Maren Vos.md`, list `People`. Expected: succeeds.
  - `junction_is_refused` (`#[cfg(windows)]`): create `world/link` as a junction to `outside/` with `cmd /c mklink /J` (no admin rights needed). Run four calls through the root handle: open `link/secret.md`; open `link` as a directory; open `link` with `cap_fs_ext::OpenOptionsFollowExt::follow(FollowSymlinks::No)` (API to confirm in Step 1); and `Dir::metadata("link")`. `Dir::metadata` follows the link, so it must fail for an outside target. `Dir::symlink_metadata("link")` reads the link itself and must succeed, and its result must show a link or reparse point. Expected: the first four fail, the `symlink_metadata` call succeeds, and `secret.md` is unchanged.
  - `directory_symlink_is_refused` (`#[cfg(windows)]`): create `world/slink` to `outside/` with `std::os::windows::fs::symlink_dir`. The same five calls, with the same expected results. If the runner refuses to create the symlink (privilege), the test fails with that reason; a skip is not a pass.
  - `inside_pointing_junction_is_refused` (`#[cfg(windows)]`): create `world/inner-link` as a junction to `world/People`. Open `inner-link/Maren Vos.md` and open `inner-link` with `follow(FollowSymlinks::No)`. Record the actual result for each call. Expected: the no-follow open is refused; whether the plain open through an inside-pointing junction succeeds is what the probe finds out, and Task 8 treats a link as refused either way (spec D-3).
  - `rename_and_remove_stay_inside`: create a file, rename it, remove it, create a folder, remove it, all through the root handle. Then, with the junction (Windows) or a symlink (Unix) in place, try the same rename and remove on `link/secret.md`. Expected: inside operations succeed; operations on `link/secret.md` fail and nothing outside changes.
  - `dot_dot_is_refused`: open `../outside/secret.md` and `People/../../outside/secret.md`. Expected: both fail.
  - `names_are_case_insensitive` (Windows and macOS): `people/MAREN VOS.MD` opens the same file as `People/Maren Vos.md`, and create-new of that name fails with `AlreadyExists`. Also create `Index.SQLITE` and check that `index.sqlite` resolves to it. Expected on Windows: both hold.
  Print one line per test (`PROBE <name> PASS` or `FAIL <reason>`) so the log is readable.
- [ ] **Step 2: Run the probe locally** — `cargo test --manifest-path spikes/cap-std-windows-probe/Cargo.toml -- --nocapture --test-threads=1`. Expected: exit 0 on macOS. The two Windows-only tests do not run there; the symlink variant of `rename_and_remove_stay_inside` does. To prove the tests can fail, temporarily replace one expected-refusal assertion with the opposite and re-run. Expected: exit 101, naming that test. Revert it.
- [ ] **Step 3: Write the workflow** `.github/workflows/cap-std-windows-probe.yml`: SPDX line, `name: cap-std Windows probe`, `on: workflow_dispatch` only (no push, no schedule), one job on `windows-latest` with `permissions: contents: read`, steps `actions/checkout@v4`, `dtolnay/rust-toolchain@stable`, then `cargo test --manifest-path spikes/cap-std-windows-probe/Cargo.toml -- --nocapture --test-threads=1`, and a step that prints the runner image version (`$env:ImageVersion`) and `cargo tree -p cap-std --manifest-path spikes/cap-std-windows-probe/Cargo.toml --depth 0`. Check the file with `actionlint .github/workflows/cap-std-windows-probe.yml` if it is installed — Expected: exit 0. If it is not installed, skip the check; the run in Step 4 parses the file. Commit `git commit -s -m "chore(spike): cap-std Windows probe and manual workflow"`.
- [ ] **Step 4: Merge the probe, then run the workflow on `windows-latest`.** GitHub triggers a `workflow_dispatch` workflow only when it is on the default branch (`develop`), so the flow is:
  - (a) Open a PR into `develop` with the probe crate and the workflow. The maintainer merges it.
  - (b) With the maintainer's yes (the run is triggered by hand, uses a hosted runner and is not part of CI), run `gh workflow run cap-std-windows-probe.yml --ref develop`. Watch it with `gh run watch <run id> --exit-status` and read the result with `gh run view <run id> --log`. Expected: all seven tests print `PASS` and the run exits 0.
  - (c) Step 6 removes the probe and the workflow in a second PR.
  - Put the run URL in the probe PR description. Task 8 Step 2 copies it into the comment at the top of `scope.rs`.
- [ ] **Step 5: Decide and record.** Decision rule:
  - **All checks pass:** record the run URL, the runner image version and the `cap-std` version in the Task 8 comment at the top of `scope.rs`, and continue with Task 7.
  - **Any check fails:** stop. Part B switches to hardened no-follow opens before any Part B code is written: each file is opened with `O_NOFOLLOW` on Unix and `FILE_FLAG_OPEN_REPARSE_POINT` on Windows (to verify) and re-verified after open, as spec D-3 describes. Update spec Q-4 in the same change, with the failing check and the run URL. Revise Tasks 8 to 14 in a plan change that the maintainer approves. The public API of `world-fs` stays the same.
- [ ] **Step 6: Remove the probe.** Once the decision is recorded, remove `spikes/cap-std-windows-probe/` and the workflow with `git rm -r`, and commit `git commit -s -m "chore(spike): remove the cap-std Windows probe"`. Expected: `git status --short` is empty and `pnpm lint` still exits 0.

---

### Task 7: Typed errors and path validation (lexical rules, Windows hardening, reserved paths)

Spec: D-3 (lexical checks, reserved paths), D-6 items 4 and 6, D-11 (codes). MUST 4. Spec section 6.3 row 4.

**Files:**
- Create: `crates/world-fs/src/{error.rs,name.rs}`; Modify: `lib.rs`
- Test: unit tests in `name.rs` and `error.rs`

**Interfaces:**
- Produces:
  - `pub enum FsError { NotFound, OutsideWorld, UnportableName, ReservedPath, ExportRefused, ExportNotGranted, Io }` (`thiserror`, no field holds an absolute path; `NotFound` and `OutsideWorld` carry the world-relative `String` the caller passed, or an empty string when there is no relative path, as when the world root itself is missing). `FsError::code(&self) -> &'static str` returning `fs.not_found`, `fs.outside_world`, `fs.unportable_name`, `fs.reserved_path`, `export.grant_refused`, `export.not_granted`, `io.other`. These strings are the contract with `shell-api` (Plan 3) and must not be renamed. Task 14 uses the two export variants.
  - `pub fn validate_rel(rel: &str) -> Result<Vec<&str>, FsError>`: rejects absolute paths, `\`, NUL, empty path segments, `.` and `..` segments, returns the segments (`outside_world` on failure). On Windows it also rejects drive prefixes (`C:`, `C:x`), rejects any segment made only of dots and spaces (`.. `, `...`), which Win32 would normalise to `..` or to nothing, and runs `check_portable_name` on every segment of every path, as D-6 item 4 requires ("on Windows the same check applies to every path"). On Unix a segment such as `C:` or `a:b.md` passes `validate_rel`, so an existing file with that name stays readable; it is refused only as a new name. `pub fn validate_rel_allow_empty` for the world root itself. On Unix a segment of only dots and spaces (apart from `.` and `..`) is a legal name and passes; it is refused as a new name by `check_portable_name`.
  - `pub fn check_portable_name(segment: &str) -> Result<(), FsError>`: D-6 item 4 (`:`, trailing `.` or space, device names with or without an extension including `CONIN$` and `CONOUT$`, `<>"|?*`, control characters), returning `unportable_name`.
  - `pub fn is_reserved_index_path(rel: &str) -> bool`: true for `.purana/index.sqlite` and its `-wal`, `-shm` and `-journal` files, compared case-insensitively on every OS (APFS and NTFS fold case). Before comparing, each segment has trailing dots and spaces stripped and a `::$DATA` stream suffix removed. The comparison uses full Unicode case folding, not ASCII lowercase: `fold(seg)` is `seg.chars().flat_map(char::to_uppercase).flat_map(char::to_lowercase)`, collected into a `String`, and it is compared with the folded reserved name. `to_uppercase` maps the long s `ſ` (U+017F) to `S`, so `index.ſqlite-wal` folds to `index.sqlite-wal`; the Kelvin sign `K` (U+212A) folds to `k`. On APFS, `index.ſqlite-wal` opens the same file as `index.sqlite-wal` (same inode; verified 2026-12-03), so an ASCII-only comparison would let the web view reach the index files by that name. A segment that is an 8.3 short-name form (`PURANA~1`, `INDEX~1.SQL`) in the `.purana` folder is treated as reserved. This is the lexical layer only; Task 9 adds the identity check on the opened file.
  - `pub fn is_reserved_or_prefix(rel: &str) -> bool`: true for a reserved index path (above) and for a path that is a prefix of one, namely `.purana` (compared as above). Rename and remove use it (Task 12); read, stat and write use `is_reserved_index_path`.
- Consumes: nothing.

- [ ] **Step 1: Write failing tests.** Table tests with named cases:
  - `validate_rel_rejects` over `["../x", "/etc/passwd", "a/../../x", "a\\b", "", "a//b", "./a", "a/\0b"]`, each → `fs.outside_world`; and, on Windows only, `["C:/x", "C:x", ".. /x", "... /x", " /x"]` (each segment made only of dots and spaces).
  - `validate_rel_accepts` for `"People/Maren Vos.md"`, `"Côte Brisée/Harbour.md"`, a name with CJK and a non-BMP character, and on Unix `"a:b.md"`, `"C:/x"` and `"... /x"`.
  - `portable_name_rejects` for `CON`, `con.md`, `Nul.txt`, `COM1`, `LPT9.x`, `CONIN$`, `CONOUT$`, `COM0`, `LPT0`, `notes.`, `notes `, `a:b`, `a:stream`, `x|y`, a name with U+0007; `portable_name_accepts` for `Maren Vos.md`, `CONSTANT.md`, `COM10.md`, `Console.md`.
  - `reserved_index_paths` for the four index names, `.purana/index.sqlite/x`, and these aliases: `.PURANA/INDEX.SQLITE`, `.Purana/Index.sqlite-wal`, `.purana/index.sqlite::$DATA`, `.purana./index.sqlite.`, `PURANA~1/INDEX~1.SQL`, `.purana/index.ſqlite-wal` (long s) and `.purana/index.ſqlite`. `.purana/journal/a.json` is not reserved. `fold_folds_unicode_case`: `fold("ſ")` is `s` and `fold("K")` (Kelvin sign) is `k`. The reserved names contain no `k`, so the Kelvin case tests the fold function and not a path. `.purana/ind\u{212A}ex.sqlite` is not reserved, because it names a different file. `is_reserved_or_prefix` is true for `.purana`, `.PURANA` and `.purana/index.sqlite`, and false for `.purana/journal`, `.purana2` and `People`.
  - `codes_are_stable`: asserts each variant's `code()`.
- [ ] **Step 2: Run** `cargo test -p world-fs` — Expected: FAIL.
- [ ] **Step 3: Verify the device-name rule.** **Verify** (D-6 item 4): Microsoft's file-naming documentation lists the superscript digits (`COM¹`, `COM²`, `COM³`, `LPT¹` to `LPT³`) as reserved device names, which is why they are in the reject list. Confirm that `COM0` and `LPT0` are covered by the same page, and record the source in a code comment. No maintainer decision is needed.
- [ ] **Step 3b: Verify the fold.** **Verify** (D-3): which other characters APFS and NTFS treat as equal to an ASCII letter of an index name (NTFS uses its own upcase table, which is not Unicode full folding). On macOS, create `x` and open it as `ſ`-form and Kelvin-form variants and record which open the same file. If any variant the fold misses opens the file, extend the fold, and record the finding in a code comment. The identity check in Task 9 is the backstop for any variant that is missed.
- [ ] **Step 4: Implement** the functions. Copy the lexical logic of the spike's `confine` (segment-by-segment `Path::components` check), but without any filesystem access.
- [ ] **Step 5: Run** `cargo test -p world-fs` — Expected: PASS. Then fmt and clippy — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): typed errors, path validation, Windows name hardening"`

---

### Task 8: `cap-std` adoption check and `WorldScope::open`

Spec: D-3 (choice C), Q-4 (adopt `cap-std` if the licence passes cargo-deny; the Windows probe in Task 6 decides the Windows half before this task starts), D-2 item 7 (refused roots). MUST 5 groundwork. This task starts only after the Task 6 probe passed. The contract suite on Windows (Plan 3) still runs later. Until then the Windows jobs in this plan pass or skip with a stated reason, and a skip is reported as a gap.

**Files:**
- Create: `crates/world-fs/src/scope.rs`; Modify: `Cargo.toml` (workspace and crate), `lib.rs`, `clippy.toml`
- Test: unit tests in `scope.rs`

**Interfaces:**
- Produces:
  - `pub struct WorldScope` holding the open root as a `cap_std::fs::Dir`, the canonical root path, and the canonical `home` and `refused` paths (all kept for refusal checks only, never returned in errors). It holds no file identities: Task 9 reads those on every call.
  - `WorldScope::open(root: &Path, home: Option<&Path>, refused: &[PathBuf]) -> Result<WorldScope, FsError>`: canonicalises the root, `home` and every entry of `refused` the same way (on Windows the `\\?\` prefix is normalised for all of them), then refuses (as `fs.outside_world`; the caller maps it to `world.root_refused`) a file-system root, the home folder itself, any path in `refused`, and any root that is a descendant of a `refused` folder or an ancestor of one (spec D-2 item 7). `shell-api` passes the app config folder in `refused` and the home folder in `home`; nothing here reads the environment.
  - `pub fn open_ambient_dir(path: &Path) -> Result<cap_std::fs::Dir, FsError>` and `pub fn canonical_dir(path: &Path) -> Result<PathBuf, FsError>`: the only ambient opens in the crate, in `scope.rs` (used by Task 14).
  - `WorldScope::refusal_inputs(&self) -> (Option<&Path>, &[PathBuf])`: crate-private, for Task 14.
  - `WorldScope::root_dir(&self) -> &Dir` (crate-private).
- Consumes: `FsError` and `validate_rel` from Task 7.

- [ ] **Step 1: Verify the licence first.** **Verify** (D-3, Q-4): add `cap-std`, `cap-fs-ext` and their direct dependencies (`cap-primitives`, `io-lifetimes`, `rustix`, `ambient-authority`, `fs-set-times`, `io-extras`, `maybe-owned` and `winx`) and run `cargo deny check licenses`. cap-std's licence is an OR expression that includes MIT (verified 2026-12-03), so no allowlist change is expected; confirm for each crate in the list, including `cap-fs-ext`, which supplies the link count and no-follow helpers. **If a licence is not AGPL-compatible, stop here.** Do not continue Part B with `cap-std`; the maintainer chooses the Q-4 fallback (hardened no-follow opens with re-verification after open, `O_NOFOLLOW` on Unix and `FILE_FLAG_OPEN_REPARSE_POINT` on Windows, to verify), and this plan is revised.
- [ ] **Step 2: Verify the resolution behaviour.** **Verify** (D-3): in a scratch test, confirm for the pinned `cap-std` version that (a) a symlink inside the directory pointing outside it is refused by `Dir::open`, (b) `..` is refused, (c) the Linux `openat2` `RESOLVE_BENEATH` path or the per-segment fallback is used (read the crate docs for the pinned version), (d) behaviour on Windows, including a directory symlink and a junction inside the root that point outside it (Task 12 has the tests). Item (d) cannot be proven locally; it is proven by the Task 6 probe and by the Windows job in Task 5 running Tasks 9 to 13. Record the findings in a comment at the top of `scope.rs`.
- [ ] **Step 3: Write failing tests:** `open_refuses_filesystem_root`, `open_refuses_home_folder_itself` (the test passes `home` in), `open_refuses_listed_folder`, `open_refuses_a_root_that_contains_a_listed_folder`, `open_refuses_a_root_inside_a_listed_folder`, `open_refuses_a_listed_folder_given_through_a_symlink_or_unc_form` (the refused path is canonicalised like the root), `open_accepts_a_subfolder_of_home`, `open_works_under_unicode_and_space_root` (root `My Worlds/Côte Brisée`), `open_missing_root_is_not_found` (the error carries an empty path, never the absolute root).
- [ ] **Step 4: Run** `cargo test -p world-fs scope::` — Expected: FAIL. **Step 5: Implement** `scope.rs`; add the `cap_std` method path that opens an ambient directory to `disallowed-methods` (allowed in `scope.rs` only, which is already in the script's permitted list). **Step 6: Run** the tests, fmt, clippy, `cargo deny check` — Expected: all exit 0.
- [ ] **Step 7: Commit** `git commit -s -m "feat(world-fs): WorldScope over cap-std directory handle, refused roots"`

---

### Task 9: Confined read and stat, fail closed, reserved paths by name and by identity

Spec: D-3 (walk-up only on `NotFound`, reserved paths, case-exact stat), G-3, G-5. MUST 1. Spec section 6.3 row 1.

**Files:**
- Create: `crates/world-fs/src/read.rs` (with the module-level allow from Task 2); Modify: `lib.rs`, `scope.rs` (identity helper)
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces:
  - `pub struct FileInfo { pub path: String, pub size: u64, pub mtime_ms: f64 }`. `mtime_ms` is computed with Node's formula, `secs as f64 * 1000.0 + nanos as f64 / 1e6`, and not rounded to an integer. The spike's `as_secs_f64() * 1000.0` is not the same: on a probe it differed from Node's value for 24,557 of 100,000 random timestamps, and failed 3 of 300 realistic ones that Node's formula passed (verified 2026-12-03). Core compares it with strict equality (`incremental.ts`, `world-index.ts`), so a different rounding would make every file look changed.
    - *Amended (core-port plan, 2026-12-13): `FileInfo { path: String, size: u64, mtime_ms: i64 }`. `mtime_ms` is the modification time in nanoseconds divided by 1 000 000, truncating toward zero, in integer arithmetic (no `f64`). This replaces the `f64` formula in the bullet above; the strict-equality reason for matching Node exactly still holds, and the reference value is now `fs.statSync(p, { bigint: true }).mtimeNs / 1000000n`.*
  - `read(&WorldScope, rel: &str) -> Result<Vec<u8>, FsError>`; `stat(&WorldScope, rel: &str) -> Result<Option<FileInfo>, FsError>`; `link_count(&WorldScope, rel: &str) -> Result<u64, FsError>` (through `cap-fs-ext`; for core's `file.hard-linked` warning, Q-12).
  - `read` and `stat` return `fs.reserved_path` for reserved index paths (Task 7) and, after opening, for any file whose identity matches a reserved index file. The identity (device and inode on Unix; volume serial and file ID on Windows) of each of the four index names is read on **every call**: a no-follow stat of `.purana` and then of each name through the root `Dir`, skipping names that do not exist. Identities recorded when the scope opens would go stale, because `-wal` and `-shm` do not exist yet and `reset_index` creates a new file. This catches case variants, 8.3 names, an in-world symlink alias (`idx -> .purana/index.sqlite`), a hard-link alias and a Unicode case-fold alias. `stat` returns `None` (not an error) only for `ErrorKind::NotADirectory` (an ancestor that is a regular file), as `adapter-node`'s `stat` does on `ENOTDIR` (`file-store.ts`, `stat`). This is the `stat` exception in spec D-3 (walk-up bullet), which otherwise fails closed with `outside_world` on `ENOTDIR`. Every other error kind in `stat`, including `PermissionDenied`, is `fs.outside_world`. `read` through a non-directory ancestor is `fs.outside_world` (MUST 1).
  - A raw read cap constant `MAX_READ_BYTES = 256 * 1024 * 1024` (D-8 item 3, Q-2); the function returns `FsError::Io` if exceeded. Plan 3 maps it to an `ipc` code.
- Consumes: `WorldScope`, `validate_rel`, `is_reserved_index_path`.

- [ ] **Step 1: Verify the identity API.** **Verify:** the pinned `cap-primitives` exposes the dev and inode on Unix and the volume serial and file index on Windows through a safe API (no `unsafe`, which the workspace denies). If Windows has none, use `winapi-util` 0.1.11 as a Windows-only dependency: `file::information(h)` gives `volume_serial_number()`, `file_index()` and `number_of_links()` through a safe API, and its licence is `Unlicense OR MIT` (verified 2026-12-03). Check its licence with `cargo deny check licenses` as in Task 8 Step 1. If neither works, record it; the Windows identity check is then a gap and goes to the maintainer.
- [ ] **Step 1b: Verify the formula.** **Verify:** generate `(secs, nanos, expected)` triples once with Node (`fs.utimesSync`, then `fs.statSync().mtimeMs`) for at least 20 timestamps, including some with sub-millisecond parts, and paste them into the test below.
  - *Amended (core-port plan, 2026-12-13): Step 1b now generates `(mtime_ns, expected_ms)` pairs (format below) with `fs.statSync(p, { bigint: true }).mtimeNs / 1000000n` (after `fs.utimesSync`), at least 20 timestamps including sub-millisecond parts and pre-1970 values, and the test compares the integer result. `fs.statSync().mtimeMs` is no longer the reference. The pairs are `(mtime_ns: i128, expected_ms: i64)`, with `mtime_ns` read back from `fs.statSync(p, { bigint: true }).mtimeNs` after the `utimesSync` call (not the value passed to it, because the file system may round it). The converter takes a `SystemTime` that the test builds as `UNIX_EPOCH` plus or minus a `Duration`. Pre-1970 values truncate toward zero (for example -1.5 ms gives -1, not -2).*
- [ ] **Step 1c: Verify the `stat` mapping.** **Verify** (D-3): what `cap-std` returns for `Dir::symlink_metadata` or `Dir::metadata` on `link/x` when `link` is an in-world symlink to an outside file, and on Windows for a file used as a directory. If the escape check reports it as `NotADirectory`, the plan's `None` hides a refused escape; map the escape to `fs.outside_world` and only a real regular-file ancestor to `None`. Record the result in a comment in `read.rs`.
- [ ] **Step 2: Write failing tests** (all on a temp world):
  - `read_round_trips_bytes`, `read_is_case_exact` (`People/Maren Vos.md` exists; `read("people/maren vos.md")` → `fs.not_found`, also on case-insensitive disks), `stat_is_case_exact` (`stat("People/maren vos.md")` → `None`), `read_missing_is_not_found` (`fs.not_found` with the relative path), `stat_missing_is_none`, `mtime_ms_matches_node_formula` (the converter function against the Node-generated triples). *Amended (core-port plan, 2026-12-13): this test is renamed `mtime_ms_is_integer_ms_truncated` and checks the `i64` result against the `mtimeNs / 1000000n` triples from Step 1b.*
  - **MUST 1:** `ancestor_not_a_directory_fails_closed` (a regular file `People` and `read("People/x.md")` → `fs.outside_world`, not `not_found`; on Windows the OS may report not found for a file used as a directory, so the Windows expectation is decided by the Windows job and recorded in a comment). `stat_through_a_non_directory_ancestor_is_none` (`stat("People/x.md")` with `People` a regular file → `None`). `stat_through_a_symlink_to_an_outside_file_reads_nothing` (`link/x` where `link` is a symlink to a regular file outside the world: no outside read happens, and the result is `None` or `fs.outside_world`, whichever Step 1c shows; the test asserts the outside file is unchanged and no outside metadata comes back in the result). `unreadable_ancestor_fails_closed` (Unix only: directory mode 000 → `fs.outside_world`; skipped on Windows with a comment).
  - `symlink_leaving_world_is_refused_for_read_and_stat` (`world/link -> outside`), `symlink_staying_inside_is_allowed`. On Windows, `windows_directory_symlink_leaving_world_is_refused_for_read_and_stat` and `windows_junction_leaving_world_is_refused_for_read_and_stat` (a junction is made with `cmd /c mklink /J`, which needs no admin rights; the symlink test is skipped and reported as a gap if the runner lacks the privilege).
  - `reserved_paths_are_refused` for the four index names, and for `.PURANA/INDEX.SQLITE`, `.purana/index.sqlite::$DATA` and `PURANA~1/INDEX~1.SQL` where the OS lets the test create them (Windows). The 8.3 case first runs `fsutil 8dot3name query`; if short names are disabled the test is skipped, and the skip is reported in the PR as a gap, not a pass. On a case-folding file system (APFS), `index.ſqlite` (long s) is also refused where the OS resolves it to the index.
  - **Review Focus 4:** `symlink_alias_to_the_index_is_refused` (`idx -> .purana/index.sqlite`, then `read("idx")` and `stat("idx")` → `fs.reserved_path`), `hard_link_alias_to_the_index_is_refused`, `index_created_after_the_scope_opens_is_still_protected` (open the scope with no index, create `.purana/index.sqlite` and `-wal`, then read through a hard link to each → `fs.reserved_path`), `reset_then_alias_is_refused` (alias, delete and recreate the index, alias again: still refused, because the identity is read on every call).
  - `link_count_reports_two_for_a_hard_link` (skipped if `std::fs::hard_link` fails).
  - `read_over_cap_fails` using a lowered cap through a test-only constructor argument.
- [ ] **Step 3: Run** `cargo test -p world-fs read::` — Expected: FAIL. **Step 4: Implement.** Resolve through the `Dir` handle; map `ErrorKind::NotFound` to `NotFound` only when the failing component is the last segment or a missing ancestor; every other error kind, including `NotADirectory` and `PermissionDenied`, maps to `OutsideWorld` (D-3), except that `stat` alone maps `NotADirectory` to `None` (spec D-3). **Step 5: Run** tests, fmt, clippy — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): confined read and stat that fail closed, reserved by identity"`

---

### Task 10: Confined `list` with UTF-16 order

Spec: D-8 item 5 (list order), Q-5 (answered: UTF-16), D-3, D-6 item 4 (existing odd names). MUST 14. Spec section 6.3 row 14.

**Files:**
- Modify: `crates/world-fs/src/read.rs`
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces: `list(&WorldScope, dir: &str) -> Result<Vec<FileInfo>, FsError>` with the same behaviour as `adapter-node`'s `FileStore.list` (`packages/adapter-node/src/file-store.ts`): regular files only, recursive, paths world-relative POSIX, **dot entries included** (`.purana/...`, `.obsidian/...`, `.hidden.md` and leftover `.name.purana-tmp-*` files are listed; core drops dot-segments itself in `packages/core/src/world/classify.ts:10`, and the shared contract test that no `.purana-tmp-` file is left (`file-store.contract.ts:71-79`) proves nothing if `list` hides them), never follows a symlink (a symlink entry, inside the world or not, is skipped and is not an error), a missing start folder lists nothing (an empty vector, not `not_found`). Any other error while reading a folder (permission denied, a non-directory start) fails closed as `fs.outside_world`. **Order:** a depth-first walk that sorts the entries of each directory by name, comparing `encode_utf16()` sequences, and descends into a directory at its place in that order. This is not a global sort of full paths: `a/b.md` comes before `a.md`, because the directory `a` sorts before `a.md`. `pub fn utf16_cmp(a: &str, b: &str) -> Ordering`.
- Consumes: `FileInfo`, `WorldScope`.
- Contract note for Plan 3: the shared contract suite in `packages/core/test/contracts/` gets a test with a non-BMP name (D-8 item 5). That TypeScript change is in Plan 3 with the adapters; this task proves the Rust half with a fixed expected order.

- [ ] **Step 1: Verify the adapter-node behaviour.** **Verify:** re-read `FileStore.list` in `packages/adapter-node/src/file-store.ts` and confirm the behaviours above (it reads each directory with `readdir`, sorts the names with `<`, skips anything that is neither a directory nor a regular file, and ignores only `ENOENT`). If it differs, change this task's interface to match `adapter-node`, because the shared contract suite runs against both.
- [ ] **Step 2: Write failing tests** (in `read::tests`, every name starting `list_`): `list_includes_dot_entries_and_temp_files` (`.purana/x`, `.obsidian/y`, `People/.hidden.md`, `.a.md.purana-tmp-1`), `list_order_is_per_directory_depth_first` (a directory `a` with `b.md`, and a file `a.md`: the order is `a/b.md`, `a.md`), `list_skips_all_symlinks` (one leaving the world, one staying inside), `list_is_recursive_posix_relative`, `list_order_is_utf16_not_utf8` (names `U+FF5E.md` ("～") and `U+1F30A.md` (a wave emoji, outside the BMP): UTF-16 order puts the emoji's surrogate pair (starts `D83C`) before `FF5E`; UTF-8 byte order puts it after. Assert the UTF-16 order, and that `utf16_cmp` disagrees with `str::cmp` for this pair, so the test cannot pass by accident), `list_works_under_unicode_and_space_root`, `list_of_missing_dir_is_empty`, `list_includes_files_with_unportable_existing_names` (Unix: a file named `a:b.md` is listed; core reports `file.unportable-name`), `windows_reparse_points_are_skipped_by_list` (Windows: a directory symlink and a junction that point outside the world are not walked and nothing from outside is listed).
- [ ] **Step 3: Run** `cargo test -p world-fs read::tests::list` (`read::list` would match no test) — Expected: FAIL. **Step 4: Implement.** **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): confined list in UTF-16 order"`

---

### Task 11: Atomic write with correct temp clean-up

Spec: D-6 items 1, 2, 4, 6; G-5. MUST 2 and the write half of MUST 5. Spec section 6.3 rows 2 and 5.

**Files:**
- Create: `crates/world-fs/src/change.rs` (with the module-level allow); Modify: `lib.rs`, `Cargo.toml` (`getrandom`)
- Test: unit tests in `change.rs`

**Interfaces:**
- Produces: `write_atomic(&WorldScope, rel: &str, bytes: &[u8]) -> Result<(), FsError>`. Steps: validate path; resolve the parent directory once into a `Dir` handle (a missing parent is `fs.not_found`; folders are created by `mkdirp`, Task 12); `check_portable_name` on the last segment (a new name), and on every segment on Windows; refuse reserved paths and files whose identity matches a reserved index file; create `.<name>.purana-tmp-<random>` in that handle with create-new semantics, write, `fsync` the file, rename over the target, `fsync` the directory except on Windows. Reserved identities are read on this call, as in Task 9. A `Faults` hook (a private trait with a no-op default, enabled only under `#[cfg(test)]`) lets tests fail a chosen step or run a callback at a chosen point: `Create`, `Write`, `FsyncFile`, `Rename`, `FsyncDir`, and `AfterParentResolved`.
- Consumes: `WorldScope`, `validate_rel`, `check_portable_name`, `is_reserved_index_path`.
- Rule: the temp file is removed only if this call created it. A failure at `Create` removes nothing.

- [ ] **Step 1: Write failing tests:**
  - `write_creates_and_replaces` (new file; then overwrite; contents match).
  - `no_temp_left_after_success` (spike test).
  - **MUST 2:** `existing_entry_with_temp_name_survives_failed_write` (pre-create the exact temp name using a fixed random source injected for the test; the write fails with `io.other`; the pre-existing entry is byte-identical). Review Focus 2.
  - `fault_at_each_step_leaves_old_or_new_and_no_foreign_temp` for each `Faults` step: the target holds either the old or the new bytes, and no `.purana-tmp-` entry made by this call remains. (G-5.)
  - `write_refuses_reserved_and_unportable_names` (`.purana/index.sqlite`, `.PURANA/INDEX.SQLITE`, `Chapter 1.`, `NUL.md`, `a:b.md` → `fs.reserved_path` or `fs.unportable_name`).
  - `write_into_missing_parent_is_not_found`.
  - `write_through_escaping_symlink_is_refused` and `write_does_not_follow_a_symlink_target_entry` (the target name is a symlink to a file outside: the rename replaces the link, the outside file is unchanged).
  - `write_to_a_symlink_alias_of_the_index_is_refused`.
  - **MUST 5 (hard links):** `write_over_hard_link_leaves_other_link_unchanged` (`a.md` and `b.md` linked; write `a.md`; `b.md` keeps old bytes).
  - **MUST 5 (race, Review Focus 1):** `parent_swapped_for_symlink_after_resolution_does_not_escape` (Unix). The `AfterParentResolved` callback, which runs after the temp file is created and before the rename, first renames `People/` to `People-moved/` (still inside the world, so the original directory is not deleted and the symlink can take its name), then creates a symlink named `People` that points to an outside directory. Assert that the write lands in `People-moved/` or fails, and that nothing appears, changes or is removed outside the world. This is a unit test in `change.rs`, because the hook is `#[cfg(test)]` and an integration test in `tests/` cannot reach it.
- [ ] **Step 2: Run** `cargo test -p world-fs change::` — Expected: FAIL. **Step 3: Implement** (create the temp through the directory handle with create-new). **Step 4: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 5: Verify Windows behaviour in CI.** **Verify:** the hard-link and symlink tests run (or skip with a stated reason, reported as a gap) on the Windows job from Task 5; "rename over an existing file" works through `cap-std` on Windows. On Windows also add `windows_write_through_directory_symlink_or_junction_leaving_world_is_refused` (a directory symlink, and a junction made with `cmd /c mklink /J`). If anything fails, record the exact failure and report it to the maintainer.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): atomic write with temp clean-up only after create"`

---

### Task 12: Rename, remove, mkdirp, and the check-then-use race

Spec: D-3 (openat-style resolution), D-6 items 3, 4, 6; G-5. MUST 5, MUST 4 (rename targets, mkdirp). Spec section 6.3 rows 4 and 5.

**Files:**
- Modify: `crates/world-fs/src/change.rs`, `crates/world-fs/src/read.rs` (read race hook)
- Test: unit tests in `change.rs` and `read.rs`

**Interfaces:**
- Produces: `rename(&WorldScope, from: &str, to: &str) -> Result<(), FsError>` (source missing → `fs.not_found`; target name checked with `check_portable_name`; source name is not checked on Unix so a legacy name can be renamed away, D-6 item 4; a case-only rename such as `People/maren vos.md` to `People/Maren Vos.md` works); `remove(&WorldScope, rel: &str) -> Result<(), FsError>` (unlinks the name only; missing → `fs.not_found`); `mkdirp(&WorldScope, rel: &str) -> Result<(), FsError>` (every segment checked with `check_portable_name`; this is the only operation that creates folders). All three refuse reserved paths by name and by identity. `rename` and `remove` also refuse a source or target that is a prefix of a reserved path (`.purana` itself), checked with `is_reserved_or_prefix`, because moving or removing the folder would move or remove the index. `rename` also refuses (as `fs.reserved_path`) a target inside `.purana/` when the source is a regular file with a link count above 1, because the web view could otherwise place a hard link to an outside file at an index name that the lexical check does not know. `mkdirp` refuses a path that is a reserved index name but not `.purana` itself: core calls `mkdirp` on the index's parent folder (`packages/core/src/index/world-index.ts:51`, verified 2026-12-03), so creating `.purana` must work.
- Consumes: Task 11 primitives, Task 9 read functions.

- [ ] **Step 1: Write failing tests** in `change.rs`: `rename_moves_and_replaces_nothing_it_should_not`, `rename_missing_is_not_found`, `rename_target_must_be_portable`, `rename_case_only_works`, `rename_away_from_unportable_existing_name_works` (Unix), `remove_missing_is_not_found`, `remove_unlinks_only_the_name_of_a_hard_link` (the other link keeps content), `mkdirp_creates_nested_and_is_idempotent`, `mkdirp_refuses_reserved_device_names`, `all_change_ops_refuse_reserved_index_paths` (including the case variants and the symlink alias), `rename_and_remove_refuse_the_purana_folder_as_source_and_as_target` (both directions: `.purana` to `x`, and `x` to `.purana`, also as `.PURANA`), `rename_to_a_long_s_index_alias_is_refused_with_no_writer_open` (rename a file to `.purana/index.ſqlite-wal` while no index handle is open: `fs.reserved_path`, and the file is not moved), `rename_of_a_hard_linked_file_into_purana_is_refused` (source link count 2, target `.purana/anything`: refused; the same rename outside `.purana/` works), `mkdirp_creates_the_purana_folder_but_not_a_folder_named_like_an_index_file`, `ancestor_not_a_directory_fails_closed_for_writes`, `rename_remove_mkdirp_in_unicode_space_root`.
- [ ] **Step 2: Write the failing race tests** (Unix; MUST 5, Review Focus 1), as unit tests next to the code they hook, using the `Faults` hook from Task 11: `rename_with_parent_swapped_after_resolution`, `remove_with_parent_swapped_after_resolution`, `mkdirp_with_ancestor_swapped_after_resolution` in `change.rs`, and `read_with_parent_swapped_after_resolution` in `read.rs` (a `#[cfg(test)]` hook there too). Each first renames the real directory to a new name inside the world, then creates a symlink in its place that points to an outside directory, after the parent is resolved and before the final step. In every case no file appears, changes or is removed outside the world. On Windows the swap tests are skipped with a comment; a junction-based Windows race test is planned for Plan 3 (Decisions, point 6).
- [ ] **Step 2b: Write the Windows reparse-point tests** (not races; these run on the Windows job): `windows_directory_symlink_leaving_world_is_refused_for_rename_remove_and_mkdirp` and the same with a junction (`cmd /c mklink /J`), covering a source or target path that goes through the link. A symlink creation that fails for lack of privilege is skipped and reported as a gap.
- [ ] **Step 3: Run** `cargo test -p world-fs` — Expected: FAIL. **Step 4: Implement.** **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): rename, remove, mkdirp and symlink-swap protection"`

---

### Task 13: Proptest for confinement and the ADR 0002 adversarial cases

Spec: D-12 item 5, G-3, G-5, G-7. Supports MUSTs 1, 4, 5.

**Files:**
- Create: `crates/world-fs/tests/confinement_prop.rs`, `crates/world-fs/tests/adversarial.rs`; Modify: `Cargo.toml` (dev-dependency `proptest`)

**Interfaces:**
- Produces: property tests with these generators: arbitrary segment lists drawn from `..`, `.`, empty, NUL, `\`, `:`, `CON`, `nul.txt`, trailing `.` and space, case variants of `.purana/index.sqlite`, Unicode look-alikes (fullwidth solidus `／`, fullwidth full stop `．`, U+2215 division slash), percent-encoded `%2e%2e`, plus ordinary names; and random trees with symlinks (inside, outside, chains, loops, dangling, and aliases of the index file) built in a temp directory (Unix only). Fixtures use `std::fs` directly; that is allowed under `tests/` by the Task 2 script.
- Consumes: all `world-fs` public functions.

- [ ] **Step 1: Write the failing properties.**
  - `resolve_or_error_never_escapes`: plant a file outside the world with unique sentinel bytes. For each generated path, `read`, `stat`, `list`, `write_atomic`, `rename` (with a second generated path) and `remove` either return an error or touch only paths inside the root. Check that no `read` returns the sentinel bytes, that no `list` or `stat` reports the outside file, that the outside directory listing and the sentinel file are unchanged, and that any effect of the operation is visible inside the root.
  - `no_symlink_tree_escape` (Unix): in a random tree, no successful operation, including `list`, changes or reads anything in a sentinel outside folder; `list` never returns a path reached through a symlink.
  - `index_file_is_never_read_or_changed`: no operation on any generated alias changes or returns the bytes of a planted `.purana/index.sqlite`.
  - `dot_and_space_segments_never_reach_the_parent` (a fixed test in `adversarial.rs`, run on Linux in CI, where these are legal names): for `...`, `... `, `.. `, ` ..` and `....`, used as a directory segment and as a final name, `read`, `stat`, `list`, `write_atomic`, `mkdirp`, `rename` and `remove` either return an error or act on an entry with that exact name inside the world. A sentinel file next to the world (its parent folder) is never read, listed or changed. This covers the Windows rule in Task 7 from the other side: on Linux the names must be plain names, not path steps.
  - Fixed regression tests in `adversarial.rs` for each ADR 0002 "Other findings" case that is in this plan's reach (read the "Other findings" section of `docs/decisions/0002-desktop-shell.md` and add one test per listed filesystem case; the SQL cases belong to Plan 2).
- [ ] **Step 2: Run** `cargo test -p world-fs --test confinement_prop` — Expected: PASS once the implementation holds. To prove the property can fail, seed the bug in the resolution layer, not in `validate_rel`: temporarily replace the `Dir`-based resolution in `read.rs` with `root.join(rel)` and `std::fs`, run, expected FAIL with a shrunk counterexample, then revert. (Weakening `validate_rel` alone proves nothing, because `cap-std` still refuses an escape.)
- [ ] **Step 3: Run** the full `cargo test -p world-fs` with a fixed case count (256 cases, set in the test through `ProptestConfig`) — Expected: PASS. Keep the proptest regression file (`proptest-regressions/`) committed.
- [ ] **Step 4: Run** fmt and clippy — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "test(world-fs): proptest confinement and ADR 0002 regression cases"`

---

### Task 14: Export grants and staging

Spec: D-6 item 5, D-3 (export folders), G-3. MUST 3. Spec section 6.3 row 3. Native folder picker and grant persistence are Plan 3; this task is the pure checks and the staging operations. The spec's `export_commit(staging)` takes no output name, so neither does `commit` here: the output folder comes from the grant that the user chose in the native dialog. Three parts of this task are in the spec as amended on 2026-12-09 (D-6 item 5 and D-2 item 7): the extra refused targets, the fixed output folder and the export marker.

**Files:**
- Create: `crates/world-fs/src/export.rs`; Modify: `lib.rs`, `change.rs` (swap helper)
- Test: unit tests in `export.rs`

**Interfaces:**
- Produces:
  - `pub fn check_export_target(world: &WorldScope, target: &Path) -> Result<ExportGrant, FsError>`: opens the target through `scope::open_ambient_dir` and `scope::canonical_dir` (no ambient call in `export.rs`); refuses (as `FsError::ExportRefused`, code `export.grant_refused`) a target that does not exist, is not a directory, is the world root, is inside it, or is an ancestor of it (spec D-6 item 5). It also refuses a file-system root and the home folder themselves (a folder inside home is allowed), and any folder in the `refused` list that `WorldScope::open` received (the app config folder), a folder inside it, and any ancestor of it, using `WorldScope::refusal_inputs` (spec D-6 item 5 and D-2 item 7). These relations are decided by comparing file identity along the ancestors of both folders (device and inode, or volume serial and file ID), not by comparing canonical strings, which differ in case, Unicode form and symlinks.
  - `pub struct ExportGrant` (a `cap_std` `Dir` for the granted folder) with `begin(&self) -> Result<Staging, FsError>`, `Staging::write(&mut self, rel: &str, bytes: &[u8])`, `Staging::commit(self)`, `Staging::abort(self)`. There is no output-name argument and no argument the web view can use to name a folder. All paths inside a grant use `validate_rel` and `check_portable_name`.
  - **Fixed output folder (spec D-6 item 5).** Staging is a hidden folder `.purana-export-<random>` inside the granted folder, and `commit` renames it to the fixed name `Purana export` in the same folder (`pub const OUTPUT_DIR`). The name is a constant in Rust, so the web view cannot choose it.
  - **Export marker (spec D-6 item 5).** `begin` writes a marker file `.purana-export` into staging. `commit` replaces an existing `Purana export` folder only if it holds that marker. Before the marker check, `commit` refuses (as `export.grant_refused`) a `Purana export` entry that is a symlink or a Windows reparse point (checked with a no-follow stat through the grant's `Dir`, and the reparse-point attribute on Windows), so the marker is never read through a link into another folder. Otherwise it returns `export.grant_refused` and changes nothing, so an export can never replace an unrelated folder.
  - Commit rule: a folder cannot be renamed over a non-empty folder. If a marked old output exists, `commit` moves it aside to a unique name, renames staging into place, then removes the old one; if the second step fails it moves the old output back. The old output is never lost. The swap helper lives in `change.rs`, the only writer.
- Consumes: Task 7 validation, Task 8 `scope.rs` functions, Task 11 atomic write logic (shared helper inside `change.rs`).

- [ ] **Step 1: Write failing tests (MUST 3):** `grant_refuses_root_ancestor_child_and_missing` (world root, its parent, a subfolder, a path that does not exist, a regular file), `grant_refuses_the_world_given_with_different_case_or_through_a_symlink`, `grant_accepts_a_sibling_folder`, `staging_write_is_confined_to_the_grant` (`../x` and an escaping symlink refused), `commit_into_a_missing_output_works`, `commit_over_a_marked_non_empty_output_swaps_it`, `commit_never_replaces_a_folder_without_marker` (an existing `Purana export` folder with no marker, with a file in it: `commit` returns `export.grant_refused`, the folder is byte-identical, and staging is still removable by `abort`), `grant_refuses_home_and_config` (a file-system root, the home folder passed to `WorldScope::open`, the refused config folder, a folder inside it, and its parent: each → `export.grant_refused`), `commit_failure_after_moving_the_old_output_aside_restores_it` (inject a failure at the second rename: the old output is intact), `abort_removes_only_staging`, `half_written_export_is_never_visible_as_output` (write three files, fail on the fourth, abort: no output folder exists). `commit_refuses_an_output_entry_that_is_a_symlink` (`Purana export` is a symlink to a folder that holds a `.purana-export` marker: `export.grant_refused`, nothing is replaced, the link target is untouched). `grant_refuses_a_symlink_that_resolves_into_the_world`. On Windows, `windows_commit_refuses_an_output_entry_that_is_a_junction`, `windows_grant_refuses_a_junction_that_resolves_into_the_world`.
- [ ] **Step 2: Run** `cargo test -p world-fs export::` — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS; run the Task 2 script and clippy to prove `export.rs` calls no disallowed method — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "feat(world-fs): export grant checks and staged export writes"`

---

## Spec decision and MUST coverage

| Spec item | Where in this plan |
|---|---|
| D-1 (what runs in Rust) | Tasks 7 to 14 (the confined primitives that Plan 3 exposes as commands). This plan adds no command. |
| D-2 items 1 to 4 and 9 (capabilities, CSP, `withGlobalTauri`, devtools) | Task 4 (config test; no `fs:`, `shell:` or other plugin permission) |
| D-2 item 7 (refused roots) | Tasks 8 and 14 (the checks; the dialogs are Plan 3) |
| D-2 items 5, 6, 8 (navigation lock, `open_external`, drag and drop) | Plan 3 |
| Q-4 (Windows check before Part B; decision rule) | Task 6 |
| D-3 (confinement, `cap-std`, fail closed, reserved paths) | Tasks 7, 8, 9, 12, 13 (`stat` through a non-directory ancestor returns `None`, spec D-3 as amended) |
| D-4, D-5 | Plan 2 |
| D-6 items 1 to 6 | Tasks 7, 11, 12, 14 (item 5 in Task 14, with the extra refused targets, the fixed output folder and the export marker) |
| D-8 item 5 (list order) | Task 10 (Rust half; contract suite in Plan 3) |
| D-10 (layout, dependency rules) | Tasks 1, 3, 4 |
| D-11 (error codes) | Tasks 7, 14 (the `FsError` codes; generation in Plan 3) |
| D-12 items 1 to 6 | Tasks 1, 2, 3, 4, 5, 13 |
| D-15 groundwork | Task 4 (no test capability in the release config) |
| G-2 (config test) | Task 4 |
| G-3, G-5, G-7, G-10 | Tasks 2 to 14 and Task 5 |
| G-4 | Plan 2 |

| MUST | Status after this plan |
|---|---|
| 1 Walk-up only on `NotFound` | Task 9 (`stat` on `ENOTDIR` is the one exception, spec D-3 as amended) |
| 2 Temp clean-up after create | Task 11 |
| 3 Export grants | Task 14 |
| 4 Windows path hardening | Tasks 7, 11, 12 (contract suite on Windows in Plan 3; dot-and-space segments on Linux in Task 13) |
| 5 Check-then-use races | Tasks 8, 11, 12, 13 (Unix race tests; Windows reparse-point tests in Tasks 9 to 12; Windows swap race in Plan 3) |
| 6 Asset scheme | Plan 3 (uses `WorldScope`) |
| 7 Spike-only commands absent | Plan 3 (D-15 feature and ACL check; Task 4 keeps the config clean) |
| 8 SQL authorizer | Plan 2 |
| 9 Bounded IPC payloads | Plan 3 |
| 10 Chunked `randomBytes` | Plan 3 |
| 11 Watcher rescan | Plan 3 |
| 12 Navigation lock | Plan 3 |
| 13 Integers above 2^53 | Plan 2 |
| 14 UTF-16 list order | Task 10 (Rust half), Plan 3 (contract) |

## Next plans

**Plan 2** is `index-db`: [2026-12-03-desktop-shell-plan-02-index-db.md](2026-12-03-desktop-shell-plan-02-index-db.md). It needs only Part A of this plan. The outline of **Plan 3** (the shell) is at the end of that file.

## Decisions (Jethro, 2026-12-09)

1. **Plan split.** Keep the three-plan split.
2. **Tauri CLI.** `cargo tauri` (`cargo install tauri-cli --locked`); no npm `@tauri-apps/cli`.
3. **Allow-location list.** `world-fs/src/scope.rs` and `index-db/src/open.rs` get item-level allows on named functions, each with an enumerated call set, and test code is allowed. Written into spec D-12 item 2.
4. **`dragDropEnabled = false` and Rust-handled drag and drop.** Verify in Plan 3. If both cannot hold, amend the spec before relaxing the config test.
5. **Spike clean-up.** Delete `spikes/tauri-shell/` after the Plan 3 contract run replaces it.
6. **Windows swap-race test.** Plan 3, junction-based, with the three-OS run.
7. **A root that contains the config folder.** Confirmed. Spec D-2 item 7 refuses a root that is the config folder, inside it, or an ancestor of it.
8. **Advisory ignores.** Allowed only with a reason, the dependency path and a review date (spec D-12 item 3).
9. **Toolchain.** `stable` channel.
10. **Export codes.** Defined in `world-fs`.
11. **Refused export targets.** Approved. Spec D-6 item 5 and D-2 item 7 refuse the file-system root, the home folder itself, the config folder, anything inside it and any ancestor of it, plus the world-overlap rules.
12. **Export marker.** Approved. An old output is replaced only if it holds a `.purana-export` marker; otherwise `export.grant_refused` (spec D-6 item 5).
13. **Output location.** Approved. Staging is renamed to a fixed `Purana export` folder inside the granted folder; the name never comes from the web view (spec D-6 item 5).
14. **Q-4, Windows condition.** `cap-std` is checked on Windows before Part B starts, not after. Task 6 is a throwaway probe on the GitHub `windows-latest` runner. If it fails, Part B switches to hardened no-follow opens before any Part B code is written, and spec Q-4 is updated. Recorded in the spec's Q-4 row.
15. **`stat` on `ENOTDIR`.** Approved. Spec D-3: `stat` alone returns `None`; `read` and every write still fail closed.
