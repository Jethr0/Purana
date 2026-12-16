// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { appPidFrom, assertHelperAttributed, bundleExecutablePath, collectTree, isComparable, openArgs, parseCli, parseFootprint, parseResponsiblePid, parseSmapsRollup, peakOf, resolveBundle, snapshotFrom, withResponsible } from './measure.mjs';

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
    expect(() => withResponsible([helper], 'darwin', () => ({ status: 1, stdout: '', stderr: 'Must be root' }), new Map(), () => true)).toThrow(/root/);
  });
  it('fails closed when launchctl cannot start or prints no responsible pid', () => {
    expect(() => withResponsible([helper], 'darwin', () => ({ error: new Error('ENOENT'), status: null, stdout: '' }), new Map(), () => true)).toThrow(/root/);
    expect(() => withResponsible([helper], 'darwin', ok('nothing useful'), new Map())).toThrow(/responsible pid/);
  });
});

describe('withResponsible extras', () => {
  const helper = proc(30, 1, WK, { start: 7 });
  it('skips a helper that exited between ps and launchctl', () => {
    const rows = withResponsible([helper], 'darwin', () => ({ status: 1, stdout: '' }), new Map(), () => false);
    expect(rows[0].responsible).toBeUndefined();
  });
  it('still throws when the helper is alive', () => {
    expect(() => withResponsible([helper], 'darwin', () => ({ status: 1, stdout: '' }), new Map(), () => true)).toThrow(/root/);
  });
});

describe('snapshotFrom', () => {
  const rows = [proc(10, 1, 'app'), proc(30, 1, WK)];
  it('never queries launchctl for a non-tauri shell', () => {
    const run = () => { throw new Error('must not run'); };
    expect(snapshotFrom(rows, 10, 'headless', true, 'darwin', run, new Map()).map((p) => p.pid)).toEqual([10]);
  });
  it('queries launchctl for the tauri shell', () => {
    const run = () => ({ status: 0, stdout: 'responsible pid = 10' });
    expect(snapshotFrom(rows, 10, 'tauri', true, 'darwin', run, new Map()).map((p) => p.pid).sort()).toEqual([10, 30]);
  });
});

describe('assertHelperAttributed', () => {
  it('throws on macOS tauri when no WebKit helper is in the tree', () => {
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'tauri', 'darwin')).toThrow(/WebKit/);
    expect(() => assertHelperAttributed([proc(10, 1, 'app'), proc(30, 1, WK)], 'tauri', 'darwin')).not.toThrow();
    expect(() => assertHelperAttributed([proc(10, 1, 'app'), proc(31, 1, 'com.apple.WebKit.Networking')], 'tauri', 'darwin')).toThrow(/WebContent/);
  });
  it('does not apply to other platforms or shells', () => {
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'tauri', 'linux')).not.toThrow();
    expect(() => assertHelperAttributed([proc(10, 1, 'app')], 'headless', 'darwin')).not.toThrow();
  });
});

describe('isComparable', () => {
  const a = { os: 'macos', arch: 'arm64', buildMode: 'release', result: { entries: 10000 } };
  it('requires the same os, architecture and build mode', () => {
    expect(isComparable(a, { ...a })).toBe(true);
    expect(isComparable(a, { ...a, arch: 'x64' })).toBe(false);
    expect(isComparable(a, { ...a, buildMode: 'debug' })).toBe(false);
    expect(isComparable(a, { ...a, os: 'linux' })).toBe(false);
  });
  it('requires the same world size', () => {
    expect(isComparable(a, { ...a, result: { entries: 500 } })).toBe(false);
  });
  it('is false when entries are missing', () => {
    expect(isComparable(a, { ...a, result: {} })).toBe(false);
    expect(isComparable({ ...a, result: undefined }, { ...a, result: undefined })).toBe(false);
  });
  it('is false when either side lacks architecture or build mode', () => {
    expect(isComparable(a, { os: 'macos' })).toBe(false);
    expect(isComparable({ os: 'macos', arch: 'arm64', result: a.result }, { os: 'macos', arch: 'arm64' })).toBe(false);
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
    expect(parseCli([...base, '--build', 'release'], 'linux').mode).toBe('app');
    expect(parseCli([...base, '--build', 'release', '--peak'], 'linux').peak).toBe(true);
    expect(parseCli([...base, '--build', 'debug'], 'linux').buildMode).toBe('debug');
  });
  it('requires --build in both modes', () => {
    const base = ['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o'];
    expect(() => parseCli(base, 'linux')).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/purana', '--', 'x'])).toThrow(/Usage/);
  });
  it('refuses a build mode that contradicts the binary path', () => {
    const mk = (app, build) => ['--shell', 'tauri', '--app', app, '--installer', 'i', '--world', 'w', '--out', 'o', '--build', build];
    expect(() => parseCli(mk('target/debug/purana', 'release'), 'linux')).toThrow(/debug/);
    expect(() => parseCli(mk('target\\release\\purana.exe', 'debug'), 'win32')).toThrow(/release/);
    expect(() => parseCli(['--command', 'target/debug/purana', '--build', 'release', '--', 'x'])).toThrow(/debug/);
    expect(parseCli(mk('target/debug/purana', 'debug'), 'linux').buildMode).toBe('debug');
  });
  it('checks the profile of triple and universal bundle paths', () => {
    expect(() => parseCli(['--command', 'target/aarch64-apple-darwin/release/purana', '--build', 'debug', '--', 'x'])).toThrow(/release/);
    expect(() => parseCli(['--command', 'target/universal-apple-darwin/release/bundle/macos/Purana.app/Contents/MacOS/purana', '--build', 'debug', '--', 'x'])).toThrow(/release/);
    expect(() => parseCli(['--command', 'C:\\x\\Target\\x86_64-pc-windows-msvc\\Debug\\purana.exe', '--build', 'release', '--', 'x'])).toThrow(/debug/i);
    expect(parseCli(['--command', 'target/aarch64-apple-darwin/release/purana', '--build', 'release', '--', 'x']).buildMode).toBe('release');
  });
  it('records the build mode in command mode', () => {
    expect(parseCli(['--command', '/bin/purana', '--build', 'release', '--', 'x']).buildMode).toBe('release');
  });
  it('rejects stray positionals and options of the other mode', () => {
    const base = ['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'release'];
    expect(() => parseCli([...base, 'stray'], 'linux')).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/p', '--build', 'release', '--app', 'a', '--', 'x'])).toThrow(/Usage/);
    expect(() => parseCli(['--command', '/bin/p', '--build', 'release', '--peak', '--', 'x'])).toThrow(/Usage/);
  });
  it('rejects a missing option and a bad build mode', () => {
    expect(() => parseCli(['--shell', 'tauri'])).toThrow(/Usage/);
    expect(() => parseCli(['--shell', 'tauri', '--app', 'a', '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'fast'])).toThrow(/Usage/);
  });
  it('refuses a bare executable on macOS and says why', () => {
    const mk = (app) => ['--shell', 'tauri', '--app', app, '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'release'];
    expect(() => parseCli(mk('target/release/tauri-shell'), 'darwin')).toThrow(/\.app bundle.*responsible/s);
    expect(parseCli(mk('target/release/bundle/macos/Spike.app'), 'darwin').app).toBe('target/release/bundle/macos/Spike.app');
    expect(parseCli(mk('target/release/bundle/macos/Spike.app/'), 'darwin').mode).toBe('app');
    expect(parseCli(mk('target/release/tauri-shell'), 'linux').mode).toBe('app');
  });
});

describe('macOS bundle launch', () => {
  it('maps a bundle and its CFBundleExecutable to the executable path', () => {
    expect(bundleExecutablePath('/x/Spike World.app', 'tauri-shell')).toBe('/x/Spike World.app/Contents/MacOS/tauri-shell');
    expect(bundleExecutablePath('/x/Spike.app/', 'tauri-shell')).toBe('/x/Spike.app/Contents/MacOS/tauri-shell');
  });
  it('builds open arguments that pass the environment explicitly', () => {
    expect(openArgs('/x/Spike.app', { A: '1', B: 'two words' })).toEqual(['-n', '-W', '--env', 'A=1', '--env', 'B=two words', '/x/Spike.app']);
    expect(openArgs('/x/Spike.app', { A: '1' }, '/t/app.stderr')).toEqual(['-n', '-W', '--stderr', '/t/app.stderr', '--env', 'A=1', '/x/Spike.app']);
  });
  it('chooses the app pid: the executable path, started after the launch', () => {
    const exe = '/x/Spike.app/Contents/MacOS/tauri-shell';
    const procs = [
      proc(100, 1, exe, { start: 1000 }), // an older instance, before the launch
      proc(200, 1, exe, { start: 5000 }), // ours
      proc(300, 1, '/other/Spike.app/Contents/MacOS/tauri-shell', { start: 5000 }),
      proc(400, 200, WK, { start: 5100 }),
    ];
    expect(appPidFrom(procs, exe, 4000)).toBe(200);
    expect(appPidFrom(procs, exe, 6000)).toBeUndefined();
    expect(appPidFrom([], exe, 0)).toBeUndefined();
  });
  it('takes the newest start when several match, and tolerates ps second resolution', () => {
    const exe = '/x/Spike.app/Contents/MacOS/tauri-shell';
    expect(appPidFrom([proc(1, 1, exe, { start: 5000 }), proc(2, 1, exe, { start: 7000 })], exe, 4000)).toBe(2);
    expect(appPidFrom([proc(3, 1, exe, { start: 4000 })], exe, 4900)).toBe(3);
  });
  it('excludes pids that were already running before the launch', () => {
    const exe = '/x/Spike.app/Contents/MacOS/tauri-shell';
    const procs = [proc(1, 1, exe, { start: 5000 }), proc(2, 1, exe, { start: 5000 })];
    expect(appPidFrom(procs, exe, 4000, new Set([2]))).toBe(1);
    expect(appPidFrom(procs, exe, 4000, new Set([1, 2]))).toBeUndefined();
  });
  it('resolves a relative bundle path to the absolute real path that ps reports', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'measure-test-')));
    const bundle = join(dir, 'Spike.app');
    mkdirSync(bundle);
    const rel = relative(process.cwd(), bundle);
    try {
      expect(resolveBundle(rel)).toBe(bundle);
      expect(resolveBundle(`${bundle}/`)).toBe(bundle);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('refuses a bundle path with non-ASCII characters (ps escapes them)', () => {
    const mk = (app) => ['--shell', 'tauri', '--app', app, '--installer', 'i', '--world', 'w', '--out', 'o', '--build', 'release'];
    expect(() => parseCli(mk('/x/C\u00f4te/Spike.app'), 'darwin')).toThrow(/ASCII/);
    expect(() => resolveBundle('/x/C\u00f4te/Spike.app')).toThrow(/ASCII/);
  });
});
