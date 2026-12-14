// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Usage: node scripts/check-workspace-targets.mjs [--no-deps-json <file>] [--full-json <file>]
//
// Authoritative check that does not parse TOML by hand: it asks cargo what it will build. It runs
// `cargo metadata --format-version 1 --locked` (with and without `--no-deps`) at the repo root
// and fails (exit 1) if
//   - a workspace package's manifest is outside `crates/<name>/` and `apps/desktop/src-tauri/`,
//   - a target's source file (a build script included) is outside its own package's folder, or
//   - a path dependency (a package with `source == null`) lies outside those folders.
// The two JSON files let tests feed saved output instead of calling cargo.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SHELL = 'apps/desktop/src-tauri';
const posix = (p) => p.split(sep).join('/');

const inside = (parent, child) => {
  const r = relative(parent, child);
  return r !== '' && !r.startsWith('..') && !isAbsolute(r);
};

// Returns the violation strings for the two parsed `cargo metadata` documents.
// `real` resolves a path through symlinks (identity for saved JSON); a path it cannot resolve is a violation.
export function checkWorkspaceTargets(root, noDeps, full, real = (p) => p) {
  const out = [];
  const resolveReal = (p, who) => {
    try {
      return real(p);
    } catch {
      out.push(`${who}: cannot resolve ${posix(relative(root, p))}`);
      return null;
    }
  };
  const allowedDir = (dir) => {
    const rel = posix(relative(root, dir));
    return /^crates\/[^/]+$/.test(rel) || rel === SHELL;
  };
  for (const pkg of noDeps.packages ?? []) {
    const manifest = resolveReal(pkg.manifest_path, pkg.name);
    if (manifest === null) continue;
    const dir = dirname(manifest);
    if (!allowedDir(dir)) out.push(`${pkg.name}: manifest ${posix(relative(root, manifest))} is outside crates/<name>/ and ${SHELL}/`);
    for (const t of pkg.targets ?? []) {
      const src = resolveReal(t.src_path, `${pkg.name} target \`${t.name}\``);
      if (src !== null && !inside(dir, src))
        out.push(`${pkg.name}: target \`${t.name}\` (${(t.kind ?? []).join(',')}) has its source ${posix(relative(root, src))} outside the package folder`);
    }
  }
  for (const pkg of full.packages ?? []) {
    if (pkg.source != null) continue;
    const manifest = resolveReal(pkg.manifest_path, pkg.name);
    if (manifest !== null && !allowedDir(dirname(manifest)))
      out.push(`${pkg.name}: path package ${posix(relative(root, manifest))} is outside crates/<name>/ and ${SHELL}/`);
  }
  return out;
}

function metadata(root, extra) {
  const r = spawnSync('cargo', ['metadata', '--format-version', '1', '--locked', ...extra], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`cargo metadata failed (exit ${r.status}): ${r.stderr}`);
    process.exit(r.status ?? 1);
  }
  return JSON.parse(r.stdout);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  const noDepsFile = opt('--no-deps-json');
  const fullFile = opt('--full-json');
  const noDeps = noDepsFile ? JSON.parse(readFileSync(noDepsFile, 'utf8')) : metadata(root, ['--no-deps']);
  const full = fullFile ? JSON.parse(readFileSync(fullFile, 'utf8')) : metadata(root, []);
  const violations = checkWorkspaceTargets(root, noDeps, full, noDepsFile || fullFile ? undefined : realpathSync);
  for (const v of violations) console.error(v);
  if (violations.length > 0) {
    console.error(`check-workspace-targets: ${violations.length} violation(s)`);
    process.exit(1);
  }
  console.log('check-workspace-targets: ok');
}
