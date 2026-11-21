// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawnSync } from 'node:child_process';

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
  'MPL-2.0',
  'LGPL-3.0-or-later',
  'AGPL-3.0-or-later',
  'GPL-3.0-or-later',
  'CC-BY-4.0',
]);

// The root package has only devDependencies, so a root-level listing is always empty. List the
// production dependencies of every workspace package instead (pnpm merges them into one object).
// The spikes are included too: the Tauri spike ships its dependencies inside the app it measures.
const run = spawnSync('pnpm -r --filter "./packages/*" --filter "./spikes/*" licenses list --json --prod', {
  encoding: 'utf8',
  shell: true,
  maxBuffer: 64 * 1024 * 1024,
});
if (run.status !== 0) {
  console.error(run.stderr || run.stdout);
  process.exit(run.status ?? 1);
}

const text = run.stdout.trim();
// pnpm groups packages by license: { "MIT": [{ name, versions, ... }], ... }
const byLicense = text === '' ? {} : JSON.parse(text);
const checked = Object.values(byLicense).flat();
if (checked.length === 0) {
  console.error('License check found no production dependencies; the listing is broken.');
  process.exit(1);
}
const offenders = [];
for (const [license, pkgs] of Object.entries(byLicense)) {
  // A plain SPDX `A OR B` expression (no AND, no WITH) lets us pick any one alternative.
  if (!/\b(AND|WITH)\b/.test(license) && license.split(/\s+OR\s+/).some((l) => ALLOWED.has(l.replace(/^\(|\)$/g, '')))) continue;
  for (const pkg of pkgs) offenders.push(`${pkg.name}@${(pkg.versions ?? []).join(',')}: ${license}`);
}

if (offenders.length > 0) {
  console.error('Packages with licenses outside the allowlist:');
  for (const line of offenders) console.error(`  ${line}`);
  process.exit(1);
}
const summary = Object.entries(byLicense)
  .map(([license, pkgs]) => `${license}: ${pkgs.length}`)
  .join(', ');
console.log(`License check passed: ${checked.length} production dependencies (${summary}).`);
for (const pkg of checked) console.log(`  ${pkg.name}@${(pkg.versions ?? []).join(',')}: ${pkg.license}`);
