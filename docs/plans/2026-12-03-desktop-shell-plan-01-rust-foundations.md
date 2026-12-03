# Desktop Shell Plan 1: Rust Foundations

> Steps use checkbox (`- [ ]`) syntax for tracking.

- **Status:** Draft for approval. No code is written before the maintainer approves this plan.

**Goal:** A Cargo workspace under `apps/desktop` with the deterministic Rust checks switched on, a confined and atomic file layer (`world-fs`), and a hardened SQLite layer (`index-db`). Both layers are proven by tests, and neither needs Tauri. The TypeScript workspace keeps installing and testing without a Rust toolchain.

**Architecture:** `apps/desktop` holds a Cargo workspace of four library crates (`world-fs`, `index-db`, `watch`, `shell-api`) and the Tauri crate `purana-desktop`. This plan builds the workspace, the checks, a minimal `purana-desktop` that exists to be checked (no commands yet), `world-fs` and `index-db`. `watch`, `shell-api`, the Tauri commands, the generated bindings and the TypeScript `adapter-host` come in Plan 2 (see "Next plan"). Each library crate returns its own typed error with a stable dotted code, so `shell-api` can map codes later without the lower crates depending on it.

**Tech Stack:** Rust stable (edition 2024, as in the spike), `cap-std`, `rusqlite` 0.43.0 with `bundled` (SQLite 3.54.1), `proptest`, `tempfile`, `getrandom`, `thiserror`, `serde` and `serde_json`, `tauri` 2 (skeleton only), `cargo-deny`, GitHub Actions on macOS, Windows and Linux. TypeScript tooling is unchanged.

**Spec:** `docs/specs/2026-12-03-tauri-desktop-shell-design.md` (decisions as D-n, goals as G-n, open questions as Q-n, ADR 0002 MUSTs as "MUST n" from its §6.3). Background: `docs/decisions/0002-desktop-shell.md` ("Other findings" and the MUSTs list), `docs/plans/2026-11-20-tauri-shell-spike.md`.

## Scope and plan series

The spec's work is split into two plans. Each ends in working, tested software.

| # | Plan | Delivers | Needs |
|---|---|---|---|
| **1** | **Rust foundations (this plan)** | workspace and Rust checks (D-10, D-12, D-15 groundwork), confinement and change primitives (D-3, D-6), `index-db` with the authorizer (D-4, D-5) | spec approved |
| 2 | Watcher, IPC and bindings (see "Next plan") | `watch` (D-7), `shell-api`, Tauri commands, capabilities in full, asset scheme, `ts-rs` bindings and parity check (D-11), `packages/adapter-host`, D-8 limits, D-15 test feature | 1 |

Later plans (not in this series yet): the in-app contract run on all three OSes, the memory work (D-13), end-to-end tests (D-14) and the follow-up edits to other documents (spec §6.2). Already done outside this plan: ADR 0003 (`docs/decisions/0003-desktop-sqlite-engine.md`) and the `adapter-node` clean-up (D-9).

## Global Constraints

- Every new `.rs` file starts with `// SPDX-License-Identifier: AGPL-3.0-or-later`. Every commit uses `git commit -s`. Synthetic content only; the sample world is *The Shattered Coast*.
- Dependency rules (D-10): `world-fs`, `index-db` and `watch` do not depend on `tauri` or on `shell-api`. `shell-api` does not depend on `tauri`. Only `purana-desktop` does.
- No logic in `purana-desktop` command wrappers (none exist in this plan).
- World writes happen only in `world-fs/src/change.rs`. Reads of the world happen only in `world-fs/src/read.rs`. `rusqlite` connections are opened only in `index-db/src/open.rs` (D-12 item 2).
- All paths that cross a crate API are world-relative POSIX strings (`People/Maren Vos.md`). Error values and messages never hold an absolute path outside the world (D-11).
- `fs.not_found` is the only error that means "missing". Any other failure on the way to a path fails closed (D-3, MUST 1).
- New dependencies must pass `cargo deny check` on the AGPL-3.0-or-later allowlist (D-12 item 3). A dependency whose licence is not on the list is not added; the task stops and the maintainer decides.
- The TypeScript workspace must install, lint, typecheck and test with no Rust toolchain (G-10). The root `pnpm` scripts never call `cargo`.
- "To verify" items in the spec are verification steps here, marked **Verify**. If a verification contradicts a spec decision, work stops and the finding goes back as a spec change.
- Cargo commands run from `apps/desktop` unless a step says otherwise. Shell commands that need Rust run with `export PATH="$HOME/.cargo/bin:$PATH";`.

## Review Focus

1. **A directory swapped for a symlink between check and use.** Must not redirect a read or write outside the world. Test in Task 11.
2. **A pre-existing entry that has the temp file's name.** A failed write must not delete it. Test in Task 10.
3. **An unreadable or non-directory ancestor.** Must give `fs.outside_world`, not a walk up to a readable parent. Test in Task 8.
4. **`VACUUM INTO` and `ATTACH` on every handle kind** (read-write, read-only, in-memory). Test in Task 15.
5. **A tampered or old index file** opened under `trusted_schema = OFF` and the defensive flag. Test in Task 14.
6. **Names with characters outside the Basic Multilingual Plane** in `list` order. Test in Task 9.

---

## File Structure

```
.github/workflows/desktop-rust.yml          Rust jobs on macOS, Windows, Linux (Task 5)
package.json                                + "desktop:check" script (Task 5)
scripts/check-allow-locations.mjs           fails if disallowed_methods is allowed elsewhere (Task 2)
scripts/check-allow-locations.test.mjs      test for the script (Task 2)
apps/desktop/
  rust-toolchain.toml                       pins the stable channel and components
  Cargo.toml                                workspace members, [workspace.lints], shared versions
  Cargo.lock                                committed
  clippy.toml                               disallowed-methods with reasons, allow-*-in-tests
  deny.toml                                 licences, bans, advisories, sources
  package.json                              tauri CLI scripts only; not part of `pnpm test` (Task 4)
  src-tauri/                                crate purana-desktop (skeleton)
    Cargo.toml, build.rs, tauri.conf.json, capabilities/main.json
    src/main.rs, src/lib.rs
    tests/config.rs                         capability and CSP config test (Task 4)
  crates/
    world-fs/
      Cargo.toml
      src/lib.rs, error.rs, name.rs, scope.rs, read.rs, change.rs, export.rs
      tests/confinement_prop.rs, tests/adversarial.rs
    index-db/
      Cargo.toml
      src/lib.rs, error.rs, open.rs, authorizer.rs, query.rs
      tests/authorizer.rs
    watch/                                empty crate, filled in Plan 2
    shell-api/                            empty crate, filled in Plan 2
```

The spec's `web/` folder and `packages/adapter-host/` are not created in this plan.

## Ported from the spike, and what is rewritten

The spike is `spikes/tauri-shell/src-tauri/src/`. It stays untouched and is deleted by a later change, not here.

| Spike file | What happens | Why |
|---|---|---|
| `world.rs` (`confine`) | **Rewritten.** The lexical checks are copied; resolution moves to `cap-std`. | The spike walks up on any metadata error and races between check and open (MUST 1, 5). |
| `fs_cmds.rs` (`write_atomic`, `list`, `stat`) | **Rewritten** into `read.rs` and `change.rs`. The case-exact `stat`, the world-relative POSIX output and the directory fsync rule are kept as behaviour. | Temp clean-up on any failure (MUST 2), no hard-link handling, no Windows hardening, byte-order list (MUST 14). |
| `db.rs` | **Ported** into `open.rs` and `query.rs`: value mapping, `run_many` savepoint, interrupt, close loop. **New:** authorizer, fixed open targets, one writer, limits, integer check. | The spike opens any path and has no authorizer (D-5, MUST 8). |
| `watch.rs`, `asset.rs` | Not touched in this plan. Ported in Plan 2. | |
| `spike.rs` | **Dropped.** Never carried over (D-15, MUST 7). | |
| `deny.toml` | **Ported** into `apps/desktop/deny.toml`. | |
| Spike tests | Their cases become the starting regression tests. | |

---

## Part A: Workspace and Rust checks (D-10, D-12, D-15 groundwork)

### Task 1: Cargo workspace, shared lints, formatting

Spec: D-10, D-12 items 1 and 6. G-7, G-10.

**Files:**
- Create: `apps/desktop/{rust-toolchain.toml,Cargo.toml,clippy.toml,.gitignore}`, `apps/desktop/crates/{world-fs,index-db,watch,shell-api}/{Cargo.toml,src/lib.rs}`
- Modify: `.gitignore` (add `apps/desktop/target/`)

**Interfaces:**
- Produces: a workspace with members `crates/*` (and `src-tauri` from Task 4), `[workspace.lints]` as in spec D-12 item 1, inherited by every crate through `[lints] workspace = true`. Shared version pins for `rusqlite`, `serde`, `thiserror`, `tempfile`, `proptest` in `[workspace.dependencies]`. Crate names: `world-fs`, `index-db`, `watch`, `shell-api`.
- Consumes: nothing.

- [ ] **Step 1: Create the workspace.** `rust-toolchain.toml` pins `channel = "stable"` with components `rustfmt` and `clippy`. `Cargo.toml`: `resolver = "3"`, `edition = "2024"`, `license = "AGPL-3.0-or-later"`, `publish = false`. Copy the `[workspace.lints.rust]` and `[workspace.lints.clippy]` tables from spec D-12 item 1. Each library crate has only `#![forbid(unsafe_code)]` through the lint table and a one-line `lib.rs` with the SPDX header. `clippy.toml` sets `allow-unwrap-in-tests = true`, `allow-expect-in-tests = true`, `allow-panic-in-tests = true`.
- [ ] **Step 2: Verify `unsafe_code = "forbid"` is workable.** **Verify** (spec D-12 item 1): the Tauri crate (Task 4) must compile under it. If the Tauri macros need `unsafe`, the finding is recorded in "Open points" and `purana-desktop` alone uses `deny`. The library crates keep `forbid` either way.
- [ ] **Step 3: Write a failing lint canary.** Add a temporary test module in `world-fs/src/lib.rs` that calls `.unwrap()` outside `#[cfg(test)]`. Run `cargo clippy --workspace --all-targets --all-features -- -D warnings`. Expected: FAIL (`clippy::unwrap_used`). Remove the canary.
- [ ] **Step 4: Run** `cargo fmt --check` — Expected: exit 0. Run `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: exit 0. Run `cargo test --workspace` — Expected: exit 0 (no tests yet).
- [ ] **Step 5: Verify G-10.** From the repo root: `pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm test` — Expected: all exit 0, and no `cargo` process starts (the workspace has no `package.json` yet, so pnpm sees nothing new).
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): Cargo workspace with shared lints"`

---

### Task 2: `disallowed-methods` and the allow-location script

Spec: D-12 item 2. MUST 5 groundwork (writes confined to one module).

**Files:**
- Modify: `apps/desktop/clippy.toml`
- Create: `scripts/check-allow-locations.mjs`, `scripts/check-allow-locations.test.mjs`
- Create (for the proof only): placeholder files `crates/world-fs/src/{change.rs,read.rs}`, `crates/index-db/src/open.rs`, each with the module-level allow and a one-line comment

**Interfaces:**
- Produces: `disallowed-methods` entries, each with a `reason`, for the groups in spec D-12 item 2 (writes, reads, `rusqlite::Connection` opens, `std::process::Command::new`, `std::env::var` and `var_os`). `scripts/check-allow-locations.mjs <root>`: prints each file under `<root>` that contains `clippy::disallowed_methods` in an `allow` attribute, and exits 1 if any is outside the permitted list `world-fs/src/change.rs`, `world-fs/src/read.rs`, `index-db/src/open.rs` and the config-store module (path added by Plan 2).
- Consumes: workspace from Task 1.

- [ ] **Step 1: Write the failing test** `check-allow-locations.test.mjs` (Node test runner, run with `node --test`): a temp tree where `crates/world-fs/src/change.rs` has the allow exits 0; the same attribute in `crates/world-fs/src/other.rs` exits 1 and names that file; `#[expect(clippy::disallowed_methods, reason = "...")]` anywhere else also exits 1. Run `node --test scripts/check-allow-locations.test.mjs` — Expected: FAIL (script missing).
- [ ] **Step 2: Implement** the script, then rerun — Expected: PASS.
- [ ] **Step 3: Write the failing lint proof.** Add `crates/world-fs/src/other.rs` that calls `std::fs::write` and is declared from `lib.rs`. Run `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: FAIL (`clippy::disallowed_methods`, message quotes the reason). Do the same with `rusqlite::Connection::open_in_memory` in `index-db` and `std::env::var`. Remove `other.rs` and the other canaries.
- [ ] **Step 4: Add the allow** (`#![allow(clippy::disallowed_methods)]`) as the first line of the three placeholder modules, then run the clippy command — Expected: exit 0. Run `node scripts/check-allow-locations.mjs apps/desktop` — Expected: exit 0.
- [ ] **Step 5: Verify the exact method paths.** **Verify:** clippy accepts every path in the spec list (for example `std::fs::File::create_new`, `std::fs::OpenOptions::open`). Clippy rejects an unknown path with a config error, so the clippy run in Step 4 is the check. Fix any path that fails and record the change in the commit message. Add `cap_std` and `rusqlite` method paths used later (for example `cap_std::fs::Dir::open_ambient_dir`) when Task 7 introduces them.
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): clippy disallowed-methods with allow-location check"`

---

### Task 3: `cargo-deny`

Spec: D-12 item 3. G-7. Licence rule from `AGENTS.md`.

**Files:**
- Create: `apps/desktop/deny.toml`

**Interfaces:**
- Produces: `cargo deny check` (licences, bans, advisories, sources) passing for the workspace graph on `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`.
- Consumes: workspace from Task 1; the `Tauri` dependency tree arrives in Task 4, so the final proof is repeated there.

- [ ] **Step 1: Port** `spikes/tauri-shell/src-tauri/deny.toml`: the `[graph] targets`, the licence allowlist (mirrors `scripts/check-licenses.mjs`) with the documented additions `Unicode-3.0` and `Zlib`, and the `target-lexicon` exception. Keep each addition's comment.
- [ ] **Step 2: Write the failing check.** Add a `[bans]` entry denying `tauri-plugin-fs`, `tauri-plugin-shell`, `tauri-plugin-sql`, `tauri-plugin-http` and `tauri-plugin-process`. Temporarily add `tauri-plugin-fs` as a dependency of `shell-api` and run `cargo deny check bans` — Expected: FAIL naming the crate. Remove the dependency.
- [ ] **Step 3: Restrict `tauri` to `purana-desktop`** with a `wrappers` rule. **Verify** (spec D-10): the exact `wrappers` syntax and that it denies a direct `tauri` dependency in `shell-api`. Add `tauri` to `shell-api` temporarily, run `cargo deny check bans` — Expected: FAIL. Remove it. Because `tauri` is not yet a dependency of anything, this check is repeated in Task 4 against the real graph.
- [ ] **Step 4: Set `[advisories]`** to fail on RustSec advisories (`yanked = "deny"`) and `[sources]` to crates.io only (`unknown-registry = "deny"`, `unknown-git = "deny"`).
- [ ] **Step 5: Run** `cargo deny check` — Expected: exit 0. If the advisory database cannot be fetched in the environment, the run is reported as a gap, not a pass.
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): cargo-deny licences, bans, advisories, sources"`

---

### Task 4: `purana-desktop` skeleton and the capability and CSP config test

Spec: D-2 items 1 to 4 and 9, D-12 item 4, D-15 (release config enables no test capability). G-2, G-7. MUST 7 groundwork.

**Files:**
- Create: `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json,capabilities/main.json,src/main.rs,src/lib.rs,tests/config.rs}`, `apps/desktop/package.json`
- Modify: `apps/desktop/Cargo.toml` (add `src-tauri` as a member)

**Interfaces:**
- Produces: crate `purana-desktop` that builds a Tauri app with **no commands** and one window labelled `main`. `capabilities/main.json` names window `main` and lists only `core:event:allow-listen` and `core:event:allow-unlisten`. `tauri.conf.json` has `app.withGlobalTauri = false`, `app.security.capabilities = ["main"]`, `app.windows[0].dragDropEnabled = false`, and the D-2 item 3 CSP. `tests/config.rs` exposes `fn forbidden_prefixes() -> &'static [&'static str]` (`fs:`, `shell:`, `http:`, `sql:`, `dialog:`, `opener:`, `process:`, `updater:`, `clipboard-manager:`, `core:default`).
- Consumes: Task 1 workspace, Task 3 `deny.toml`.
- Contract for Plan 2: later tasks add commands only by adding a name to `build.rs`, a permission `allow-<name>` to `capabilities/main.json`, and a wrapper. The config test accepts `allow-<name>` only when `<name>` appears in the `build.rs` list (parsed by the test).

- [ ] **Step 1: Write the failing config test** `tests/config.rs` (parses the JSON with `serde_json`; reads `build.rs` as text for the command list). One `#[test]` per rule, each named after the rule:
  - `capability_permissions_are_own_commands_or_event_listen` (every entry is `allow-<command from build.rs>`, `core:event:allow-listen` or `core:event:allow-unlisten`).
  - `no_forbidden_permission_prefix`.
  - `each_capability_names_exactly_one_window_and_no_remote`.
  - `conf_enables_only_named_capabilities` (`app.security.capabilities` is a list of identifiers, not empty, and each has a file).
  - `with_global_tauri_is_false`, `drag_drop_is_disabled_on_the_window`.
  - `csp_has_every_required_directive` (every directive of spec D-2 item 3), `csp_has_no_unsafe_eval_and_no_unsafe_inline_in_script_src`, `dangerous_disable_asset_csp_modification_absent`.
  - `release_config_enables_no_test_capability` (no capability file or identifier containing `test`).
  - `devtools_feature_is_off` (the `tauri` dependency in `src-tauri/Cargo.toml` does not list `devtools`).
  - A negative control: a helper that runs each rule on a deliberately bad JSON string (for example `"fs:default"` in permissions) and asserts the rule fails, so a rule that always passes is caught.
- [ ] **Step 2: Run** `cargo test -p purana-desktop --test config` — Expected: FAIL (crate and files missing).
- [ ] **Step 3: Implement** the skeleton: identifier `org.purana.app`, bundle targets `dmg`, `nsis`, `appimage` (as in the spike), window built from config for now (the Rust-built window with the navigation lock arrives in Plan 2), `build.rs` with an empty command list, `tauri` features empty (no `devtools`). `package.json` holds only `@tauri-apps/cli` scripts (`tauri`, `tauri:build`) and no `test` script, so root `pnpm test` ignores it.
- [ ] **Step 4: Run** `cargo test -p purana-desktop --test config` — Expected: PASS.
- [ ] **Step 5: Verify tauri behaviour that the spec marks "to verify".**
  - **Verify** (D-2 item 2): a capability file in `capabilities/` that is not named in `app.security.capabilities` is not applied. Add a temporary `capabilities/stray.json` granting an extra permission, build, and inspect the generated ACL in `target/**/acl-manifests.json` and `capabilities.json`. Remove the file. Record the result in the commit message. The config test already checks the list, so the check holds either way.
  - **Verify** (D-2 item 3): the CSP is injected without `unsafe-inline` in `script-src` (Tauri appends nonces or hashes; confirm none weakens the policy). A `<style>` hash for the editor is decided in a later plan.
  - **Verify** (D-12 item 1): the crate compiles under the workspace lints. If `unsafe_code = "forbid"` fails here, apply the fallback from Task 1 Step 2.
- [ ] **Step 6: Re-run the graph checks** from Task 3 against the real Tauri tree. Run `cargo deny check` — Expected: exit 0 (this may need the `Unicode-3.0`, `Zlib` and `target-lexicon` entries from the spike). Add `tauri` to `shell-api` temporarily and run `cargo deny check bans` — Expected: FAIL; remove it.
- [ ] **Step 7: Run** `cargo fmt --check` and `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: exit 0 each.
- [ ] **Step 8: Commit** `git commit -s -m "feat(desktop): Tauri skeleton with capability and CSP config test"`

---

### Task 5: CI jobs, `pnpm desktop:check`, and the no-Rust guarantee

Spec: D-12 (CI on all three OSes), D-10 (last bullet), G-7, G-10.

**Files:**
- Create: `.github/workflows/desktop-rust.yml`
- Modify: `package.json` (add `desktop:check`), `scripts/check-licenses.mjs` only if the new `apps/desktop/package.json` changes its output

**Interfaces:**
- Produces: root script `pnpm desktop:check` = `node scripts/desktop-check.mjs`, which runs, from `apps/desktop`, `cargo fmt --check`, `cargo clippy --workspace --all-targets --all-features -- -D warnings`, `cargo test --workspace`, `cargo deny check`, then `node scripts/check-allow-locations.mjs apps/desktop`, stopping at the first failure and printing its exit code. A workflow whose job matrix is `ubuntu-latest`, `macos-latest`, `windows-latest`.
- Consumes: Tasks 1 to 4.

- [ ] **Step 1: Write `scripts/desktop-check.mjs`** with a clear message and exit 1 if `cargo` is not found ("Rust is only needed for the desktop app; the other checks do not need it").
- [ ] **Step 2: Write the workflow.** Steps per OS: checkout, `dtolnay/rust-toolchain@stable` with `rustfmt, clippy`, `swatinem/rust-cache@v2` (as in `spike-shell.yml`), on Linux install the Tauri system packages (the same list `spike-shell.yml` uses), `cargo install cargo-deny --locked` (cache it), then the five commands as separate steps so each shows its own result. `cargo-deny` and the script run on Linux only, except that `cargo deny` also checks the Windows and macOS targets through the `[graph]` list.
- [ ] **Step 3: Verify G-10 on a clean checkout.** In a fresh clone of the branch on a machine path where `cargo` is not on `PATH` (run with `env PATH=/usr/bin:/bin:<node dir>`), run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`. Expected: each exit 0. **Verify:** `pnpm lint` does not try to lint `apps/desktop/target/` (add it to the ESLint ignores in `eslint.config.js` if it does).
- [ ] **Step 4: Run** `pnpm desktop:check` locally — Expected: exit 0.
- [ ] **Step 5: Open-point check.** The repo has a GitHub remote now. Push is the maintainer's step; the workflow's first run on all three OSes is recorded as evidence in the PR description, not assumed.
- [ ] **Step 6: Commit** `git commit -s -m "ci(desktop): Rust checks on macOS, Windows and Linux; pnpm desktop:check"`

---

## Part B: Confinement and change primitives (D-3, D-6)

All Part B code is in crate `world-fs`. Its public API is synchronous and Tauri-free.

### Task 6: Typed errors and path validation (lexical rules, Windows hardening)

Spec: D-3 (lexical checks), D-6 items 4 and 6, D-11 (codes). MUST 4. Spec §6.3 row 4.

**Files:**
- Create: `crates/world-fs/src/{error.rs,name.rs}`; Modify: `lib.rs`
- Test: unit tests in `name.rs` and `error.rs`

**Interfaces:**
- Produces:
  - `pub enum FsError { NotFound, OutsideWorld, UnportableName, ReservedPath, Io }` (`thiserror`, no field holds an absolute path; `NotFound` and `OutsideWorld` carry the world-relative `String` the caller passed). `FsError::code(&self) -> &'static str` returning `fs.not_found`, `fs.outside_world`, `fs.unportable_name`, `fs.reserved_path`, `io.other`. These strings are the contract with `shell-api` (Plan 2) and must not be renamed.
  - `pub fn validate_rel(rel: &str) -> Result<Vec<&str>, FsError>`: rejects absolute paths, `\`, NUL, empty path segments, `.` and `..` segments, and OS prefixes (`C:`), returns the segments (`outside_world` on failure). `pub fn validate_rel_allow_empty` for the world root itself.
  - `pub fn check_portable_name(segment: &str) -> Result<(), FsError>`: D-6 item 4 (`:`, trailing `.` or space, device names with or without an extension, `<>"|?*`, control characters), returning `unportable_name`.
  - `pub fn is_reserved_index_path(rel: &str) -> bool`: true for `.purana/index.sqlite` and its `-wal`, `-shm` and `-journal` files.
- Consumes: nothing.

- [ ] **Step 1: Write failing tests.** Table tests with named cases:
  - `validate_rel_rejects` over `["../x", "/etc/passwd", "a/../../x", "a\\b", "", "a//b", "./a", "a/\0b", "C:/x", "C:x"]`, each → `fs.outside_world`.
  - `validate_rel_accepts` for `"People/Maren Vos.md"`, `"Côte Brisée/Harbour.md"`, a name with CJK and a non-BMP character.
  - `portable_name_rejects` for `CON`, `con.md`, `Nul.txt`, `COM1`, `LPT9.x`, `notes.`, `notes `, `a:b`, `a:stream`, `x|y`, a name with U+0007; `portable_name_accepts` for `Maren Vos.md`, `CONSTANT.md`, `COM10.md`, `Console.md`.
  - `reserved_index_paths` for the four index names (and `.purana/index.sqlite/x`), and `.purana/journal/a.json` is not reserved.
  - `codes_are_stable`: asserts each variant's `code()`.
- [ ] **Step 2: Run** `cargo test -p world-fs` — Expected: FAIL.
- [ ] **Step 3: Verify the device-name rule.** **Verify** (D-6 item 4): whether the superscript-digit variants (`COM¹`, `COM²`, `COM³`, `LPT¹` to `LPT³`) are device names on current Windows. Check against Microsoft's published naming rules, and add them to the rejected list if documented. If the documentation is silent, reject them (fail closed) and list it in "Open points". Record the source in a code comment.
- [ ] **Step 4: Implement** the functions. Copy the lexical logic of the spike's `confine` (segment-by-segment `Path::components` check), but without any filesystem access.
- [ ] **Step 5: Run** `cargo test -p world-fs` — Expected: PASS. Then fmt and clippy — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): typed errors, path validation, Windows name hardening"`

---

### Task 7: `cap-std` adoption check and `WorldScope::open`

Spec: D-3 (choice C), Q-4 (answered: adopt if the licence passes cargo-deny and the contract suite passes on Windows, otherwise hardened no-follow opens), D-2 item 7 (refused roots). MUST 5 groundwork.

**Files:**
- Create: `crates/world-fs/src/scope.rs`; Modify: `Cargo.toml` (workspace and crate), `lib.rs`, `clippy.toml`
- Test: unit tests in `scope.rs`

**Interfaces:**
- Produces:
  - `pub struct WorldScope` holding the open root as a `cap_std::fs::Dir` plus the canonical root path (kept for refusal checks only, never returned in errors).
  - `WorldScope::open(root: &Path, refused: &[PathBuf]) -> Result<WorldScope, FsError>`: canonicalises the root, refuses (as `fs.outside_world`, caller maps to `world.root_refused`) a file-system root, the user's home folder itself, and any path in `refused` (the app config folder is passed in by the caller).
  - `WorldScope::root_dir(&self) -> &Dir` (crate-private).
- Consumes: `FsError` and `validate_rel` from Task 6.

- [ ] **Step 1: Verify the licence first.** **Verify** (D-3, Q-4): add `cap-std` and its direct dependencies (`cap-primitives`, `io-lifetimes`, `rustix`, `ambient-authority`, `fs-set-times`) and run `cargo deny check licenses`. Expected: PASS with the existing allowlist, or with one documented addition (for example `Apache-2.0 WITH LLVM-exception`, which is permissive and already used in the spike for `target-lexicon`). **If a licence is not AGPL-compatible, stop here.** Do not continue Part B with `cap-std`; the maintainer chooses the Q-4 fallback (hardened no-follow opens with re-verification after open, `O_NOFOLLOW` on Unix and `FILE_FLAG_OPEN_REPARSE_POINT` on Windows, to verify), and this plan is revised.
- [ ] **Step 2: Verify the resolution behaviour.** **Verify** (D-3): in a scratch test, confirm for the pinned `cap-std` version that (a) a symlink inside the directory pointing outside it is refused by `Dir::open`, (b) `..` is refused, (c) the Linux `openat2` `RESOLVE_BENEATH` path or the per-segment fallback is used (read the crate docs for the pinned version), (d) behaviour on Windows. Item (d) cannot be proven locally; it is proven by the Windows job in Task 5 running Tasks 8 to 12. Record the findings in a comment at the top of `scope.rs`.
- [ ] **Step 3: Write failing tests:** `open_refuses_filesystem_root`, `open_refuses_home_folder_itself` (home passed in by the test through a helper, not read from the environment, since `std::env::var` is disallowed), `open_refuses_listed_folder`, `open_accepts_a_subfolder_of_home`, `open_works_under_unicode_and_space_root` (root `My Worlds/Côte Brisée`), `open_missing_root_is_not_found`.
- [ ] **Step 4: Run** `cargo test -p world-fs scope::` — Expected: FAIL. **Step 5: Implement** `scope.rs`; add the `cap-std` method paths that open an ambient directory to `disallowed-methods` (allowed in `read.rs` only, or in `scope.rs` through the same allow-location list; add `scope.rs` to the script's list and to the spec follow-up, see "Open points"). **Step 6: Run** the tests, fmt, clippy, `cargo deny check` — Expected: all exit 0.
- [ ] **Step 7: Commit** `git commit -s -m "feat(world-fs): WorldScope over cap-std directory handle, refused roots"`

---

### Task 8: Confined read and stat, fail closed, reserved paths

Spec: D-3 (walk-up only on `NotFound`, reserved paths, case-exact stat), G-3, G-5. MUST 1. Spec §6.3 row 1.

**Files:**
- Create: `crates/world-fs/src/read.rs` (with the module-level allow from Task 2); Modify: `lib.rs`
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces: `pub struct FileInfo { pub path: String, pub size: u64, pub mtime_ms: i64 }`; `read(&WorldScope, rel: &str) -> Result<Vec<u8>, FsError>`; `stat(&WorldScope, rel: &str) -> Result<Option<FileInfo>, FsError>`; `link_count(&WorldScope, rel: &str) -> Result<u64, FsError>` (for core's `file.hard-linked` warning, Q-12). `read` and `stat` return `fs.reserved_path` for reserved index paths (Task 6). A raw read cap constant `MAX_READ_BYTES = 256 * 1024 * 1024` (D-8 item 3, Q-2) returning `io.other` with a code `ipc` mapping decided in Plan 2; here the function returns `FsError::Io` if exceeded.
- Consumes: `WorldScope`, `validate_rel`, `is_reserved_index_path`.

- [ ] **Step 1: Write failing tests** (all on a temp world):
  - `read_round_trips_bytes`, `stat_is_case_exact` (`People/Maren Vos.md` exists; `stat("People/maren vos.md")` → `None`, from the spike), `read_missing_is_not_found` (`fs.not_found` with the relative path), `stat_missing_is_none`.
  - **MUST 1:** `ancestor_not_a_directory_fails_closed` (a regular file `People` and `read("People/x.md")` → `fs.outside_world`, not `not_found`). `unreadable_ancestor_fails_closed` (Unix only: directory mode 000 → `fs.outside_world`; skipped on Windows with a comment).
  - `symlink_leaving_world_is_refused_for_read_and_stat` (`world/link -> outside`; spike Review Focus 2), `symlink_staying_inside_is_allowed`.
  - `reserved_paths_are_refused` for the four index names (D-3).
  - `link_count_reports_two_for_a_hard_link` (Unix and Windows where `std::fs::hard_link` works; skipped if the call fails).
  - `read_over_cap_fails` using a lowered cap through a test-only constructor argument.
- [ ] **Step 2: Run** `cargo test -p world-fs read::` — Expected: FAIL. **Step 3: Implement.** Resolve through the `Dir` handle; map `ErrorKind::NotFound` to `NotFound` only when the failing component is the last segment or a missing ancestor; every other error kind, including `NotADirectory` and `PermissionDenied`, maps to `OutsideWorld` (D-3). **Step 4: Run** tests, fmt, clippy — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "feat(world-fs): confined read and stat that fail closed"`

---

### Task 9: Confined `list` with UTF-16 order

Spec: D-8 item 5 (list order), Q-5 (answered: UTF-16), D-3, D-2 (dot-segments), D-6 item 4 (existing odd names). MUST 14. Spec §6.3 row 14.

**Files:**
- Modify: `crates/world-fs/src/read.rs`
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces: `list(&WorldScope, dir: &str) -> Result<Vec<FileInfo>, FsError>`: files only, recursive, paths world-relative POSIX, skips any dot-segment, does not follow a symlink that leaves the world (the entry is skipped, not an error), sorted by comparing `encode_utf16()` sequences. `pub fn utf16_cmp(a: &str, b: &str) -> Ordering`.
- Consumes: `FileInfo`, `WorldScope`.
- Contract note for Plan 2: the shared contract suite in `packages/core/test/contracts/` gets a test with a non-BMP name (D-8 item 5). That TypeScript change is in Plan 2 with the adapters; this task proves the Rust half with a fixed expected order.

- [ ] **Step 1: Write failing tests:** `list_skips_dot_segments` (`.purana/x`, `.obsidian/y`, `People/.hidden.md`), `list_skips_escaping_symlinks`, `list_is_recursive_posix_relative`, `list_order_is_utf16_not_utf8` (names `U+FF5E.md` ("～") and `U+1F30A.md` (a wave emoji, outside the BMP): UTF-16 order puts the emoji's surrogate pair (starts `D83C`) before `FF5E`; UTF-8 byte order puts it after. Assert the UTF-16 order, and that `utf16_cmp` disagrees with `str::cmp` for this pair, so the test cannot pass by accident), `list_works_under_unicode_and_space_root` (spike Review Focus 1), `list_of_missing_dir_is_not_found`, `list_includes_files_with_unportable_existing_names` (Unix: a file named `a:b.md` is listed; core reports `file.unportable-name`).
- [ ] **Step 2: Run** `cargo test -p world-fs read::list` — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "feat(world-fs): confined list in UTF-16 order"`

---

### Task 10: Atomic write with correct temp clean-up

Spec: D-6 items 1, 2, 4, 6; G-5. MUST 2 and the write half of MUST 5. Spec §6.3 rows 2 and 5.

**Files:**
- Create: `crates/world-fs/src/change.rs` (with the module-level allow); Modify: `lib.rs`, `Cargo.toml` (`getrandom`)
- Test: unit tests in `change.rs`

**Interfaces:**
- Produces: `write_atomic(&WorldScope, rel: &str, bytes: &[u8]) -> Result<(), FsError>`. Steps: validate path, `check_portable_name` on the last segment of a new name and on every segment of any directory it must create, refuse reserved paths, create `<dir>/.<name>.purana-tmp-<random>` with create-new semantics, write, `fsync` the file, rename over the target, `fsync` the directory except on Windows. A `Faults` hook (a private trait with a no-op default, enabled only under `#[cfg(test)]`) lets tests fail a chosen step: `Create`, `Write`, `FsyncFile`, `Rename`, `FsyncDir`.
- Consumes: `WorldScope`, `validate_rel`, `check_portable_name`, `is_reserved_index_path`.
- Rule: the temp file is removed only if this call created it. A failure at `Create` removes nothing.

- [ ] **Step 1: Write failing tests:**
  - `write_creates_and_replaces` (new file; then overwrite; contents match).
  - `no_temp_left_after_success` (spike test).
  - **MUST 2:** `existing_entry_with_temp_name_survives_failed_write` (pre-create the exact temp name using a fixed random source injected for the test; the write fails with `io.other`; the pre-existing entry is byte-identical). Review Focus 2.
  - `fault_at_each_step_leaves_old_or_new_and_no_foreign_temp` for each `Faults` step: the target holds either the old or the new bytes, and no `.purana-tmp-` entry made by this call remains. (G-5.)
  - `write_refuses_reserved_and_unportable_names` (`.purana/index.sqlite`, `Chapter 1.`, `NUL.md`, `a:b.md` → `fs.reserved_path` or `fs.unportable_name`).
  - `write_into_missing_parent_is_not_found` (creating folders is `mkdirp`, Task 11).
  - `write_through_escaping_symlink_is_refused` and `write_does_not_follow_a_symlink_target_entry` (the target name is a symlink to a file outside: the rename replaces the link, the outside file is unchanged).
  - **MUST 5 (hard links):** `write_over_hard_link_leaves_other_link_unchanged` (`a.md` and `b.md` linked; write `a.md`; `b.md` keeps old bytes).
- [ ] **Step 2: Run** `cargo test -p world-fs change::` — Expected: FAIL. **Step 3: Implement** (create the temp through the directory handle with create-new). **Step 4: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 5: Verify Windows behaviour in CI.** **Verify:** the hard-link and symlink tests run (or skip with a stated reason) on the Windows job from Task 5; "rename over an existing file" works through `cap-std` on Windows. If not, record the exact failure in "Open points".
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): atomic write with temp clean-up only after create"`

---

### Task 11: Rename, remove, mkdirp, and the check-then-use race

Spec: D-3 (openat-style resolution), D-6 items 3, 4, 6; G-5. MUST 5, MUST 4 (rename targets, mkdirp). Spec §6.3 rows 4 and 5.

**Files:**
- Modify: `crates/world-fs/src/change.rs`
- Test: unit tests in `change.rs`; new `crates/world-fs/tests/adversarial.rs`

**Interfaces:**
- Produces: `rename(&WorldScope, from: &str, to: &str) -> Result<(), FsError>` (source missing → `fs.not_found`; target name checked with `check_portable_name`; source name is not checked so a legacy name can be renamed away, D-6 item 4); `remove(&WorldScope, rel: &str) -> Result<(), FsError>` (unlinks the name only; missing → `fs.not_found`); `mkdirp(&WorldScope, rel: &str) -> Result<(), FsError>` (every segment checked with `check_portable_name`).
- Consumes: Task 10 primitives, Task 8 read functions.

- [ ] **Step 1: Write failing tests** in `change.rs`: `rename_moves_and_replaces_nothing_it_should_not`, `rename_missing_is_not_found`, `rename_target_must_be_portable`, `rename_away_from_unportable_existing_name_works` (Unix), `remove_missing_is_not_found`, `remove_unlinks_only_the_name_of_a_hard_link` (the other link keeps content), `mkdirp_creates_nested_and_is_idempotent`, `mkdirp_refuses_reserved_device_names`, `all_change_ops_refuse_reserved_index_paths`, `rename_remove_mkdirp_in_unicode_space_root`.
- [ ] **Step 2: Write the failing race test** `tests/adversarial.rs::directory_swapped_for_symlink_between_check_and_use` (Unix; MUST 5, Review Focus 1). A test-only `Faults` hook runs a callback after path validation and before the open: it replaces `People/` (a real directory) with a symlink to an outside directory. Assert that `write_atomic("People/Maren Vos.md", …)`, `read`, `rename` and `remove` either succeed inside the original directory handle or fail, and in every case no file appears, changes or is removed outside the world. Repeat the swap for the temp-file directory. On Windows the test is skipped with a comment, and the Windows contract run in Plan 2 covers the equivalent case; see "Open points".
- [ ] **Step 3: Run** `cargo test -p world-fs` — Expected: FAIL. **Step 4: Implement.** **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): rename, remove, mkdirp and symlink-swap protection"`

---

### Task 12: Proptest for confinement and the ADR 0002 adversarial cases

Spec: D-12 item 5, G-3, G-5, G-7. Supports MUSTs 1, 4, 5.

**Files:**
- Create: `crates/world-fs/tests/confinement_prop.rs`; Modify: `crates/world-fs/tests/adversarial.rs`, `Cargo.toml` (dev-dependency `proptest`)

**Interfaces:**
- Produces: property tests with these generators: arbitrary segment lists drawn from `..`, `.`, empty, NUL, `\`, `:`, `CON`, `nul.txt`, trailing `.` and space, Unicode look-alikes (fullwidth solidus `／`, fullwidth full stop `．`, U+2215 division slash), percent-encoded `%2e%2e`, plus ordinary names; and random trees with symlinks (inside, outside, chains, loops, dangling) built in a temp directory (Unix only).
- Consumes: all `world-fs` public functions.

- [ ] **Step 1: Write the failing properties.**
  - `resolve_or_error_never_escapes`: for each generated path, `read`, `stat`, `write_atomic`, `rename` (with a second generated path) and `remove` either return an error or touch only paths whose canonical form is under the canonical root (checked by listing the outside directory before and after: it is unchanged, and by checking that the operation's effect, if any, is visible inside the root).
  - `no_symlink_tree_escape` (Unix): in a random tree, no successful operation changes anything in a sentinel outside folder.
  - Fixed regression tests in `adversarial.rs` for each ADR 0002 "Other findings" case that is in this plan's reach (read the "Other findings" section of `docs/decisions/0002-desktop-shell.md` and add one test per listed filesystem case; the SQL cases belong to Tasks 14 and 15).
- [ ] **Step 2: Run** `cargo test -p world-fs --test confinement_prop` — Expected: FAIL first only if a seeded bug is present. To prove the property can fail, temporarily weaken `validate_rel` to accept `..`, run, expected FAIL with a shrunk counterexample, then revert.
- [ ] **Step 3: Run** the full `cargo test -p world-fs` with a fixed case count (256 cases, set in the test through `ProptestConfig`) — Expected: PASS. Keep the proptest regression file (`proptest-regressions/`) committed.
- [ ] **Step 4: Run** fmt and clippy — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "test(world-fs): proptest confinement and ADR 0002 regression cases"`

---

### Task 13: Export grants and staging

Spec: D-6 item 5, D-3 (export folders), G-3. MUST 3. Spec §6.3 row 3. Native folder picker and grant persistence are Plan 2; this task is the pure checks and the staging operations.

**Files:**
- Create: `crates/world-fs/src/export.rs`; Modify: `lib.rs`
- Test: unit tests in `export.rs`

**Interfaces:**
- Produces:
  - `pub fn check_export_target(world_root: &Path, target: &Path) -> Result<PathBuf, FsError>`: canonicalises the target; refuses (as a dedicated `FsError::ExportRefused` with code `export.grant_refused`) a target that does not exist, is not a directory, equals the world root, is inside it, or is an ancestor of it.
  - `pub struct ExportGrant` (a `cap_std` `Dir` for the granted folder) with `begin(&self) -> Result<Staging, FsError>`, `Staging::write(&mut self, rel: &str, bytes: &[u8])`, `Staging::commit(self, output_name: &str)` (renames the staging folder into place; the old output is kept until the rename succeeds), `Staging::abort(self)`. All paths inside a grant use `validate_rel` and `check_portable_name`.
  - `FsError::code()` gains `export.grant_refused` and `export.not_granted`.
- Consumes: Task 6 validation, Task 10 atomic write logic (shared helper inside `change.rs`, still the only writer: `export.rs` calls into `change.rs` and has no write calls of its own).

- [ ] **Step 1: Write failing tests (MUST 3):** `grant_refuses_root_ancestor_child_and_missing` (world root, its parent, a subfolder, a path that does not exist, a regular file), `grant_accepts_a_sibling_folder`, `staging_write_is_confined_to_the_grant` (`../x` and an escaping symlink refused), `commit_replaces_output_and_keeps_old_until_rename` (inject a failure at the rename: the old output is intact and the staging folder remains cleanable), `abort_removes_only_staging`, `half_written_export_is_never_visible_as_output` (write three files, fail on the fourth, abort: no output folder exists). Symlinked grant folders: `grant_refuses_a_symlink_that_resolves_into_the_world`.
- [ ] **Step 2: Run** `cargo test -p world-fs export::` — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS; run the Task 2 script and clippy to prove `export.rs` calls no disallowed method — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "feat(world-fs): export grant checks and staged export writes"`

---

## Part C: `index-db` with the authorizer (D-4, D-5)

All Part C code is in crate `index-db`. SQLite comes from `rusqlite` 0.43.0 with `bundled` (SQLite 3.54.1).

### Task 14: Fixed open targets, one writer, hardened connection setup

Spec: D-4, D-5 items 1, 2, 3 (limits and flags) and 7. G-4. MUST 8 (part). Spec §6.3 row 8.

**Files:**
- Create: `crates/index-db/src/{error.rs,open.rs,lib.rs}` (`open.rs` has the module-level allow); Modify: `Cargo.toml`
- Test: unit tests in `open.rs`

**Interfaces:**
- Produces:
  - `pub enum DbError { WriterBusy, Denied, QueryTimeout, IntegerOutOfRange, UnknownHandle, Sql(String), Io(String) }` with `code()` returning `db.writer_busy`, `db.denied`, `db.query_timeout`, `db.integer_out_of_range`, `db.unknown_handle`, `db.sql`, `io.other`. The first five are the spec's D-11 list; `db.sql` for a plain SQL error is an addition, see "Open points".
  - `pub struct IndexDb` (one per world session) with `open_index(&self, index_path: &Path, mode: Mode) -> Result<HandleId, DbError>`, `open_memory(&self) -> Result<HandleId, DbError>`, `close(&self, HandleId)`, `close_all(&self)`. `Mode` is `ReadWrite` or `ReadOnly`. `HandleId` is a `u32`.
  - There is no function that takes an arbitrary database path: `open_index` takes the path of `<world>/.purana/index.sqlite` only from the caller `shell-api` builds in Plan 2. The crate's tests prove it refuses any other file name (see the test list).
- Consumes: `FsError` is not used here; the crate is independent of `world-fs`.
- Setup applied to every connection: `SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_DBCONFIG_DEFENSIVE` on, `PRAGMA trusted_schema = OFF`, WAL for a read-write file handle, `SQLITE_OPEN_READ_ONLY` plus `query_only = ON` for read-only handles, `SQLITE_OPEN_NO_MUTEX`.

- [ ] **Step 1: Write failing tests:**
  - `open_index_refuses_other_file_names` (a path ending `other.sqlite`, or a directory named `index.sqlite`) → `db.denied`.
  - `second_readwrite_open_is_writer_busy`; after `close` the next read-write open succeeds; `readonly_opens_can_coexist_with_the_writer`.
  - `memory_handles_are_independent_and_not_counted_as_the_writer`.
  - `readwrite_file_uses_wal` (`PRAGMA journal_mode` through a read; the PRAGMA is allowed by the allowlist built in Task 15, so for this task the test reads it through `Connection` internals in the test module only).
  - `readonly_open_of_missing_file_fails_and_does_not_create_it`.
  - `attached_limit_is_zero_and_defensive_is_on` (query `sqlite3_limit` and `sqlite3_db_config` through the test module).
  - **Review Focus 5:** `tampered_schema_is_not_executed` (create an index file whose schema holds a view that calls a function; open it read-write and read-only under `trusted_schema = OFF`; selecting from the view fails with `db.denied` or `db.sql`, and the function does not run).
  - `fts5_unicode61_and_trigram`, `json1` (ported from the spike's `db.rs` tests: MATCH `cafe` finds `Café harbour`; trigram MATCH `見の港` finds `潮見の港町`).
- [ ] **Step 2: Run** `cargo test -p index-db` — Expected: FAIL. **Step 3: Implement** (port the handle table, `Arc<Handle>`, `InterruptHandle` and `closing` flag from the spike's `db.rs`). **Step 4: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 5: Verify the engine pin.** **Verify** (D-4): `SELECT sqlite_version()` returns `3.54.1` with `rusqlite` 0.43.0 `bundled`. If it does not, the plan's version statement and ADR 0003 are updated to the real one. Also verify the build needs only the platform C compiler (a clean `cargo build -p index-db` on a machine with Xcode tools, no extra packages).
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): fixed open targets, single writer, hardened setup"`

---

### Task 15: The authorizer and its denial matrix

Spec: D-5 items 3 and 4, G-4. MUST 8. Spec §6.3 row 8. Review Focus 4.

**Files:**
- Create: `crates/index-db/src/authorizer.rs`; Modify: `open.rs` (install the authorizer on every handle), `lib.rs`
- Test: `crates/index-db/tests/authorizer.rs`

**Interfaces:**
- Produces:
  - `pub const ALLOWED_PRAGMAS: &[&str]` and `pub const ALLOWED_FUNCTIONS: &[&str]`, each entry with a comment naming where core uses it.
  - `pub fn install(conn: &Connection, mode: Mode) -> rusqlite::Result<()>`: the authorizer denies `SQLITE_ATTACH`, `SQLITE_DETACH`, every `SQLITE_PRAGMA` not in `ALLOWED_PRAGMAS`, every `SQLITE_FUNCTION` not in `ALLOWED_FUNCTIONS` (including `load_extension`), and, on a read-only handle, every write action (insert, update, delete, create, drop, alter, and transaction control other than read) as a second layer. A denied statement surfaces as `DbError::Denied` (`db.denied`).
  - A statement pre-check `fn rejects_vacuum(sql: &str) -> bool`, used only if the verification in Step 1 shows the authorizer cannot see `VACUUM INTO`.
- Consumes: Task 14 handles.

- [ ] **Step 1: Verify the `VACUUM INTO` action.** **Verify** (D-5 item 3): with a throwaway test, run `VACUUM INTO '/tmp/…'` on a read-write handle with an authorizer that logs every action, and record which action codes it raises (if any). Write the result in a comment in `authorizer.rs`. If no action covers it, `rejects_vacuum` stays and runs before `prepare` (a statement whose first keyword, after leading whitespace and comments, is `VACUUM`). If the authorizer does cover it, the pre-check is not added.
- [ ] **Step 2: Build the allowlists from facts.** **Verify:** list the PRAGMAs and SQL functions that `packages/core/src/index/` and `packages/adapter-node/src/database.ts` actually use (a search of the SQL text there; today `adapter-node` runs `PRAGMA journal_mode=WAL`, and FTS5 and JSON1 functions are in the index schema). `ALLOWED_PRAGMAS` and `ALLOWED_FUNCTIONS` contain exactly those, plus the SQLite built-ins the schema needs (`json_extract`, `count`, `lower`, and so on, taken from that search, not from memory). Any entry added later needs a test and a reason.
- [ ] **Step 3: Write the failing denial matrix** in `tests/authorizer.rs`. A table of statements run on three handle kinds (read-write file, read-only file, in-memory), each case named. For every case on every kind, the call returns `db.denied` and has no effect (checked by a follow-up read; for `VACUUM INTO` and `ATTACH`, the target file does not exist afterwards):
  - `ATTACH DATABASE 'x.sqlite' AS a`, `ATTACH ':memory:' AS a`, `DETACH DATABASE a`.
  - `VACUUM INTO 'out.sqlite'`, `VACUUM`, `vacuum into 'out.sqlite'` (case), `/* c */ VACUUM INTO 'out.sqlite'` (leading comment), and `VACUUM INTO` after a leading `;` or newline.
  - `SELECT load_extension('x')`, `SELECT load_extension('x','y')`.
  - A PRAGMA not on the allowlist: `PRAGMA writable_schema = ON`, `PRAGMA query_only = OFF` (read-only handles must not be able to switch the layer off), `PRAGMA journal_mode = DELETE` on a read-write handle, `PRAGMA trusted_schema = ON`, `PRAGMA database_list`, `PRAGMA mmap_size = 1`.
  - A function not on the allowlist: `SELECT readfile('x')`, `SELECT writefile('x', 'y')`, `SELECT fts3_tokenizer('x')`.
  - Read-only handles only: `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE`, `INSERT … RETURNING 1` (the spike case), and `BEGIN IMMEDIATE`.
  - Positive controls, so the authorizer is not simply denying everything: on all three handle kinds `SELECT 1`, `SELECT json_extract('{"a":2}','$.a')`, an FTS5 `MATCH` query and every PRAGMA in `ALLOWED_PRAGMAS` succeed; a read-write handle can `INSERT` and `CREATE TABLE`.
- [ ] **Step 4: Run** `cargo test -p index-db --test authorizer` — Expected: FAIL.
- [ ] **Step 5: Implement** `authorizer.rs` and install it in `open.rs` before the handle is stored (so no handle ever exists without it; add a test `no_handle_is_created_without_an_authorizer` that fails the open if installing fails).
- [ ] **Step 6: Run** the matrix — Expected: PASS for every row on every kind. Run `cargo test -p index-db` — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 7: Commit** `git commit -s -m "feat(index-db): SQL authorizer with denial matrix on every handle kind"`

---

### Task 16: Query limits, integer policy, atomic `run_many`, interrupt and close

Spec: D-5 items 5 and 6, D-4 (interrupt), Q-6 (answered: error), G-4. MUST 13 and the rest of D-5. Spec §6.3 row 13.

**Files:**
- Create: `crates/index-db/src/query.rs`; Modify: `lib.rs`
- Test: unit tests in `query.rs`

**Interfaces:**
- Produces, as methods on `IndexDb` taking a `HandleId`:
  - `exec(h, sql) -> Result<(), DbError>`, `begin(h)`, `commit(h)`, `rollback(h)`.
  - `run(h, sql, params: &[serde_json::Value]) -> Result<u64, DbError>`.
  - `run_many(h, sql, rows: &[Vec<serde_json::Value>]) -> Result<u64, DbError>`: one savepoint, all-or-nothing, returns summed changes.
  - `all(h, sql, params, timeout_ms: Option<u64>, max_rows: Option<usize>, max_bytes: Option<usize>) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, DbError>`: `max_rows` caps rows; `max_bytes` caps the serialised result (default 1 MB for query blocks, M1 §12.3); `timeout_ms` calls the handle's `InterruptHandle` and returns `db.query_timeout`, and the handle stays usable.
  - Value mapping: null, integer, real, text. An integer outside ±(2^53 − 1) in a result returns `db.integer_out_of_range` instead of a rounded number. A blob returns `db.sql` with a clear message (the index stores none).
  - `close(h)` interrupts a running query and waits for it; `close_all` does this for every handle.
- Consumes: Task 14 handles and Task 15 authorizer (every statement runs under it).
- Contract for Plan 2: these method names and signatures are what `shell-api` wraps for the `db_*` commands. They are named to match the spike's `db_*` commands so `adapter-host` changes stay small.

- [ ] **Step 1: Write failing tests** (ported from the spike, plus new):
  - `run_many_is_atomic` (UNIQUE violation on row 2: error, count 0), `run_many_sums_changes` (1000 rows), `rollback_discards`, `commit_keeps`, `run_many_inside_a_transaction_nests`.
  - `timeout_interrupts_runaway_query` (recursive CTE, `timeout_ms` 500 → `db.query_timeout` within 1.5 s; then `SELECT 1` works), `max_rows_caps_results` (5000-row CTE, cap 1000 → 1000), `max_bytes_caps_results`.
  - `close_during_query_returns_promptly` (spike Review Focus 4: a runaway query on a thread; `close` interrupts it; both return within 2 s), `close_all_closes_every_handle`, `calls_after_close_are_unknown_handle`.
  - **MUST 13:** `integer_above_2_pow_53_is_an_error` (`SELECT 9007199254740993` → `db.integer_out_of_range`), `integer_at_the_limit_is_returned` (`9007199254740991` → exact), `negative_limit_is_an_error`, `bound_parameter_above_the_limit_is_an_error` (JSON numbers cannot carry it, so test through a text value that stays text).
  - `calls_on_one_handle_are_serialised` (two threads; no interleaving of a `begin … commit` pair).
  - `readonly_handle_still_runs_all_with_limits` (the limits apply to read-only handles too).
- [ ] **Step 2: Run** `cargo test -p index-db query::` — Expected: FAIL. **Step 3: Implement** (port the spike's value mapping, `run_many` savepoint, interrupt loop). **Step 4: Run** `cargo test -p index-db` — Expected: PASS; fmt, clippy, `cargo deny check` exit 0.
- [ ] **Step 5: Run the whole set** from the repo root: `pnpm desktop:check` — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(index-db): limits, integer policy, atomic run_many, interrupt and close"`

---

## Spec decision and MUST coverage

| Spec item | Where in this plan |
|---|---|
| D-3 (confinement, `cap-std`, fail closed, reserved paths) | Tasks 6, 7, 8, 11, 12 |
| D-4 (rusqlite bundled; ADR 0003 is recorded; the two-engine rule is later) | Task 14 (engine pin verified) |
| D-5 items 1 to 7 | Tasks 14, 15, 16 (item 7, `db_reset_index`, is a `shell-api` command in Plan 2) |
| D-6 items 1 to 6 | Tasks 6, 10, 11, 13 |
| D-8 item 5 (list order) | Task 9 (Rust half; contract suite in Plan 2) |
| D-10 (layout, dependency rules) | Tasks 1, 3, 4 |
| D-11 (error codes) | Tasks 6, 14 (the enums and codes; generation in Plan 2) |
| D-12 items 1 to 6 | Tasks 1, 2, 3, 4, 5, 12 |
| D-15 groundwork | Task 4 (no test capability in the release config) |
| G-2 (config test) | Task 4 |
| G-3, G-4, G-5, G-7, G-10 | Tasks 4 to 16 and Task 5 |

| MUST | Status after this plan |
|---|---|
| 1 Walk-up only on `NotFound` | Task 8 |
| 2 Temp clean-up after create | Task 10 |
| 3 Export grants | Task 13 |
| 4 Windows path hardening | Tasks 6, 10, 11 (contract suite on Windows in Plan 2) |
| 5 Check-then-use races | Tasks 7, 10, 11, 12 (Unix race test; Windows case in Plan 2) |
| 6 Asset scheme | Plan 2 (uses `WorldScope`) |
| 7 Spike-only commands absent | Plan 2 (D-15 feature and ACL check; Task 4 keeps the config clean) |
| 8 SQL authorizer | Tasks 14, 15 |
| 9 Bounded IPC payloads | Plan 2 |
| 10 Chunked `randomBytes` | Plan 2 |
| 11 Watcher rescan | Plan 2 |
| 12 Navigation lock | Plan 2 |
| 13 Integers above 2^53 | Task 16 |
| 14 UTF-16 list order | Task 9 (Rust half), Plan 2 (contract) |

## Next plan

**Plan 2: Watcher, IPC and bindings** (not written yet; it is written after this plan lands, against the real crates). It will cover the five items the spec lists after this plan's scope:

- **Watcher (D-7).** Port the spike's `watch.rs` into the `watch` crate with the three changes: `rescan` events on any directory create, remove or rename, an existence and regular-file check before `add` and `change`, and `{ type: "rescan", path: "" }` on overflow or error. Add the 200-file burst test and a folder move-in and move-out test, and the `FsEvent` `rescan` interface change in `packages/core` with its contract test.
- **`shell-api` and the Tauri commands (D-2, D-5, D-6, D-8, D-15).** Session state (the lifecycle diagram in spec §4), `world_pick` and `world_reopen` with native dialogs, export grant persistence, `open_external` with confirmation, the `purana-asset://` scheme (MUST 6), the navigation lock and the Rust-handled drag and drop, `db_reset_index`, payload caps (MUST 9), the `contract-run` Cargo feature and the release-build ACL check (MUST 7). Every command is added through the Task 4 contract.
- **Bindings and `adapter-host` (D-8, D-11).** `ts-rs` generation into `packages/adapter-host/src/generated/shell.ts`, the regenerate-and-diff check, the command table / `build.rs` / capability parity test, `packages/adapter-host` (transport, `FileStore`, `Watcher`, `Database`, chunked `runMany`, buffered `entries`, chunked `randomBytes` for MUST 10), error mapping by code, and the in-app contract run on all three OSes.

## Open points for the maintainer

1. **Task count.** This plan has 16 tasks. The spec's items 1 to 3 are covered in full here; items 4 and 5 are in "Next plan". If a smaller first plan is preferred, Part C (Tasks 14 to 16) can move to Plan 2 without affecting Parts A and B.
2. **`db.sql` code.** D-11's error list has no code for an ordinary SQL error (a syntax error, a constraint failure). Task 14 adds `db.sql`. Please confirm, or name the code to use.
3. **Allow-location list.** D-12 item 2 lists four modules allowed to use disallowed methods. `cap-std` needs the same treatment when it opens the ambient world root, which Task 7 places in `scope.rs`. This plan adds `world-fs/src/scope.rs` to the list. Alternative: open the root inside `read.rs`. Please confirm the first.
4. **`FsError::ExportRefused` and `export.not_granted` codes.** D-11 lists `export.not_granted` and `export.grant_refused` but not which crate defines them. Task 13 puts them in `world-fs`. `shell-api` can re-map them in Plan 2.
5. **Windows symlink and race coverage.** The symlink-swap test (MUST 5) runs on Unix only. Windows reparse-point behaviour through `cap-std` is verified by the Windows CI job (Tasks 7 and 10) and by the Plan 2 contract run, not by a dedicated Windows race test. If a Windows race test is wanted, it needs a separate decision on how to inject the swap.
6. **Superscript-digit device names (D-6 item 4).** The spec marks these "to verify". Task 6 rejects them if Microsoft's documentation lists them, and rejects them anyway if it is silent (fail closed). Please confirm that rule.
7. **`rust-toolchain.toml` pin.** The spec does not say whether to pin a Rust version. Task 1 pins the `stable` channel with `rustfmt` and `clippy`, not a fixed version, which matches the spike's workflow. A fixed version would make CI more repeatable and need a manual bump. Please choose.
8. **`apps/desktop/package.json` in the pnpm workspace.** `pnpm-workspace.yaml` already includes `apps/*`, so the new `package.json` (Task 4) joins the workspace and `pnpm-lock.yaml` changes. Task 5 checks that this does not break `pnpm install --frozen-lockfile` or the licence check. If it does, the fallback is to leave `apps/desktop` out of the workspace and run the Tauri CLI through `pnpm dlx`.
9. **Spike clean-up.** The spike code (`spikes/tauri-shell/`) is left in place. When it should be deleted (after Plan 2, or when the contract run no longer needs it as a reference) is not set by the spec.
10. **Q-9 and Q-14.** The minimum OS floors are "to verify after the platform runs", and the Windows and Linux measurement runs do not block plan work. Neither blocks this plan; the Windows and Linux jobs in Task 5 are the first Rust runs on those systems.
