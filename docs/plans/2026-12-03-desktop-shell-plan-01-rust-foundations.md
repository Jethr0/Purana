# Desktop Shell Plan 1: Rust Foundations (workspace, checks, confined file layer)

> Steps use checkbox (`- [ ]`) syntax for tracking.

- **Status:** Draft for approval. No code is written before the maintainer approves this plan.

**Goal:** A Cargo workspace under `apps/desktop` with the deterministic Rust checks switched on, and a confined, atomic file layer (`world-fs`) proven by tests. Neither needs a running Tauri app. The TypeScript workspace keeps installing and testing without a Rust toolchain.

**Architecture:** `apps/desktop` holds a Cargo workspace of four library crates (`world-fs`, `index-db`, `watch`, `shell-api`) and the Tauri crate `purana-desktop`. This plan builds the workspace, the checks, a minimal `purana-desktop` that exists to be checked (no commands yet), and `world-fs`. `index-db` is created here as an empty crate and filled by Plan 2. `watch` and `shell-api` stay empty until Plan 3. Each library crate returns its own typed error with a stable dotted code, so `shell-api` can map codes later without the lower crates depending on it.

**Tech Stack:** Rust stable (edition 2024, as in the spike), `cap-std` and `cap-fs-ext`, `proptest`, `tempfile`, `getrandom`, `thiserror`, `serde` and `serde_json`, `tauri` 2 (skeleton only), `cargo-deny`, GitHub Actions on macOS, Windows and Linux. TypeScript tooling is unchanged.

**Spec:** `docs/specs/2026-12-03-tauri-desktop-shell-design.md` (decisions as D-n, goals as G-n, open questions as Q-n, ADR 0002 MUSTs as "MUST n" from its section 6.3). Background: `docs/decisions/0002-desktop-shell.md` ("Other findings" and the MUSTs list), `docs/plans/2026-11-20-tauri-shell-spike.md`.

## Scope and plan series

The spec's work is split into three plans. Each ends in working, tested software.

| # | Plan | Delivers | Needs |
|---|---|---|---|
| **1** | **Rust foundations (this plan)** | workspace and Rust checks (D-10, D-12, D-15 groundwork), confinement and change primitives (D-3, D-6) | spec approved |
| 2 | `index-db` ([plan 2](2026-12-03-desktop-shell-plan-02-index-db.md)) | hardened SQLite layer with the authorizer (D-4, D-5) | Part A of this plan (Tasks 1 to 5) |
| 3 | Shell (outline in plan 2, "Next plans") | watcher, `shell-api`, commands, asset scheme, navigation lock, drag and drop, bindings, `adapter-host`, three-OS contract run | 1 and 2 |

Plan 2 does not depend on Part B of this plan.

Later plans (not in this series yet): the memory work (D-13), end-to-end tests (D-14) and the follow-up edits to other documents (spec section 6.2).

**Dependencies on work outside this plan.** ADR 0003 (open PR) and the D-9 adapter-node change (open PR) are not on `develop` yet. Part A and Part B do not need them. Plan 2 and Plan 3 compare behaviour with `adapter-node` and cite ADR 0003, so they start after both are merged.

## Global Constraints

- Every new `.rs`, `.mjs`, `.toml` and `.yml` file starts with an SPDX line (`// SPDX-License-Identifier: AGPL-3.0-or-later`, or `#` in TOML and YAML). Every commit uses `git commit -s`. Synthetic content only; the sample world is *The Shattered Coast*.
- Dependency rules (D-10): `world-fs`, `index-db` and `watch` do not depend on `tauri` or on `shell-api`. `shell-api` does not depend on `tauri`. Only `purana-desktop` does.
- No logic in `purana-desktop` command wrappers (none exist in this plan).
- World writes happen only in `world-fs/src/change.rs`. Reads of the world happen only in `world-fs/src/read.rs`. The only ambient directory open is in `world-fs/src/scope.rs` (D-12 item 2; see open point 3).
- All paths that cross a crate API are world-relative POSIX strings (`People/Maren Vos.md`). Error values and messages never hold an absolute path outside the world (D-11).
- `fs.not_found` is the only error that means "missing". Any other failure on the way to a path fails closed (D-3, MUST 1).
- New dependencies must pass `cargo deny check` on the AGPL-3.0-or-later allowlist (D-12 item 3). A dependency whose licence is not on the list is not added; the task stops and the maintainer decides.
- The TypeScript workspace must install, lint, typecheck and test with no Rust toolchain (G-10). The root `pnpm` scripts never call `cargo`.
- "To verify" items in the spec, and any "check" or "may" in this plan, are verification steps marked **Verify**. If a verification contradicts a spec decision, work stops and the finding goes back as a spec change.
- Cargo commands run from `apps/desktop` unless a step says otherwise. Shell commands that need Rust run with `export PATH="$HOME/.cargo/bin:$PATH";`.

## Review Focus

1. **A directory swapped for a symlink between check and use.** Must not redirect a read or write outside the world. Test in Task 11.
2. **A pre-existing entry that has the temp file's name.** A failed write must not delete it. Test in Task 10.
3. **An unreadable or non-directory ancestor.** Must give `fs.outside_world`, not a walk up to a readable parent. Test in Task 8.
4. **Aliases of the reserved index files:** case variants, Windows stream and short-name forms, symlink and hard-link aliases. Test in Tasks 6 and 8.
5. **Names with characters outside the Basic Multilingual Plane** in `list` order. Test in Task 9.
6. **Lint rules that the plan's own tests would trip.** The allow-location rule must permit test fixtures and nothing else. Test in Task 2.

---

## File Structure

```
.github/workflows/desktop-rust.yml          Rust jobs on macOS, Windows, Linux (Task 5)
package.json                                + "desktop:check" script (Task 5)
pnpm-lock.yaml                              changes when apps/desktop/package.json joins (Task 4)
scripts/check-licenses.mjs                  filter gains ./apps/* (Task 5)
scripts/check-allow-locations.mjs           fails if disallowed_methods is allowed elsewhere (Task 2)
scripts/check-allow-locations.node-test.mjs test for the script, run by node --test (Task 2)
scripts/desktop-check.mjs                   runs the Rust checks in order (Task 5)
apps/desktop/
  rust-toolchain.toml                       pins the stable channel and components
  Cargo.toml                                workspace members, [workspace.package], [workspace.lints], shared versions
  Cargo.lock                                committed
  clippy.toml                               disallowed-methods with reasons, allow-*-in-tests
  deny.toml                                 licences, bans, advisories (with ignores), sources
  package.json                              tauri CLI scripts only; not part of `pnpm test` (Task 4)
  src-tauri/                                crate purana-desktop (skeleton)
    Cargo.toml, build.rs, tauri.conf.json, capabilities/main.json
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
| `fs_cmds.rs` (`write_atomic`, `list`, `stat`) | **Rewritten** into `read.rs` and `change.rs`. The case-exact `stat`, the world-relative POSIX output, `mtime_ms` as `f64` and the directory fsync rule are kept as behaviour. | Temp clean-up on any failure (MUST 2), no hard-link handling, no Windows hardening, byte-order list (MUST 14). |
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
- Unsafe code rule: the workspace table sets `unsafe_code = "deny"`, and each library crate's `lib.rs` has `#![forbid(unsafe_code)]`. `purana-desktop` inherits `deny` (a `forbid` in the workspace table cannot be relaxed per crate, so this is the only workable form).

- [ ] **Step 1: Create the workspace.** `rust-toolchain.toml` pins `channel = "stable"` with components `rustfmt` and `clippy`. `Cargo.toml`: `resolver = "3"`, then `[workspace.package]` as above. Copy the `[workspace.lints.clippy]` table from spec D-12 item 1 and the `unsafe_code` rule above. Each library crate has a one-line `lib.rs` with the SPDX header and `#![forbid(unsafe_code)]`. `clippy.toml` sets `allow-unwrap-in-tests = true`, `allow-expect-in-tests = true`, `allow-panic-in-tests = true`.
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
- Create (for the proof only): placeholder files `crates/world-fs/src/{change.rs,read.rs,scope.rs}`, each with the module-level allow and a one-line comment

**Interfaces:**
- Produces:
  - `disallowed-methods` entries, each with a `reason`, for these groups:
    - std writes (the spec D-12 item 2 list, plus `std::os::unix::fs::symlink`, `std::os::windows::fs::symlink_file` and `symlink_dir`);
    - std reads: `std::fs::read`, `read_to_string`, `read_dir`, `read_link`, `canonicalize`, `metadata`, `symlink_metadata`, `std::fs::File::open`, `std::fs::OpenOptions::open`, and the `std::path::Path` methods `exists`, `try_exists`, `metadata`, `symlink_metadata`, `canonicalize`, `read_dir`, `read_link`, `is_dir`, `is_file`, `is_symlink`;
    - `cap_std::fs::Dir` write methods: `write`, `open_with`, `rename`, `remove_file`, `remove_dir`, `remove_dir_all`, `create_dir`, `create_dir_all`, `hard_link`, `symlink`, `copy`, and the `cap_fs_ext` symlink helpers. Allowed in `change.rs` only;
    - `cap_std::fs::Dir::open_ambient_dir`: allowed in `scope.rs` only;
    - `rusqlite::Connection` opens, `std::process::Command::new`, `std::env::var` and `var_os`.
  - `scripts/check-allow-locations.mjs <root>`: prints each place under `<root>` that weakens `clippy::disallowed_methods`, and exits 1 for any that is not permitted. What counts as weakening:
    - `#[allow]`, `#![allow]`, `#[expect]` or `#![expect]` naming `clippy::disallowed_methods`, `clippy::style` or `clippy::all`;
    - the same inside `#[cfg_attr(...)]`;
    - a `[lints.clippy]` or `[workspace.lints.clippy]` entry in any `Cargo.toml` that sets `disallowed_methods`, `style` or `all` below `deny`, or a crate `Cargo.toml` with its own `[lints]` table instead of `workspace = true`.
  - Permitted places: `world-fs/src/change.rs`, `world-fs/src/read.rs`, `world-fs/src/scope.rs`, `index-db/src/open.rs` (Plan 2), the config-store module (path added by Plan 3), code under a `tests/` folder, and code after a top-level `#[cfg(test)]` line in the same file (test modules). The test-code rule is what lets fixtures call `std::fs::write`, `create_dir_all`, `hard_link` and `symlink`. Clippy has no "allow in tests" option for this lint, so the script carries it.
- Consumes: workspace from Task 1.

- [ ] **Step 1: Write the failing test** `check-allow-locations.node-test.mjs` (Node test runner, run with `node --test scripts/check-allow-locations.node-test.mjs`; the name does not match the pattern vitest collects, so `pnpm test` is unaffected): a temp tree where `crates/world-fs/src/change.rs` has the allow exits 0; the same attribute in `crates/world-fs/src/other.rs` exits 1 and names that file; `#[expect(clippy::disallowed_methods, reason = "...")]` anywhere else exits 1; so do `#[allow(clippy::style)]`, `#![allow(clippy::all)]`, `#[cfg_attr(test, allow(clippy::disallowed_methods))]` outside test code, and a crate `Cargo.toml` that overrides `[lints.clippy]`. An allow after `#[cfg(test)]` in `other.rs`, and one in `crates/world-fs/tests/x.rs`, exit 0. Run the command — Expected: FAIL (script missing).
- [ ] **Step 2: Implement** the script, then rerun — Expected: PASS.
- [ ] **Step 3: Write the failing lint proofs.** Add `crates/world-fs/src/other.rs` (declared from `lib.rs`) that calls `std::fs::write`; run `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: FAIL (`clippy::disallowed_methods`, message quotes the reason). Add one canary per `clippy.toml` entry group the same way: a `std::fs` read, a `Path::exists`, a `cap_std::fs::Dir::write`, `Dir::open_ambient_dir`, `std::env::var`, `std::process::Command::new`. Each canary lives in the crate where its path resolves (see Step 5). Remove all canaries.
- [ ] **Step 4: Add the allow** (`#![allow(clippy::disallowed_methods)]` after the SPDX line) to the three placeholder modules, then run the clippy command — Expected: exit 0. Run `node scripts/check-allow-locations.mjs apps/desktop` — Expected: exit 0.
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
- [ ] **Step 4: Set `[advisories]`** to fail on RustSec advisories and yanked crates (`yanked = "deny"`), with an `ignore` list in which every entry has a one-line reason and the dependency path that brings it in. `[sources]` allows crates.io only (`unknown-registry = "deny"`, `unknown-git = "deny"`). Known entry: RUSTSEC-2026-0594 (`cookie` 0.18.2, reached through Tauri) fails the advisories check on a copy of the spike (verified 2026-12-03), so it needs a reason or an upgrade. The policy for ignores is open point 8.
- [ ] **Step 5: Run** `cargo deny check` — Expected: exit 0, after Task 4 adds the Tauri tree (before that, run it and expect exit 0 on the library crates only). If the advisory database cannot be fetched in the environment, the run is reported as a gap, not a pass.
- [ ] **Step 6: Commit** `git commit -s -m "chore(desktop): cargo-deny licences, bans, advisories, sources"`

---

### Task 4: `purana-desktop` skeleton and the capability and CSP config test

Spec: D-2 items 1 to 4 and 9, D-12 item 4, D-15 (release config enables no test capability). G-2, G-7. MUST 7 groundwork.

**Files:**
- Create: `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json,capabilities/main.json,src/main.rs,src/lib.rs,tests/config.rs}`, `apps/desktop/package.json`
- Modify: `apps/desktop/Cargo.toml` (add `src-tauri` as a member), `pnpm-lock.yaml` (changes when the new package joins the workspace)

**Interfaces:**
- Produces: crate `purana-desktop` that builds a Tauri app with **no commands** and one window labelled `main`. `capabilities/main.json` names window `main` and lists only `core:event:allow-listen` and `core:event:allow-unlisten`. `tauri.conf.json` has `app.withGlobalTauri = false`, `app.security.capabilities = ["main"]`, `app.windows[0].dragDropEnabled = false`, and the D-2 item 3 CSP. `tests/config.rs` exposes `fn forbidden_prefixes() -> &'static [&'static str]` (`fs:`, `shell:`, `http:`, `sql:`, `dialog:`, `opener:`, `process:`, `updater:`, `clipboard-manager:`, `core:default`).
- Consumes: Task 1 workspace, Task 3 `deny.toml`.
- Contract for Plan 3: later tasks add commands only by adding a name to `build.rs`, a permission `allow-<name>` to `capabilities/main.json`, and a wrapper. The command name maps to the permission by replacing `_` with `-` (`fs_list` becomes `allow-fs-list`). The config test accepts `allow-<name>` only when the matching `<name>` appears in the `build.rs` list (parsed by the test).
- Generated ACL files land in `src-tauri/gen/schemas/`; that folder is ignored by git (Task 1).

- [ ] **Step 1: Write the failing config test** `tests/config.rs` (parses the JSON with `serde_json`; reads `build.rs` as text for the command list). One `#[test]` per rule, each named after the rule:
  - `capability_permissions_are_own_commands_or_event_listen` (every entry is `allow-<command from build.rs>` with `_` mapped to `-`, `core:event:allow-listen` or `core:event:allow-unlisten`).
  - `no_forbidden_permission_prefix`.
  - `each_capability_names_exactly_one_window_and_no_remote` (the `windows` list has one literal label; a `"*"` or a glob entry fails; the file has no `webviews`, no `platforms` and no `remote` key).
  - `conf_enables_only_named_capabilities` (`app.security.capabilities` is a list of identifiers, not empty, and each has a file).
  - `with_global_tauri_is_false`, `drag_drop_is_disabled_on_the_window` (frozen here; see open point 4).
  - `csp_has_every_required_directive` (every directive of spec D-2 item 3), `csp_has_no_unsafe_eval_and_no_unsafe_inline_in_script_src`, `dangerous_disable_asset_csp_modification_absent`.
  - `release_config_enables_no_test_capability` (no capability file or identifier containing `test`).
  - `devtools_feature_is_off` (the `tauri` dependency in `src-tauri/Cargo.toml` does not list `devtools`).
  - A negative control: a helper that runs each rule on a deliberately bad JSON string (for example `"fs:default"` in permissions, a `"*"` window, a `webviews` key) and asserts the rule fails, so a rule that always passes is caught.
- [ ] **Step 2: Run** `cargo test -p purana-desktop --test config` — Expected: FAIL (crate and files missing).
- [ ] **Step 3: Implement** the skeleton: identifier `org.purana.app`, bundle targets `dmg`, `nsis`, `appimage` (as in the spike), window built from config for now (the Rust-built window with the navigation lock arrives in Plan 3), `build.rs` with an empty command list, `tauri` features empty (no `devtools`). `package.json` holds only `@tauri-apps/cli` scripts (`tauri`, `tauri:build`) and no `test` script, so root `pnpm test` ignores it. Run `pnpm install` to update `pnpm-lock.yaml`.
- [ ] **Step 4: Run** `cargo test -p purana-desktop --test config` — Expected: PASS.
- [ ] **Step 5: Verify Tauri behaviour that the spec marks "to verify".**
  - **Verify** (D-2 item 2): a capability file in `capabilities/` that is not named in `app.security.capabilities` is not applied. Add a temporary `capabilities/stray.json` granting an extra permission, build, and inspect the generated ACL in `src-tauri/gen/schemas/` and `target/**/acl-manifests.json`. Remove the file. Record the result in the commit message. The config test already checks the list, so the check holds either way.
  - **Verify** (D-2 item 3): the CSP is injected without `unsafe-inline` in `script-src` (Tauri appends nonces or hashes; confirm none weakens the policy). A `<style>` hash for the editor is decided in a later plan.
  - **Verify** (D-12 item 1): the crate compiles under the workspace lints, with `unsafe_code = "deny"`. If the Tauri macros need `unsafe`, the finding goes to the maintainer as a spec change; do not add a crate-level `allow` without a decision.
  - **Verify** (open point 5): whether `@tauri-apps/cli` installs only a prebuilt native Node module and `pnpm licenses:check` and `pnpm install --frozen-lockfile` still pass.
- [ ] **Step 6: Re-run the graph checks** from Task 3 against the real Tauri tree. Run `cargo deny check` — Expected: exit 0, with the advisory `ignore` entries from Task 3 Step 4 and, if needed, the `Unicode-3.0`, `Zlib` and `target-lexicon` entries from the spike. Add `tauri` to `shell-api` temporarily and run `cargo deny check bans` — Expected: FAIL; remove it.
- [ ] **Step 7: Run** `cargo fmt --check` and `cargo clippy --workspace --all-targets --all-features -- -D warnings` — Expected: exit 0 each.
- [ ] **Step 8: Commit** `git commit -s -m "feat(desktop): Tauri skeleton with capability and CSP config test"`

---

### Task 5: CI jobs, `pnpm desktop:check`, and the no-Rust guarantee

Spec: D-12 (CI on all three OSes), D-10 (last bullet), G-7, G-10.

**Files:**
- Create: `.github/workflows/desktop-rust.yml`, `scripts/desktop-check.mjs`
- Modify: `package.json` (add `desktop:check`), `scripts/check-licenses.mjs` (add `--filter "./apps/*"` to the pnpm filter list, which today covers only `./packages/*` and `./spikes/*`), `eslint.config.js` only if Step 3 shows it is needed

**Interfaces:**
- Produces: root script `pnpm desktop:check` = `node scripts/desktop-check.mjs`, which runs, in this order: `node --test scripts/check-allow-locations.node-test.mjs`, then from `apps/desktop` `cargo fmt --check`, `cargo clippy --workspace --all-targets --all-features -- -D warnings`, `cargo test --workspace`, `cargo deny check`, then `node scripts/check-allow-locations.mjs apps/desktop`, stopping at the first failure and printing its exit code. A workflow whose job matrix is `ubuntu-latest`, `macos-latest`, `windows-latest`, running the same steps as separate steps.
- Consumes: Tasks 1 to 4.

- [ ] **Step 1: Write `scripts/desktop-check.mjs`** with a clear message and exit 1 if `cargo` is not found ("Rust is only needed for the desktop app; the other checks do not need it").
- [ ] **Step 2: Write the workflow.** Steps per OS: checkout, `dtolnay/rust-toolchain@stable` with `rustfmt, clippy`, `swatinem/rust-cache@v2` (as in `spike-shell.yml`), on Linux install the Tauri system packages (the same list `spike-shell.yml` uses), `cargo install cargo-deny --locked` (cache it), then the six commands as separate steps so each shows its own result, including the `node --test` step for the allow-location script (it runs nowhere else in CI). `cargo-deny` and the allow-location steps run on Linux only, except that `cargo deny` also checks the Windows and macOS targets through the `[graph]` list.
- [ ] **Step 3: Edit the licence script and verify G-10 on a clean checkout.** Add the `apps/*` filter to `scripts/check-licenses.mjs`. In a fresh clone of the branch with `cargo` not on `PATH` (run with `env PATH=/usr/bin:/bin:<node dir>`), run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`. Expected: each exit 0. **Verify:** `pnpm lint` does not try to lint `apps/desktop/target/` or `apps/desktop/src-tauri/gen/` (add them to the ESLint ignores in `eslint.config.js` if it does), and `pnpm test` does not collect `scripts/check-allow-locations.node-test.mjs`.
- [ ] **Step 4: Run** `pnpm desktop:check` locally — Expected: exit 0.
- [ ] **Step 5: Evidence.** The repo has a GitHub remote. Push is the maintainer's step; the workflow's first run on all three OSes is recorded as evidence in the PR description, not assumed.
- [ ] **Step 6: Commit** `git commit -s -m "ci(desktop): Rust checks on macOS, Windows and Linux; pnpm desktop:check"`

---

## Part B: Confinement and change primitives (D-3, D-6)

All Part B code is in crate `world-fs`. Its public API is synchronous and Tauri-free.

### Task 6: Typed errors and path validation (lexical rules, Windows hardening, reserved paths)

Spec: D-3 (lexical checks, reserved paths), D-6 items 4 and 6, D-11 (codes). MUST 4. Spec section 6.3 row 4.

**Files:**
- Create: `crates/world-fs/src/{error.rs,name.rs}`; Modify: `lib.rs`
- Test: unit tests in `name.rs` and `error.rs`

**Interfaces:**
- Produces:
  - `pub enum FsError { NotFound, OutsideWorld, UnportableName, ReservedPath, Io }` (`thiserror`, no field holds an absolute path; `NotFound` and `OutsideWorld` carry the world-relative `String` the caller passed). `FsError::code(&self) -> &'static str` returning `fs.not_found`, `fs.outside_world`, `fs.unportable_name`, `fs.reserved_path`, `io.other`. These strings are the contract with `shell-api` (Plan 3) and must not be renamed. Task 13 adds the export codes.
  - `pub fn validate_rel(rel: &str) -> Result<Vec<&str>, FsError>`: rejects absolute paths, `\`, NUL, empty path segments, `.` and `..` segments, returns the segments (`outside_world` on failure). On Windows it also rejects drive prefixes (`C:`, `C:x`) and runs `check_portable_name` on every segment of every path, as D-6 item 4 requires ("on Windows the same check applies to every path"). On Unix a segment such as `C:` or `a:b.md` passes `validate_rel`, so an existing file with that name stays readable; it is refused only as a new name. `pub fn validate_rel_allow_empty` for the world root itself.
  - `pub fn check_portable_name(segment: &str) -> Result<(), FsError>`: D-6 item 4 (`:`, trailing `.` or space, device names with or without an extension including `CONIN$` and `CONOUT$`, `<>"|?*`, control characters), returning `unportable_name`.
  - `pub fn is_reserved_index_path(rel: &str) -> bool`: true for `.purana/index.sqlite` and its `-wal`, `-shm` and `-journal` files, compared case-insensitively on every OS (APFS and NTFS fold case). Before comparing, each segment has trailing dots and spaces stripped and a `::$DATA` stream suffix removed. A segment that is an 8.3 short-name form (`PURANA~1`, `INDEX~1.SQL`) in the `.purana` folder is treated as reserved. This is the lexical layer only; Task 8 adds the identity check on the opened file.
- Consumes: nothing.

- [ ] **Step 1: Write failing tests.** Table tests with named cases:
  - `validate_rel_rejects` over `["../x", "/etc/passwd", "a/../../x", "a\\b", "", "a//b", "./a", "a/\0b"]`, each → `fs.outside_world`; and, on Windows only, `["C:/x", "C:x", ".. /x"]`.
  - `validate_rel_accepts` for `"People/Maren Vos.md"`, `"Côte Brisée/Harbour.md"`, a name with CJK and a non-BMP character, and on Unix `"a:b.md"` and `"C:/x"`.
  - `portable_name_rejects` for `CON`, `con.md`, `Nul.txt`, `COM1`, `LPT9.x`, `CONIN$`, `CONOUT$`, `COM0`, `LPT0`, `notes.`, `notes `, `a:b`, `a:stream`, `x|y`, a name with U+0007; `portable_name_accepts` for `Maren Vos.md`, `CONSTANT.md`, `COM10.md`, `Console.md`.
  - `reserved_index_paths` for the four index names, `.purana/index.sqlite/x`, and these aliases: `.PURANA/INDEX.SQLITE`, `.Purana/Index.sqlite-wal`, `.purana/index.sqlite::$DATA`, `.purana./index.sqlite.`, `PURANA~1/INDEX~1.SQL`. `.purana/journal/a.json` is not reserved.
  - `codes_are_stable`: asserts each variant's `code()`.
- [ ] **Step 2: Run** `cargo test -p world-fs` — Expected: FAIL.
- [ ] **Step 3: Verify the device-name rule.** **Verify** (D-6 item 4): Microsoft's file-naming documentation lists the superscript digits (`COM¹`, `COM²`, `COM³`, `LPT¹` to `LPT³`) as reserved device names, which is why they are in the reject list. Confirm that `COM0` and `LPT0` are covered by the same page, and record the source in a code comment. No maintainer decision is needed.
- [ ] **Step 4: Implement** the functions. Copy the lexical logic of the spike's `confine` (segment-by-segment `Path::components` check), but without any filesystem access.
- [ ] **Step 5: Verify traversal on Windows.** **Verify** (D-6 item 4): whether a segment such as `.. ` is normalised to `..` by the Win32 layer under `cap-std`. The test `validate_rel_rejects` includes it, so the Windows job answers this; record the result in a comment.
- [ ] **Step 6: Run** `cargo test -p world-fs` — Expected: PASS. Then fmt and clippy — Expected: exit 0.
- [ ] **Step 7: Commit** `git commit -s -m "feat(world-fs): typed errors, path validation, Windows name hardening"`

---

### Task 7: `cap-std` adoption check and `WorldScope::open`

Spec: D-3 (choice C), Q-4 (answered: adopt if the licence passes cargo-deny and the contract suite passes on Windows, otherwise hardened no-follow opens), D-2 item 7 (refused roots). MUST 5 groundwork.

**Files:**
- Create: `crates/world-fs/src/scope.rs`; Modify: `Cargo.toml` (workspace and crate), `lib.rs`, `clippy.toml`
- Test: unit tests in `scope.rs`

**Interfaces:**
- Produces:
  - `pub struct WorldScope` holding the open root as a `cap_std::fs::Dir`, the canonical root path (kept for refusal checks only, never returned in errors) and the file identities of the reserved index files (see Task 8).
  - `WorldScope::open(root: &Path, home: Option<&Path>, refused: &[PathBuf]) -> Result<WorldScope, FsError>`: canonicalises the root, `home` and every entry of `refused` the same way (on Windows the `\\?\` prefix is normalised for all of them), then refuses (as `fs.outside_world`; the caller maps it to `world.root_refused`) a file-system root, the home folder itself, any path in `refused`, and any root that is an ancestor of a `refused` folder (open point 7). `shell-api` passes the app config folder in `refused` and the home folder in `home`; nothing here reads the environment.
  - `pub fn open_ambient_dir(path: &Path) -> Result<cap_std::fs::Dir, FsError>` and `pub fn canonical_dir(path: &Path) -> Result<PathBuf, FsError>`: the only ambient opens in the crate, in `scope.rs` (used by Task 13).
  - `WorldScope::root_dir(&self) -> &Dir` (crate-private).
- Consumes: `FsError` and `validate_rel` from Task 6.

- [ ] **Step 1: Verify the licence first.** **Verify** (D-3, Q-4): add `cap-std`, `cap-fs-ext` and their direct dependencies (`cap-primitives`, `io-lifetimes`, `rustix`, `ambient-authority`, `fs-set-times`) and run `cargo deny check licenses`. cap-std's licence is an OR expression that includes MIT (verified 2026-12-03), so no allowlist change is expected; confirm for each crate in the list, including `cap-fs-ext`, which supplies the link count and no-follow helpers. **If a licence is not AGPL-compatible, stop here.** Do not continue Part B with `cap-std`; the maintainer chooses the Q-4 fallback (hardened no-follow opens with re-verification after open, `O_NOFOLLOW` on Unix and `FILE_FLAG_OPEN_REPARSE_POINT` on Windows, to verify), and this plan is revised.
- [ ] **Step 2: Verify the resolution behaviour.** **Verify** (D-3): in a scratch test, confirm for the pinned `cap-std` version that (a) a symlink inside the directory pointing outside it is refused by `Dir::open`, (b) `..` is refused, (c) the Linux `openat2` `RESOLVE_BENEATH` path or the per-segment fallback is used (read the crate docs for the pinned version), (d) behaviour on Windows. Item (d) cannot be proven locally; it is proven by the Windows job in Task 5 running Tasks 8 to 12. Record the findings in a comment at the top of `scope.rs`.
- [ ] **Step 3: Write failing tests:** `open_refuses_filesystem_root`, `open_refuses_home_folder_itself` (the test passes `home` in), `open_refuses_listed_folder`, `open_refuses_a_root_that_contains_a_listed_folder`, `open_refuses_a_listed_folder_given_through_a_symlink_or_unc_form` (the refused path is canonicalised like the root), `open_accepts_a_subfolder_of_home`, `open_works_under_unicode_and_space_root` (root `My Worlds/Côte Brisée`), `open_missing_root_is_not_found`.
- [ ] **Step 4: Run** `cargo test -p world-fs scope::` — Expected: FAIL. **Step 5: Implement** `scope.rs`; add the `cap_std` method path that opens an ambient directory to `disallowed-methods` (allowed in `scope.rs` only, which is already in the script's permitted list). **Step 6: Run** the tests, fmt, clippy, `cargo deny check` — Expected: all exit 0.
- [ ] **Step 7: Commit** `git commit -s -m "feat(world-fs): WorldScope over cap-std directory handle, refused roots"`

---

### Task 8: Confined read and stat, fail closed, reserved paths by name and by identity

Spec: D-3 (walk-up only on `NotFound`, reserved paths, case-exact stat), G-3, G-5. MUST 1. Spec section 6.3 row 1.

**Files:**
- Create: `crates/world-fs/src/read.rs` (with the module-level allow from Task 2); Modify: `lib.rs`, `scope.rs` (identity helper)
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces:
  - `pub struct FileInfo { pub path: String, pub size: u64, pub mtime_ms: f64 }`. `mtime_ms` is computed like Node's `mtimeMs`, as the spike does (seconds and nanoseconds to a fractional millisecond `f64`), not rounded to an integer. Core compares it with strict equality (`incremental.ts`, `world-index.ts`), so a different rounding would make every file look changed.
  - `read(&WorldScope, rel: &str) -> Result<Vec<u8>, FsError>`; `stat(&WorldScope, rel: &str) -> Result<Option<FileInfo>, FsError>`; `link_count(&WorldScope, rel: &str) -> Result<u64, FsError>` (through `cap-fs-ext`; for core's `file.hard-linked` warning, Q-12).
  - `read` and `stat` return `fs.reserved_path` for reserved index paths (Task 6) and, after opening, for any file whose identity matches a reserved index file: `WorldScope` records the identity of each of the four index files (device and inode on Unix; volume serial and file ID on Windows) and compares it with the opened file. This catches case variants, 8.3 names, an in-world symlink alias (`idx -> .purana/index.sqlite`) and a hard-link alias.
  - A raw read cap constant `MAX_READ_BYTES = 256 * 1024 * 1024` (D-8 item 3, Q-2); the function returns `FsError::Io` if exceeded. Plan 3 maps it to an `ipc` code.
- Consumes: `WorldScope`, `validate_rel`, `is_reserved_index_path`.

- [ ] **Step 1: Verify the identity API.** **Verify:** the pinned `cap-primitives` exposes the dev and inode on Unix and the volume serial and file index on Windows through a safe API (no `unsafe`, which the workspace denies). If Windows has none, record it; the Windows identity check is then a gap and goes to the maintainer.
- [ ] **Step 2: Write failing tests** (all on a temp world):
  - `read_round_trips_bytes`, `read_is_case_exact` (`People/Maren Vos.md` exists; `read("people/maren vos.md")` → `fs.not_found`, also on case-insensitive disks), `stat_is_case_exact` (`stat("People/maren vos.md")` → `None`), `read_missing_is_not_found` (`fs.not_found` with the relative path), `stat_missing_is_none`, `mtime_ms_matches_node_formula`.
  - **MUST 1:** `ancestor_not_a_directory_fails_closed` (a regular file `People` and `read("People/x.md")` → `fs.outside_world`, not `not_found`; on Windows the OS may report not found for a file used as a directory, so the Windows expectation is decided by the Windows job and recorded in a comment). `unreadable_ancestor_fails_closed` (Unix only: directory mode 000 → `fs.outside_world`; skipped on Windows with a comment).
  - `symlink_leaving_world_is_refused_for_read_and_stat` (`world/link -> outside`), `symlink_staying_inside_is_allowed`.
  - `reserved_paths_are_refused` for the four index names, and for `.PURANA/INDEX.SQLITE`, `.purana/index.sqlite::$DATA` and `PURANA~1/INDEX~1.SQL` where the OS lets the test create them (Windows).
  - **Review Focus 4:** `symlink_alias_to_the_index_is_refused` (`idx -> .purana/index.sqlite`, then `read("idx")` and `stat("idx")` → `fs.reserved_path`), `hard_link_alias_to_the_index_is_refused`.
  - `link_count_reports_two_for_a_hard_link` (skipped if `std::fs::hard_link` fails).
  - `read_over_cap_fails` using a lowered cap through a test-only constructor argument.
- [ ] **Step 3: Run** `cargo test -p world-fs read::` — Expected: FAIL. **Step 4: Implement.** Resolve through the `Dir` handle; map `ErrorKind::NotFound` to `NotFound` only when the failing component is the last segment or a missing ancestor; every other error kind, including `NotADirectory` and `PermissionDenied`, maps to `OutsideWorld` (D-3). **Step 5: Run** tests, fmt, clippy — Expected: exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): confined read and stat that fail closed, reserved by identity"`

---

### Task 9: Confined `list` with UTF-16 order

Spec: D-8 item 5 (list order), Q-5 (answered: UTF-16), D-3, D-2 (dot-segments), D-6 item 4 (existing odd names). MUST 14. Spec section 6.3 row 14.

**Files:**
- Modify: `crates/world-fs/src/read.rs`
- Test: unit tests in `read.rs`

**Interfaces:**
- Produces: `list(&WorldScope, dir: &str) -> Result<Vec<FileInfo>, FsError>`: files only, recursive, paths world-relative POSIX, skips any dot-segment, never follows a symlink (a symlink entry, inside the world or not, is skipped and is not an error), a missing folder lists nothing (an empty vector, not `not_found`), sorted by comparing `encode_utf16()` sequences. This matches `adapter-node`'s `FileStore.list`. `pub fn utf16_cmp(a: &str, b: &str) -> Ordering`.
- Consumes: `FileInfo`, `WorldScope`.
- Contract note for Plan 3: the shared contract suite in `packages/core/test/contracts/` gets a test with a non-BMP name (D-8 item 5). That TypeScript change is in Plan 3 with the adapters; this task proves the Rust half with a fixed expected order.

- [ ] **Step 1: Verify the adapter-node behaviour.** **Verify:** read `packages/adapter-node/src/` `FileStore.list` and confirm the three behaviours above (symlinks, missing folder, dot-segments). If any differs, change this task's interface to match `adapter-node`, because the shared contract suite runs against both.
- [ ] **Step 2: Write failing tests:** `list_skips_dot_segments` (`.purana/x`, `.obsidian/y`, `People/.hidden.md`), `list_skips_all_symlinks` (one leaving the world, one staying inside), `list_is_recursive_posix_relative`, `list_order_is_utf16_not_utf8` (names `U+FF5E.md` ("～") and `U+1F30A.md` (a wave emoji, outside the BMP): UTF-16 order puts the emoji's surrogate pair (starts `D83C`) before `FF5E`; UTF-8 byte order puts it after. Assert the UTF-16 order, and that `utf16_cmp` disagrees with `str::cmp` for this pair, so the test cannot pass by accident), `list_works_under_unicode_and_space_root`, `list_of_missing_dir_is_empty`, `list_includes_files_with_unportable_existing_names` (Unix: a file named `a:b.md` is listed; core reports `file.unportable-name`).
- [ ] **Step 3: Run** `cargo test -p world-fs read::list` — Expected: FAIL. **Step 4: Implement.** **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): confined list in UTF-16 order"`

---

### Task 10: Atomic write with correct temp clean-up

Spec: D-6 items 1, 2, 4, 6; G-5. MUST 2 and the write half of MUST 5. Spec section 6.3 rows 2 and 5.

**Files:**
- Create: `crates/world-fs/src/change.rs` (with the module-level allow); Modify: `lib.rs`, `Cargo.toml` (`getrandom`)
- Test: unit tests in `change.rs`

**Interfaces:**
- Produces: `write_atomic(&WorldScope, rel: &str, bytes: &[u8]) -> Result<(), FsError>`. Steps: validate path; resolve the parent directory once into a `Dir` handle (a missing parent is `fs.not_found`; folders are created by `mkdirp`, Task 11); `check_portable_name` on the last segment (a new name), and on every segment on Windows; refuse reserved paths and files whose identity matches a reserved index file; create `.<name>.purana-tmp-<random>` in that handle with create-new semantics, write, `fsync` the file, rename over the target, `fsync` the directory except on Windows. A `Faults` hook (a private trait with a no-op default, enabled only under `#[cfg(test)]`) lets tests fail a chosen step or run a callback at a chosen point: `Create`, `Write`, `FsyncFile`, `Rename`, `FsyncDir`, and `AfterParentResolved`.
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
  - **MUST 5 (race, Review Focus 1):** `parent_swapped_for_symlink_after_resolution_does_not_escape` (Unix). The `AfterParentResolved` callback, which runs after the temp file is created and before the rename, replaces `People/` (a real directory) with a symlink to an outside directory. Assert that the write lands in the original directory or fails, and that nothing appears, changes or is removed outside the world. This is a unit test in `change.rs`, because the hook is `#[cfg(test)]` and an integration test in `tests/` cannot reach it.
- [ ] **Step 2: Run** `cargo test -p world-fs change::` — Expected: FAIL. **Step 3: Implement** (create the temp through the directory handle with create-new). **Step 4: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 5: Verify Windows behaviour in CI.** **Verify:** the hard-link and symlink tests run (or skip with a stated reason) on the Windows job from Task 5; "rename over an existing file" works through `cap-std` on Windows. If not, record the exact failure in "Open points".
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): atomic write with temp clean-up only after create"`

---

### Task 11: Rename, remove, mkdirp, and the check-then-use race

Spec: D-3 (openat-style resolution), D-6 items 3, 4, 6; G-5. MUST 5, MUST 4 (rename targets, mkdirp). Spec section 6.3 rows 4 and 5.

**Files:**
- Modify: `crates/world-fs/src/change.rs`, `crates/world-fs/src/read.rs` (read race hook)
- Test: unit tests in `change.rs` and `read.rs`

**Interfaces:**
- Produces: `rename(&WorldScope, from: &str, to: &str) -> Result<(), FsError>` (source missing → `fs.not_found`; target name checked with `check_portable_name`; source name is not checked on Unix so a legacy name can be renamed away, D-6 item 4; a case-only rename such as `People/maren vos.md` to `People/Maren Vos.md` works); `remove(&WorldScope, rel: &str) -> Result<(), FsError>` (unlinks the name only; missing → `fs.not_found`); `mkdirp(&WorldScope, rel: &str) -> Result<(), FsError>` (every segment checked with `check_portable_name`; this is the only operation that creates folders). All three refuse reserved paths by name and by identity.
- Consumes: Task 10 primitives, Task 8 read functions.

- [ ] **Step 1: Write failing tests** in `change.rs`: `rename_moves_and_replaces_nothing_it_should_not`, `rename_missing_is_not_found`, `rename_target_must_be_portable`, `rename_case_only_works`, `rename_away_from_unportable_existing_name_works` (Unix), `remove_missing_is_not_found`, `remove_unlinks_only_the_name_of_a_hard_link` (the other link keeps content), `mkdirp_creates_nested_and_is_idempotent`, `mkdirp_refuses_reserved_device_names`, `all_change_ops_refuse_reserved_index_paths` (including the case variants and the symlink alias), `ancestor_not_a_directory_fails_closed_for_writes`, `rename_remove_mkdirp_in_unicode_space_root`.
- [ ] **Step 2: Write the failing race tests** (Unix; MUST 5, Review Focus 1), as unit tests next to the code they hook, using the `Faults` hook from Task 10: `rename_with_parent_swapped_after_resolution`, `remove_with_parent_swapped_after_resolution`, `mkdirp_with_ancestor_swapped_after_resolution` in `change.rs`, and `read_with_parent_swapped_after_resolution` in `read.rs` (a `#[cfg(test)]` hook there too). Each replaces a real directory with a symlink to an outside directory after the parent is resolved and before the final step. In every case no file appears, changes or is removed outside the world. On Windows the tests are skipped with a comment; a junction-based Windows race test is open point 6.
- [ ] **Step 3: Run** `cargo test -p world-fs` — Expected: FAIL. **Step 4: Implement.** **Step 5: Run** — Expected: PASS; fmt and clippy exit 0.
- [ ] **Step 6: Commit** `git commit -s -m "feat(world-fs): rename, remove, mkdirp and symlink-swap protection"`

---

### Task 12: Proptest for confinement and the ADR 0002 adversarial cases

Spec: D-12 item 5, G-3, G-5, G-7. Supports MUSTs 1, 4, 5.

**Files:**
- Create: `crates/world-fs/tests/confinement_prop.rs`, `crates/world-fs/tests/adversarial.rs`; Modify: `Cargo.toml` (dev-dependency `proptest`)

**Interfaces:**
- Produces: property tests with these generators: arbitrary segment lists drawn from `..`, `.`, empty, NUL, `\`, `:`, `CON`, `nul.txt`, trailing `.` and space, case variants of `.purana/index.sqlite`, Unicode look-alikes (fullwidth solidus `／`, fullwidth full stop `．`, U+2215 division slash), percent-encoded `%2e%2e`, plus ordinary names; and random trees with symlinks (inside, outside, chains, loops, dangling, and aliases of the index file) built in a temp directory (Unix only). Fixtures use `std::fs` directly; that is allowed under `tests/` by the Task 2 script.
- Consumes: all `world-fs` public functions.

- [ ] **Step 1: Write the failing properties.**
  - `resolve_or_error_never_escapes`: for each generated path, `read`, `stat`, `list`, `write_atomic`, `rename` (with a second generated path) and `remove` either return an error or touch only paths inside the root (checked by listing the outside directory before and after: it is unchanged, and by checking that the operation's effect, if any, is visible inside the root).
  - `no_symlink_tree_escape` (Unix): in a random tree, no successful operation, including `list`, changes or reads anything in a sentinel outside folder; `list` never returns a path reached through a symlink.
  - `index_file_is_never_read_or_changed`: no operation on any generated alias changes or returns the bytes of a planted `.purana/index.sqlite`.
  - Fixed regression tests in `adversarial.rs` for each ADR 0002 "Other findings" case that is in this plan's reach (read the "Other findings" section of `docs/decisions/0002-desktop-shell.md` and add one test per listed filesystem case; the SQL cases belong to Plan 2).
- [ ] **Step 2: Run** `cargo test -p world-fs --test confinement_prop` — Expected: PASS once the implementation holds. To prove the property can fail, seed the bug in the resolution layer, not in `validate_rel`: temporarily replace the `Dir`-based resolution in `read.rs` with `root.join(rel)` and `std::fs`, run, expected FAIL with a shrunk counterexample, then revert. (Weakening `validate_rel` alone proves nothing, because `cap-std` still refuses an escape.)
- [ ] **Step 3: Run** the full `cargo test -p world-fs` with a fixed case count (256 cases, set in the test through `ProptestConfig`) — Expected: PASS. Keep the proptest regression file (`proptest-regressions/`) committed.
- [ ] **Step 4: Run** fmt and clippy — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "test(world-fs): proptest confinement and ADR 0002 regression cases"`

---

### Task 13: Export grants and staging

Spec: D-6 item 5, D-3 (export folders), G-3. MUST 3. Spec section 6.3 row 3. Native folder picker and grant persistence are Plan 3; this task is the pure checks and the staging operations.

**Files:**
- Create: `crates/world-fs/src/export.rs`; Modify: `lib.rs`, `change.rs` (swap helper)
- Test: unit tests in `export.rs`

**Interfaces:**
- Produces:
  - `pub fn check_export_target(world: &WorldScope, target: &Path) -> Result<ExportGrant, FsError>`: opens the target through `scope::open_ambient_dir` and `scope::canonical_dir` (no ambient call in `export.rs`); refuses (as `FsError::ExportRefused`, code `export.grant_refused`) a target that does not exist, is not a directory, is the world root, is inside it, or is an ancestor of it. The three relations are decided by comparing file identity along the ancestors of both folders (device and inode, or volume serial and file ID), not by comparing canonical strings, which differ in case, Unicode form and symlinks.
  - `pub struct ExportGrant` (a `cap_std` `Dir` for the granted folder) with `begin(&self) -> Result<Staging, FsError>`, `Staging::write(&mut self, rel: &str, bytes: &[u8])`, `Staging::commit(self, output_name: &str)`, `Staging::abort(self)`. All paths inside a grant use `validate_rel` and `check_portable_name`.
  - Commit rule: a folder cannot be renamed over a non-empty folder. If the output exists, `commit` moves the old output aside to a unique name, renames staging into place, then removes the old one; if the second step fails it moves the old output back. The old output is never lost. The swap helper lives in `change.rs`, the only writer.
  - `FsError::code()` gains `export.grant_refused` and `export.not_granted`.
- Consumes: Task 6 validation, Task 7 `scope.rs` functions, Task 10 atomic write logic (shared helper inside `change.rs`).

- [ ] **Step 1: Write failing tests (MUST 3):** `grant_refuses_root_ancestor_child_and_missing` (world root, its parent, a subfolder, a path that does not exist, a regular file), `grant_refuses_the_world_given_with_different_case_or_through_a_symlink`, `grant_accepts_a_sibling_folder`, `staging_write_is_confined_to_the_grant` (`../x` and an escaping symlink refused), `commit_into_a_missing_output_name_works`, `commit_over_a_non_empty_output_swaps_it`, `commit_failure_after_moving_the_old_output_aside_restores_it` (inject a failure at the second rename: the old output is intact), `abort_removes_only_staging`, `half_written_export_is_never_visible_as_output` (write three files, fail on the fourth, abort: no output folder exists). `grant_refuses_a_symlink_that_resolves_into_the_world`.
- [ ] **Step 2: Run** `cargo test -p world-fs export::` — Expected: FAIL. **Step 3: Implement.** **Step 4: Run** — Expected: PASS; run the Task 2 script and clippy to prove `export.rs` calls no disallowed method — Expected: exit 0.
- [ ] **Step 5: Commit** `git commit -s -m "feat(world-fs): export grant checks and staged export writes"`

---

## Spec decision and MUST coverage

| Spec item | Where in this plan |
|---|---|
| D-3 (confinement, `cap-std`, fail closed, reserved paths) | Tasks 6, 7, 8, 11, 12 |
| D-4, D-5 | Plan 2 |
| D-6 items 1 to 6 | Tasks 6, 10, 11, 13 |
| D-8 item 5 (list order) | Task 9 (Rust half; contract suite in Plan 3) |
| D-10 (layout, dependency rules) | Tasks 1, 3, 4 |
| D-11 (error codes) | Tasks 6, 13 (the `FsError` codes; generation in Plan 3) |
| D-12 items 1 to 6 | Tasks 1, 2, 3, 4, 5, 12 |
| D-15 groundwork | Task 4 (no test capability in the release config) |
| G-2 (config test) | Task 4 |
| G-3, G-5, G-7, G-10 | Tasks 2 to 13 and Task 5 |
| G-4 | Plan 2 |

| MUST | Status after this plan |
|---|---|
| 1 Walk-up only on `NotFound` | Task 8 |
| 2 Temp clean-up after create | Task 10 |
| 3 Export grants | Task 13 |
| 4 Windows path hardening | Tasks 6, 10, 11 (contract suite on Windows in Plan 3) |
| 5 Check-then-use races | Tasks 7, 10, 11, 12 (Unix race tests; Windows case in Plan 3) |
| 6 Asset scheme | Plan 3 (uses `WorldScope`) |
| 7 Spike-only commands absent | Plan 3 (D-15 feature and ACL check; Task 4 keeps the config clean) |
| 8 SQL authorizer | Plan 2 |
| 9 Bounded IPC payloads | Plan 3 |
| 10 Chunked `randomBytes` | Plan 3 |
| 11 Watcher rescan | Plan 3 |
| 12 Navigation lock | Plan 3 |
| 13 Integers above 2^53 | Plan 2 |
| 14 UTF-16 list order | Task 9 (Rust half), Plan 3 (contract) |

## Next plans

**Plan 2** is `index-db`: [2026-12-03-desktop-shell-plan-02-index-db.md](2026-12-03-desktop-shell-plan-02-index-db.md). It needs only Part A of this plan. The outline of **Plan 3** (the shell) is at the end of that file.

## Open points for the maintainer

1. **Plan split.** The first draft was one plan of 16 tasks. It is now three: this plan (Tasks 1 to 13), `index-db` and the shell. Recommended: keep the split, so each plan can be reviewed and merged on its own.
2. **`@tauri-apps/cli` is a prebuilt native Node module.** That conflicts with the rule "no native Node modules anywhere". Recommended: confine it to `apps/desktop/package.json` as a dev tool, document the exception, and have Task 4 Step 5 confirm `pnpm licenses:check` and the frozen install still pass. The alternative is to install the CLI as a Cargo tool (`cargo install tauri-cli`) and keep `apps/desktop` out of the pnpm workspace.
3. **Allow-location list.** D-12 item 2 names four modules allowed to use disallowed methods. `cap-std` needs `world-fs/src/scope.rs` for the one ambient open, and the script now also accepts test code. Recommended: add `scope.rs` and the test-code rule to the spec's list.
4. **`dragDropEnabled = false` against Rust-handled drag and drop.** D-12 item 4 freezes `dragDropEnabled = false`; D-2 item 8 has Rust receive the drop event. Tauri may need the built-in drop handling on to give Rust the event, and the web view may then receive `tauri://drag-drop` paths through `core:event:allow-listen`. Recommended: verify this in Plan 3, and if the two cannot both hold, change the spec before the config test is relaxed.
5. **Spike clean-up.** The spike code (`spikes/tauri-shell/`) is left in place. Recommended: delete it once the Plan 3 contract run replaces it as the reference.
6. **Windows race coverage.** The symlink-swap tests run on Unix only. A Windows race test with directory junctions needs no admin rights. Recommended: add it in Plan 3 with the three-OS run, and until then rely on the Windows job for the other tests.
7. **Refusing a root that contains the config folder.** A world whose root is an ancestor of the app config folder could be used to forge export grants stored there. Task 7 refuses it. Recommended: confirm, and add it to D-2 item 7.
8. **Advisory ignore policy.** `cargo deny` fails today on RUSTSEC-2026-0594 (`cookie` through Tauri). Recommended: allow an `ignore` entry only with a reason, a dependency path and a review date, and re-check on every Tauri update.
9. **`rust-toolchain.toml` pin.** The spec does not say whether to pin a Rust version. Task 1 pins the `stable` channel, which matches the spike. Recommended: keep `stable`; a fixed version needs a manual bump.
10. **Export codes.** D-11 lists `export.not_granted` and `export.grant_refused` but not which crate defines them. Task 13 puts them in `world-fs`. Recommended: keep that; `shell-api` can re-map them.
