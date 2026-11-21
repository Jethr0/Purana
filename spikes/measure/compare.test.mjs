// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { evaluate, renderTable } from './compare.mjs';
import { parseFootprint, parseSmapsRollup } from './measure.mjs';

const MB = 1024 * 1024;
const meas = (shell, over = {}) => ({
  shell,
  os: 'macos',
  installerBytes: 100 * MB,
  idleMemoryBytes: 400 * MB,
  result: {
    shell,
    os: 'macos',
    entries: 10000,
    coldRebuildMs: 12000,
    editMs: 50,
    imageLoaded: true,
    contract: { passed: 30, failed: 0, failures: [] },
    ...(over.result ?? {}),
  },
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'result')),
});
const tauri = (over) => meas('tauri', over);
const electron = () => meas('electron', { installerBytes: 400 * MB, idleMemoryBytes: 800 * MB, result: { contract: undefined } });
const check = (r, name) => r.checks.find((c) => c.name === name);

describe('evaluate', () => {
  it('passes a good pair with six checks', () => {
    const r = evaluate(tauri(), electron());
    expect(r.pass).toBe(true);
    expect(r.checks).toHaveLength(7);
    expect(r.checks.every((c) => c.pass)).toBe(true);
  });

  it('installer at exactly 25% passes, 25.1% fails', () => {
    const e = electron();
    expect(evaluate(tauri({ installerBytes: e.installerBytes * 0.25 }), e).pass).toBe(true);
    const r = evaluate(tauri({ installerBytes: e.installerBytes * 0.251 }), e);
    expect(r.pass).toBe(false);
    expect(check(r, 'installerBytes').pass).toBe(false);
  });

  it('memory at exactly 50% passes, above fails', () => {
    const e = electron();
    expect(evaluate(tauri({ idleMemoryBytes: e.idleMemoryBytes * 0.5 }), e).pass).toBe(true);
    expect(evaluate(tauri({ idleMemoryBytes: e.idleMemoryBytes * 0.5 + 1 }), e).pass).toBe(false);
  });

  it('editMs 200 fails (strict), 199.9 passes', () => {
    expect(check(evaluate(tauri({ result: { editMs: 200 } }), electron()), 'editMs').pass).toBe(false);
    expect(check(evaluate(tauri({ result: { editMs: 199.9 } }), electron()), 'editMs').pass).toBe(true);
  });

  it('coldRebuildMs 30000 fails (strict)', () => {
    expect(check(evaluate(tauri({ result: { coldRebuildMs: 30000 } }), electron()), 'coldRebuildMs').pass).toBe(false);
  });

  it('missing contract fails; failures fail', () => {
    expect(check(evaluate(tauri({ result: { contract: undefined } }), electron()), 'contract.failed').pass).toBe(false);
    const bad = { contract: { passed: 1, failed: 1, failures: ['x'] } };
    expect(check(evaluate(tauri({ result: bad }), electron()), 'contract.failed').pass).toBe(false);
  });

  it('imageLoaded false fails', () => {
    expect(evaluate(tauri({ result: { imageLoaded: false } }), electron()).pass).toBe(false);
  });
});

describe('evaluate: robustness', () => {
  it('fails (no TypeError) when result is missing', () => {
    const r = evaluate({ ...tauri(), result: undefined }, electron());
    expect(r.pass).toBe(false);
    expect(evaluate(tauri(), { ...electron(), result: undefined }).pass).toBe(false);
  });
  it('fails when the OS differs', () => {
    const r = evaluate(tauri(), { ...electron(), os: 'linux' });
    expect(check(r, 'comparable').pass).toBe(false);
    expect(r.pass).toBe(false);
  });
  it('fails when entries differ', () => {
    const e = electron();
    e.result.entries = 5000;
    expect(check(evaluate(tauri(), e), 'comparable').pass).toBe(false);
  });
  it('contract with zero passed checks fails', () => {
    const r = evaluate(tauri({ result: { contract: { passed: 0, failed: 0, failures: [] } } }), electron());
    expect(check(r, 'contract.failed').pass).toBe(false);
  });
});

describe('memory parsers', () => {
  it('parses phys_footprint from footprint output', () => {
    const out = 'zsh [1]: 64-bit    Footprint: 1491304 B (16384 bytes per page)\n\nAuxiliary data:\n    phys_footprint: 1507688 B\n    phys_footprint_peak: 1507688 B\n';
    expect(parseFootprint(out)).toBe(1507688);
    expect(parseFootprint('nothing')).toBeUndefined();
  });
  it('parses Pss from smaps_rollup', () => {
    expect(parseSmapsRollup('Rss:   100 kB\nPss:   42 kB\nPss_Anon: 1 kB\n')).toBe(42 * 1024);
  });
});

describe('renderTable', () => {
  it('prints a markdown table with one row per check', () => {
    const t = renderTable(evaluate(tauri(), electron()));
    expect(t.split('\n').filter((l) => l.startsWith('|'))).toHaveLength(2 + 7);
  });
});
