// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { assertHelperAttributed, collectTree, isComparable, parseCli, parseFootprint, parseResponsiblePid, parseSmapsRollup, peakOf, withResponsible } from './measure.mjs';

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

const proc = (pid, ppid, name, extra = {}) => ({ pid, ppid, bytes: 0, start: 0, name, ...extra });
const WK = '/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent';

describe('collectTree', () => {
  it('walks children of the root', () => {
    const procs = [proc(1, 0, 'launchd'), proc(10, 1, 'app'), proc(11, 10, 'child'), proc(12, 11, 'grandchild'), proc(20, 1, 'other')];
    expect(collectTree(procs, 10, 'tauri', 'linux').map((p) => p.pid).sort()).toEqual([10, 11, 12]);
  });
  it('attributes WebKit helpers by responsible pid on macOS, not by start time', () => {
    const procs = [
      proc(10, 1, 'app'),
      proc(30, 1, WK, { start: 5000, responsible: 10 }), // ours
      proc(31, 1, WK, { start: 5000, responsible: 99 }), // another app, started during the run
      proc(32, 1, WK, { start: 100 }), // no responsible pid known
    ];
    expect(collectTree(procs, 10, 'tauri', 'darwin').map((p) => p.pid).sort()).toEqual([10, 30]);
  });
  it('ignores WebKit helpers off macOS', () => {
    const procs = [proc(10, 1, 'app'), proc(30, 1, WK, { responsible: 10 })];
    expect(collectTree(procs, 10, 'tauri', 'linux').map((p) => p.pid)).toEqual([10]);
  });
});

describe('parseResponsiblePid', () => {
  it('reads the responsible pid', () => {
    expect(parseResponsiblePid('x = y\n\tresponsible pid = 4242\n')).toBe(4242);
    expect(parseResponsiblePid('nothing')).toBeUndefined();
  });
});

describe('withResponsible', () => {
  const helper = proc(30, 1, WK, { start: 7 });
  const ok = (text) => () => ({ status: 0, stdout: text });
  it('adds the responsible pid to WebKit helpers only, and caches per pid', () => {
    let calls = 0;
    const run = () => { calls++; return { status: 0, stdout: 'responsible pid = 10\n' }; };
    const cache = new Map();
    const rows = [proc(10, 1, 'app'), helper];
    expect(withResponsible(rows, 'darwin', run, cache)[1].responsible).toBe(10);
    withResponsible(rows, 'darwin', run, cache);
    expect(calls).toBe(1);
    expect(withResponsible(rows, 'darwin', run, cache)[0].responsible).toBeUndefined();
  });
  it('leaves rows alone off macOS', () => {
    const rows = [helper];
    expect(withResponsible(rows, 'linux', () => { throw new Error('no'); })).toBe(rows);
  });
  it('fails closed when launchctl exits non-zero (it needs root)', () => {
    expect(() => withResponsible([helper], 'darwin', () => ({ status: 1, stdout: '', stderr: 'Must be root' }), new Map())).toThrow(/root/);
  });
  it('fails closed when launchctl cannot start or prints no responsible pid', () => {
    expect(() => withResponsible([helper], 'darwin', () => ({ error: new Error('ENOENT'), status: null, stdout: '' }), new Map())).toThrow(/root/);
    expect(() => withResponsible([helper], 'darwin', ok('nothing useful'), new Map())).toThrow(/responsible pid/);
  });
});

describe('assertHelperAttributed', () => {
  it('throws on macOS tauri when no WebKit helper is in the tree', () => {
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'tauri', 'darwin')).toThrow(/WebKit/);
    expect(() => assertHelperAttributed([proc(10, 1, 'app'), proc(30, 1, WK)], 'tauri', 'darwin')).not.toThrow();
  });
  it('does not apply to other platforms or shells', () => {
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'tauri', 'linux')).not.toThrow();
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'headless', 'darwin')).not.toThrow();
  });
});

describe('isComparable', () => {
  const a = { os: 'macos', arch: 'arm64', buildMode: 'release' };
  it('requires the same os, architecture and build mode', () => {
    expect(isComparable(a, { ...a })).toBe(true);
    expect(isComparable(a, { ...a, arch: 'x64' })).toBe(false);
    expect(isComparable(a, { ...a, buildMode: 'debug' })).toBe(false);
    expect(isComparable(a, { ...a, os: 'linux' })).toBe(false);
  });
  it('is false when either side lacks architecture or build mode', () => {
    expect(isComparable(a, { os: 'macos' })).toBe(false);
    expect(isComparable({ os: 'macos', arch: 'arm64' }, { os: 'macos', arch: 'arm64' })).toBe(false);
  });
});

describe('peakOf', () => {
  it('reports the peak and count of a series', () => {
    expect(peakOf([5, 9, 7])).toEqual({ peak: 9, count: 3 });
    expect(peakOf([])).toEqual({ peak: 0, count: 0 });
  });
});

describe('parseCli', () => {
  it('parses --command with arguments after --', () => {
    const c = parseCli(['--command', '/bin/purana', '--build', 'release', '--', 'index', '--rebuild', '--world', 'w']);
    expect(c).toMatchObject({ mode: 'command', command: '/bin/purana', args: ['index', '--rebuild', '--world', 'w'] });
  });
  it('parses the app modes', () => {
    const base = ['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o'];
    expect(parseCli([...base, '--build', 'release']).mode).toBe('app');
    expect(parseCli([...base, '--build', 'release', '--peak']).peak).toBe(true);
    expect(parseCli([...base, '--build', 'debug']).buildMode).toBe('debug');
  });
  it('requires --build in both modes', () => {
    const base = ['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o'];
    expect(() => parseCli(base)).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/purana', '--', 'x'])).toThrow(/Usage/);
  });
  it('refuses a build mode that contradicts the binary path', () => {
    const mk = (app, build) => ['--shell', 'tauri', '--app', app, '--installer', 'i', '--world', 'w', '--out', 'o', '--build', build];
    expect(() => parseCli(mk('target/debug/purana', 'release'))).toThrow(/debug/);
    expect(() => parseCli(mk('target\\release\\purana.exe', 'debug'))).toThrow(/release/);
    expect(() => parseCli(['--command', 'target/debug/purana', '--build', 'release', '--', 'x'])).toThrow(/debug/);
    expect(parseCli(mk('target/debug/purana', 'debug')).buildMode).toBe('debug');
  });
  it('records the build mode in command mode', () => {
    expect(parseCli(['--command', '/bin/purana', '--build', 'release', '--', 'x']).buildMode).toBe('release');
  });
  it('rejects stray positionals and options of the other mode', () => {
    const base = ['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'release'];
    expect(() => parseCli([...base, 'stray'])).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/p', '--build', 'release', '--app', 'a', '--', 'x'])).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/p', '--build', 'release', '--peak', '--', 'x'])).toThrow(/Usage/);
  });
  it('rejects a missing option and a bad build mode', () => {
    expect(() => parseCli(['--shell', 'tauri'])).toThrow(/Usage/);
    expect(() => parseCli(['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'fast'])).toThrow(/Usage/);
  });
});
