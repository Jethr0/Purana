// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with: node --test scripts/check-workspace-targets.node-test.mjs
// Feeds saved `cargo metadata` JSON to the script; it never calls cargo.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkWorkspaceTargets } from './check-workspace-targets.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-workspace-targets.mjs');
const dir = mkdtempSync(join(tmpdir(), 'workspace-targets-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const ROOT = '/repo';
const pkg = (name, folder, over = {}) => ({
  name,
  source: null,
  manifest_path: `${ROOT}/${folder}/Cargo.toml`,
  targets: [{ name, kind: ['lib'], src_path: `${ROOT}/${folder}/src/lib.rs` }],
  ...over,
});
const good = () => [pkg('world-fs', 'crates/world-fs'), pkg('purana-desktop', 'apps/desktop/src-tauri')];
let n = 0;
function run(noDepsPackages, fullPackages = noDepsPackages) {
  const a = join(dir, `a${n}.json`);
  const b = join(dir, `b${n++}.json`);
  writeFileSync(a, JSON.stringify({ packages: noDepsPackages }));
  writeFileSync(b, JSON.stringify({ packages: fullPackages }));
  return spawnSync(process.execPath, [SCRIPT, '--no-deps-json', a, '--full-json', b], { encoding: 'utf8' });
}
// The script resolves its root from its own location, so the fixtures use a root derived from it.
const real = join(dirname(fileURLToPath(import.meta.url)), '..');
const relocate = (packages) => JSON.parse(JSON.stringify(packages).replaceAll(ROOT, real));
const runAt = (a, b) => run(relocate(a), relocate(b ?? a));

describe('check-workspace-targets', () => {
  it('passes workspace packages in crates/<name>/ and src-tauri', () => {
    assert.equal(runAt(good()).status, 0);
  });
  it('refuses a package manifest outside the allowed folders', () => {
    const r = runAt([...good(), pkg('evil', 'evil')]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('evil'), r.stderr);
  });
  it('refuses a nested crates/a/b package', () => {
    assert.equal(runAt([pkg('nested', 'crates/a/b')]).status, 1);
  });
  it('refuses a target source outside its package folder, a build script included', () => {
    for (const kind of [['lib'], ['custom-build'], ['test']]) {
      const p = pkg('a', 'crates/a', { targets: [{ name: 'x', kind, src_path: `${ROOT}/evil/x.rs` }] });
      const r = runAt([p]);
      assert.equal(r.status, 1, kind.join());
      assert.ok(r.stderr.includes('outside the package folder'), r.stderr);
    }
  });
  it('refuses a path dependency outside the allowed folders', () => {
    const r = runAt(good(), [...good(), pkg('evil', 'evil')]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('path package'), r.stderr);
  });
  it('ignores registry packages', () => {
    const reg = { name: 'serde', source: 'registry+https://github.com/rust-lang/crates.io-index', manifest_path: '/home/u/.cargo/registry/serde/Cargo.toml', targets: [] };
    assert.equal(runAt(good(), [...good(), reg]).status, 0);
  });
  it('compares real paths: a link out of the package folder is refused, an unresolvable path is refused', () => {
    const noDeps = { packages: [pkg('a', 'crates/a')] };
    const linked = (p) => (p.endsWith('src/lib.rs') ? `${ROOT}/evil/x.rs` : p);
    const v = checkWorkspaceTargets(ROOT, noDeps, noDeps, linked);
    assert.ok(v.some((m) => m.includes('outside the package folder')), v.join('\n'));
    const broken = () => {
      throw new Error('ENOENT');
    };
    assert.ok(checkWorkspaceTargets(ROOT, noDeps, noDeps, broken).some((m) => m.includes('cannot resolve')));
    assert.deepEqual(checkWorkspaceTargets(ROOT, noDeps, noDeps, (p) => p), []);
  });
});
