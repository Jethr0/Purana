// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Usage: node scripts/check-core-boundary.mjs <repo root> [--drop <disallowed path>]
//
// Proves that purana-core's boundary checks (spec D-12 items 2 and 3) can fail. In a temporary
// directory outside the repo it builds a one-crate workspace named purana-core, with a copy of
// crates/core/clippy.toml and the root lint table, and for each canary writes a lib.rs with one
// forbidden call: `cargo clippy -- -D warnings` must fail, name that disallowed method or type
// and print the D-12 reason text. A control lib.rs with no call must pass. In a second temporary
// workspace with a copy of deny.toml, a rusqlite dependency, a tauri dependency and a rusqlite
// dev-dependency of purana-core (refused because deny.toml's rusqlite ban has
// wrappers = ["index-db"]; stricter than the plan text, accepted) must each make `cargo deny check bans` fail and name the banned
// crate, and an index-db dev-dependency must pass. The dependencies are local stub crates, so the
// deny half needs no registry and runs with --offline. cargo-deny must be installed.
// Touches no repo file. Exit 1 if any canary passes or the control fails.
//
// Mapping from boundary.test.ts (the TypeScript import boundary): the canaries here are the Rust
// equivalent of its "rejects Node built-ins", "rejects Electron" and "rejects @tauri-apps/*"
// blocks, and the control is "allows pure imports". The other blocks:
// - "Applies the boundary to .tsx, .mts, .cts files": no Rust equivalent (one source file kind).
// - "Rejects other import forms" (re-exports, side-effect imports): no Rust equivalent. Clippy
//   matches the resolved definition path, so a call through an alias or a re-export is caught.
//   A bare `pub use std::fs::read;` is NOT flagged by itself (clippy fires only where the
//   re-exported item is used), so REEXPORT_CANARY re-exports it and then calls it, and that must
//   fail clippy.
// - "Rejects dynamic imports and import types": no Rust equivalent, Rust has no dynamic import.
// - "Does not restrict packages whose subpaths share a builtin name": SHADOW_CONTROL, a local
//   `mod fs` that must pass clippy.
// - "Rejects node globals in core src" (process.env.HOME): the std::env::var canary.
//
// --drop <path> is a debug flag: it removes that entry from the temporary copy of the clippy file
// first, so the matching canary must report as not caught and the script must exit 1.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REASON =
  'Core reaches the outside only through its traits; time and randomness come from Platform.';

export const CANARIES = [
  { path: 'std::fs::read', kind: 'method', code: 'pub fn f() { let _ = std::fs::read("x"); }' },
  { path: 'std::fs::write', kind: 'method', code: 'pub fn f() { let _ = std::fs::write("x", "y"); }' },
  { path: 'std::env::var', kind: 'method', code: 'pub fn f() { let _ = std::env::var("X"); }' },
  { path: 'std::time::SystemTime::now', kind: 'method', code: 'pub fn f() { let _ = std::time::SystemTime::now(); }' },
  { path: 'std::time::Instant::now', kind: 'method', code: 'pub fn f() { let _ = std::time::Instant::now(); }' },
  { path: 'std::process::Command::new', kind: 'method', code: 'pub fn f() { let _ = std::process::Command::new("x"); }' },
  {
    path: 'std::net::TcpStream::connect',
    kind: 'method',
    code: 'pub fn f() { let _ = std::net::TcpStream::connect("127.0.0.1:1"); }',
  },
  { path: 'std::fs::File', kind: 'type', code: 'pub fn f(_file: Option<std::fs::File>) {}' },
];

// A re-exported disallowed method, then called through the re-export.
export const REEXPORT_CANARY = {
  path: 'std::fs::read',
  kind: 'method',
  code: 'pub use std::fs::read as read_file;\npub fn f() { let _ = read_file("x"); }',
};

export const CONTROL = 'pub fn f() -> u32 {\n    1\n}\n';

// A local module named like a std one must not be mistaken for it.
export const SHADOW_CONTROL = 'mod fs {\n    pub fn read() {}\n}\npub fn f() {\n    fs::read();\n}\n';

export const DENY_CASES = [
  { name: 'rusqlite dependency', section: 'dependencies', dep: 'rusqlite', expectFail: true },
  { name: 'tauri dependency', section: 'dependencies', dep: 'tauri', expectFail: true },
  // Verified with cargo-deny 0.22.0: deny.toml has no exclude-dev, so a direct rusqlite
  // dev-dependency is refused too (stricter than the plan's guess). An index-db dev-dependency
  // passes through the rusqlite wrapper entry. OPEN GAP (D-12 item 3, for the maintainer): a
  // normal index-db dependency of purana-core passes too, because the wrapper entry cannot tell
  // dev from normal, and this script has no case that refuses it. A deny.toml change (for example
  // `[graph] exclude-dev = true` plus an index-db ban with wrappers for its non-core users) would
  // allow adding { name: 'index-db dependency', section: 'dependencies', dep: 'index-db',
  // expectFail: true } here.
  { name: 'rusqlite dev-dependency', section: 'dev-dependencies', dep: 'rusqlite', expectFail: true },
  { name: 'index-db dev-dependency', section: 'dev-dependencies', dep: 'index-db', expectFail: false },
];

// A canary is caught when clippy fails with the "disallowed <kind> `<path>`" message for exactly
// this entry (the source line clippy echoes does not count) and the D-12 reason.
export function judgeClippy(canary, { status, output }) {
  const message = `use of a disallowed ${canary.kind} \`${canary.path}\``;
  const caught = status !== 0 && output.includes(message) && output.includes(REASON);
  return { caught };
}

// A refusal counts only when cargo-deny's message names the banned crate (`crate '<dep> = <ver>'`),
// so a broken manifest or a stray mention of the name is not one.
export function judgeDeny(testCase, { status, output }) {
  if (!testCase.expectFail) return status === 0;
  return status !== 0 && output.includes(`crate '${testCase.dep} = `);
}

// Removes the one line of a clippy.toml that lists exactly this path.
export function dropEntry(text, path) {
  const needle = `path = "${path}"`;
  const lines = text.split('\n');
  const kept = lines.filter((l) => !l.includes(needle));
  if (kept.length === lines.length) {
    throw new Error(`--drop: entry ${path} not found in clippy.toml`);
  }
  return kept.join('\n');
}

export function parseArgs(argv) {
  let root = null;
  let drop = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--drop') drop = argv[++i] ?? null;
    else if (root === null) root = argv[i];
  }
  if (root === null) {
    throw new Error('usage: node scripts/check-core-boundary.mjs <repo root> [--drop <path>]');
  }
  return { root, drop };
}

// The `[workspace.lints.*]` tables of a root Cargo.toml, as text.
export function workspaceLints(toml) {
  const start = toml.indexOf('[workspace.lints');
  if (start < 0) throw new Error('no [workspace.lints] table in the root Cargo.toml');
  const lines = [];
  for (const line of toml.slice(start).split('\n')) {
    if (/^\s*\[/.test(line) && !line.trim().startsWith('[workspace.lints')) break;
    lines.push(line);
  }
  return lines.join('\n');
}

const HEADER = '# SPDX-License-Identifier: AGPL-3.0-or-later\n';

// The environment for cargo: clippy must read the temp workspace's clippy.toml, not another one.
export function childEnv(base, extra = {}) {
  const env = { ...base, ...extra };
  delete env.CLIPPY_CONF_DIR;
  return env;
}

function run(cmd, args, cwd, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: childEnv(process.env, env) });
  if (r.error) throw new Error(`could not run ${cmd}: ${r.error.message}`);
  return { status: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function clippyHalf(root, drop, tmp) {
  const dir = join(tmp, 'clippy');
  mkdirSync(join(dir, 'src'), { recursive: true });
  const rootToml = readFileSync(join(root, 'Cargo.toml'), 'utf8');
  writeFileSync(
    join(dir, 'Cargo.toml'),
    `${HEADER}[package]\nname = "purana-core"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n` +
      `[lib]\nname = "purana_core"\n\n[lints]\nworkspace = true\n\n[workspace]\nresolver = "3"\n\n` +
      workspaceLints(rootToml),
  );
  let clippy = readFileSync(join(root, 'crates', 'core', 'clippy.toml'), 'utf8');
  if (drop) clippy = dropEntry(clippy, drop);
  writeFileSync(join(dir, 'clippy.toml'), clippy);
  copyFileSync(join(root, 'rust-toolchain.toml'), join(dir, 'rust-toolchain.toml'));
  const env = { CARGO_TARGET_DIR: join(tmp, 'target') };
  const lib = join(dir, 'src', 'lib.rs');
  // Each lib.rs gets a strictly later mtime, so cargo never judges a new source as fresh.
  let tick = Date.now() / 1000;
  const write = (text) => {
    writeFileSync(lib, text);
    tick += 10;
    utimesSync(lib, tick, tick);
  };
  const clippyRun = () => run('cargo', ['clippy', '--offline', '--', '-D', 'warnings'], dir, env);

  let failures = 0;
  for (const [label, text] of [
    ['control (no forbidden call)', CONTROL],
    ['control (local module named fs)', SHADOW_CONTROL],
  ]) {
    write(text);
    const control = clippyRun();
    if (control.status === 0) console.log(`ok    ${label} passes`);
    else {
      failures++;
      console.log(`FAIL  ${label} did not pass`);
      console.log(control.output);
    }
  }
  for (const canary of [...CANARIES, REEXPORT_CANARY]) {
    write(`${canary.code}\n`);
    const r = clippyRun();
    const label = canary === REEXPORT_CANARY ? `${canary.path} via re-export` : canary.path;
    if (judgeClippy(canary, r).caught) console.log(`ok    caught ${label}`);
    else {
      failures++;
      console.log(`FAIL  not caught: ${label} (clippy exit ${r.status})`);
    }
  }
  return failures;
}

function denyHalf(root, tmp) {
  const dir = join(tmp, 'deny');
  const core = join(dir, 'purana-core');
  mkdirSync(join(core, 'src'), { recursive: true });
  for (const stub of ['rusqlite', 'tauri', 'index-db']) {
    mkdirSync(join(dir, stub, 'src'), { recursive: true });
    const deps = stub === 'index-db' ? '\n[dependencies]\nrusqlite = { path = "../rusqlite" }\n' : '';
    writeFileSync(
      join(dir, stub, 'Cargo.toml'),
      `[package]\nname = "${stub}"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n${deps}`,
    );
    writeFileSync(join(dir, stub, 'src', 'lib.rs'), '');
  }
  writeFileSync(join(core, 'src', 'lib.rs'), '');
  writeFileSync(join(dir, 'Cargo.toml'), '[workspace]\nresolver = "3"\nmembers = ["purana-core"]\n');
  copyFileSync(join(root, 'deny.toml'), join(dir, 'deny.toml'));
  const env = { CARGO_TARGET_DIR: join(tmp, 'target') };

  let failures = 0;
  const cases = [{ name: 'control (no dependency)', section: null, expectFail: false }, ...DENY_CASES];
  for (const c of cases) {
    const dep = c.section ? `\n[${c.section}]\n${c.dep} = { path = "../${c.dep}" }\n` : '';
    writeFileSync(
      join(core, 'Cargo.toml'),
      `[package]\nname = "purana-core"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n${dep}`,
    );
    const r = run('cargo', ['deny', '--offline', 'check', 'bans'], dir, env);
    if (judgeDeny(c, r)) console.log(`ok    ${c.name}: ${c.expectFail ? 'refused' : 'allowed'}`);
    else {
      failures++;
      console.log(`FAIL  ${c.name}: expected ${c.expectFail ? 'a refusal' : 'a pass'}, exit ${r.status}`);
      console.log(r.output);
    }
  }
  return failures;
}

function main() {
  const { root, drop } = parseArgs(process.argv.slice(2));
  const tmp = mkdtempSync(join(tmpdir(), 'purana-core-boundary-'));
  let failures = 0;
  try {
    failures += clippyHalf(root, drop, tmp);
    failures += denyHalf(root, tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (failures > 0) {
    console.error(`\ncore boundary: ${failures} canary check(s) failed`);
    process.exit(1);
  }
  console.log('\ncore boundary: every canary caught');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
