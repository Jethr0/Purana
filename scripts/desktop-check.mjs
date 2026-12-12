// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Usage: pnpm desktop:check
//
// Runs the desktop shell's Rust checks in order and stops at the first failure, printing its exit
// code. Needs a Rust toolchain and cargo-deny. The TypeScript checks (lint, typecheck, test) do
// not need Rust, and nothing in the root pnpm scripts calls cargo except this one.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(repo, 'apps', 'desktop');

const probe = spawnSync('cargo', ['--version'], { stdio: 'ignore' });
if (probe.error || probe.status !== 0) {
  console.error('desktop:check needs `cargo` on PATH. Rust is only needed for the desktop app; the other checks do not need it.');
  process.exit(1);
}

const steps = [
  ['allow-location script tests', 'node', ['--test', 'scripts/check-allow-locations.node-test.mjs'], repo],
  ['cargo fmt --check', 'cargo', ['fmt', '--check'], desktop],
  ['cargo clippy', 'cargo', ['clippy', '--workspace', '--all-targets', '--all-features', '--', '-D', 'warnings'], desktop],
  ['cargo test', 'cargo', ['test', '--workspace'], desktop],
  ['cargo deny check', 'cargo', ['deny', 'check'], desktop],
  ['allow-location check', 'node', ['scripts/check-allow-locations.mjs', '.'], repo],
];

for (const [name, cmd, args, cwd] of steps) {
  console.log(`\n== ${name}`);
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  const code = r.status ?? 1;
  if (code !== 0) {
    console.error(`\ndesktop:check failed at "${name}" with exit code ${code}`);
    process.exit(code);
  }
}
console.log('\ndesktop:check: all steps passed');
