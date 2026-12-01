#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Evaluates the spec §7 gates for a Tauri Measurement against the Electron baseline's.
// Usage: node spikes/measure/compare.mjs --tauri <file> --electron <file> [--table <file>]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

/** @param {any} tauri @param {any} electron */
export function evaluate(tauri, electron) {
  if (!tauri?.result || !electron?.result) {
    return { pass: false, checks: [{ name: 'result', value: 0, limit: 1, pass: false }] };
  }
  const contract = tauri.result.contract;
  const checks = [
    { name: 'coldRebuildMs', value: tauri.result.coldRebuildMs, limit: 30000, pass: tauri.result.coldRebuildMs < 30000 },
    { name: 'editMs', value: tauri.result.editMs, limit: 200, pass: tauri.result.editMs < 200 },
    {
      name: 'installerBytes',
      value: tauri.installerBytes,
      limit: 0.25 * electron.installerBytes,
      pass: tauri.installerBytes <= 0.25 * electron.installerBytes,
    },
    {
      name: 'idleMemoryBytes',
      value: tauri.idleMemoryBytes,
      limit: 0.5 * electron.idleMemoryBytes,
      pass: tauri.idleMemoryBytes <= 0.5 * electron.idleMemoryBytes,
    },
    // A missing contract report is a failure (value -1 = not run); so is a run that executed no checks.
    {
      name: 'contract.failed',
      value: contract ? contract.failed : -1,
      limit: 0,
      pass: contract?.failed === 0 && contract.passed > 0,
    },
    { name: 'imageLoaded', value: tauri.result.imageLoaded ? 1 : 0, limit: 1, pass: tauri.result.imageLoaded === true },
    // The two sides must have been measured on the same OS with the same world size.
    {
      name: 'comparable',
      value: tauri.os === electron.os && tauri.result.entries === electron.result.entries ? 1 : 0,
      limit: 1,
      pass: tauri.os === electron.os && tauri.result.entries === electron.result.entries,
    },
  ];
  return { pass: checks.every((c) => c.pass), checks };
}

export function renderTable({ pass, checks }) {
  const rows = checks.map((c) => `| ${c.name} | ${c.value} | ${c.limit} | ${c.pass ? 'PASS' : 'FAIL'} |`);
  return [
    '| Check | Value | Limit | Result |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    `Overall: ${pass ? 'PASS' : 'FAIL'}`,
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { tauri: { type: 'string' }, electron: { type: 'string' }, table: { type: 'string' } } });
  if (!values.tauri || !values.electron) {
    console.error('Usage: node spikes/measure/compare.mjs --tauri <file> --electron <file> [--table <file>]');
    process.exit(64);
  }
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const result = evaluate(read(values.tauri), read(values.electron));
  const table = renderTable(result);
  console.log(table);
  if (values.table) writeFileSync(values.table, table + '\n');
  process.exit(result.pass ? 0 : 1);
}
