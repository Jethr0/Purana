#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Measures one shell: scenario run (SpikeResult), optional contract run (Tauri), then an idle run whose
// whole process tree's memory is sampled (idleMemoryBytes: macOS phys_footprint, Windows private working set,
// Linux PSS; idleRssBytes: resident set). The idle run is repeated 3 times; the median launch is reported. Every run uses a FRESH copy of the pristine world.
// Usage: node spikes/measure/measure.mjs --shell tauri --app <executable, or the .app bundle on macOS> --installer <file>
//          --world <pristine dir> --out <file> --build release|debug [--contract] [--peak]
//        node spikes/measure/measure.mjs --command <executable> --build release|debug [--out <file>] -- <args...>   (headless peak memory;
//          the child's stdout goes to stderr so stdout carries only the JSON)
// Peak sampling (--peak) needs the app to create `rebuild-start` and `rebuild-end` in the directory named by the
// PURANA_SPIKE_MARKER_DIR environment variable around the rebuild. On macOS, WebKit helpers are attributed by
// responsible pid, which needs root for `launchctl procinfo` (see parseResponsiblePid). Run the measurement as the
// normal user and prime sudo first (`sudo -v`): only `sudo -n launchctl procinfo` runs as root, so the app under test,
// its WebKit helpers, tmpdir and HOME are not root's. Running the whole script under sudo also works but measures a root app.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const OS = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
const round1 = (n) => Math.round(n * 10) / 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const IDLE_SETTLE_MS = 30_000;

// ---------- process table ----------

/** @returns {{pid:number, ppid:number, bytes:number, start:number, name:string}[]} */
export function listProcesses() {
  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CreationDate,Name | ConvertTo-Json -Compress'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const rows = JSON.parse(ps.stdout);
    return (Array.isArray(rows) ? rows : [rows]).map((r) => ({
      pid: r.ProcessId,
      ppid: r.ParentProcessId,
      bytes: Number(r.WorkingSetSize ?? 0),
      start: new Date(r.CreationDate).getTime(),
      name: r.Name,
    }));
  }
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,lstart=,comm='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 64 * 1024 * 1024,
  });
  const re = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.*)$/;
  const out = [];
  for (const line of ps.stdout.split('\n')) {
    const m = re.exec(line);
    if (m) out.push({ pid: +m[1], ppid: +m[2], bytes: +m[3] * 1024, start: new Date(m[4]).getTime(), name: m[5] });
  }
  return out;
}

/**
 * Responsible pid of a macOS process: the pid launchd holds as the one the process runs on behalf of.
 * Source: `launchctl procinfo <pid>`, expected to print a "responsible pid = N" line. WebKit's WebContent,
 * Networking and GPU helpers are spawned by launchd, so their parent is launchd and only the responsible pid
 * ties them to the app that asked for them.
 * Verified by hand on 2026-12-16 (macOS, a Tauri 2 app, `sudo launchctl procinfo <pid>`):
 *  - The output has a line `responsible pid = N` (also `responsible unique pid = N` and `responsible path = ...`).
 *  - `launchctl procinfo` needs root: unprivileged it prints "This subcommand requires root privileges: procinfo".
 *  - Run 1, the app executable spawned directly from a terminal: the app and its WebKit GPU, Networking and WebContent
 *    helpers all reported the terminal host process as responsible pid. Helpers are then attributed to the terminal, and
 *    this harness would never count them. So on macOS the app must not be spawned directly.
 *  - Run 2, the same binary wrapped in an app bundle and started with `open -n --env K=V <bundle>` (LaunchServices): the
 *    app reported itself as responsible pid and all three helpers reported the app's pid. The harness therefore
 *    launches a bundle this way and finds the app pid itself (see appPidFrom).
 */
export function parseResponsiblePid(text) {
  const m = /responsible pid\s*=\s*(\d+)/i.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** The executable inside a macOS app bundle, given its CFBundleExecutable. */
export function bundleExecutablePath(bundle, executable) {
  return join(bundle.replace(/\/+$/, ''), 'Contents', 'MacOS', executable);
}

const NON_ASCII = /[\u0080-\uffff]/;
const nonAsciiMessage = (p) => `the bundle path ${p} has non-ASCII characters: ps escapes them, so the app process could not be found. Move the bundle to an ASCII-only path`;

/** The absolute real path of a bundle: `ps` reports resolved paths (/tmp is /private/tmp), so a relative or symlinked one never matches. */
export function resolveBundle(app) {
  if (NON_ASCII.test(app)) throw new Error(nonAsciiMessage(app));
  const real = realpathSync(app);
  if (NON_ASCII.test(real)) throw new Error(nonAsciiMessage(real));
  return real;
}

/**
 * Arguments for `open`: a new instance, wait for it to quit, the app's stderr to a file, and the environment passed
 * explicitly (`open` does not inherit it; `--env` needs macOS 13 or later).
 */
export function openArgs(bundle, env, stderrFile) {
  return ['-n', '-W', ...(stderrFile ? ['--stderr', stderrFile] : []), ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), bundle];
}

/**
 * The app's pid among a process table: the newest process whose executable path is `exePath` and that started at or after
 * the launch and is not in `exclude` (pids already running before it). `ps` start times have one-second resolution, so the launch time is rounded down to the second.
 */
export function appPidFrom(procs, exePath, launchedAtMs, exclude = new Set()) {
  const since = Math.floor(launchedAtMs / 1000) * 1000;
  const found = procs.filter((p) => p.name === exePath && p.start >= since && !exclude.has(p.pid));
  found.sort((a, b) => b.start - a.start || b.pid - a.pid);
  return found[0]?.pid;
}

const isWebKitHelper = (p) => /com\.apple\.WebKit\./.test(p.name);

const responsibleCache = new Map();

/** Runs launchctl as root: directly when already root, else through `sudo -n` (cached credential, never prompts). */
function runLaunchctl(cmd, args, opts) {
  if (typeof process.getuid === 'function' && process.getuid() !== 0) return spawnSync('sudo', ['-n', cmd, ...args], opts);
  return spawnSync(cmd, args, opts);
}

const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/**
 * Adds `responsible` to WebKit helper rows on macOS; other rows and platforms are returned unchanged.
 * A helper that exited between `ps` and `launchctl` is skipped (it cannot be ours any more).
 * Fails closed: throws if launchctl cannot be run, exits non-zero (it needs root) or prints no responsible pid for
 * a WebKit helper, because dropping helpers would understate the app's memory. Results are cached per pid and
 * start time (`cache`) so each tick does not re-run launchctl for every helper on the machine.
 */
export function withResponsible(procs, platform = process.platform, run = runLaunchctl, cache = responsibleCache, alive = pidAlive) {
  if (platform !== 'darwin') return procs;
  return procs.map((p) => {
    if (!isWebKitHelper(p)) return p;
    const key = `${p.pid}:${p.start}`;
    if (!cache.has(key)) {
      const r = run('launchctl', ['procinfo', String(p.pid)], { encoding: 'utf8' });
      if (r.error || r.status !== 0) {
        if (!alive(p.pid)) return p;
        throw new Error(`launchctl procinfo ${p.pid} failed (${r.error?.message ?? `exit ${r.status}`}): this run needs root, or another source of the responsible pid. ${r.stderr ?? ''}`.trim());
      }
      const responsible = parseResponsiblePid(r.stdout ?? '');
      if (responsible === undefined) throw new Error(`launchctl procinfo ${p.pid} printed no "responsible pid" line: this run needs root, or another source of the responsible pid`);
      cache.set(key, responsible);
    }
    return { ...p, responsible: cache.get(key) };
  });
}

/**
 * The root's process tree, plus (Tauri on macOS) WebKit helper processes whose responsible pid is in the tree.
 * Helpers of other apps that started during the run are not counted; a helper with no known responsible pid is left out.
 */
export function collectTree(procs, rootPid, shell, platform = process.platform) {
  const byParent = new Map();
  for (const p of procs) byParent.set(p.ppid, [...(byParent.get(p.ppid) ?? []), p]);
  const picked = new Map();
  const walk = (pid) => {
    for (const c of byParent.get(pid) ?? []) {
      if (!picked.has(c.pid)) { picked.set(c.pid, c); walk(c.pid); }
    }
  };
  const root = procs.find((p) => p.pid === rootPid);
  if (root) picked.set(root.pid, root);
  walk(rootPid);
  if (platform === 'darwin' && shell === 'tauri') {
    for (const p of procs) if (isWebKitHelper(p) && p.responsible !== undefined && picked.has(p.responsible)) picked.set(p.pid, p);
  }
  return [...picked.values()];
}

/** On macOS with the Tauri shell the tree must contain at least one WebKit helper, or the figure would leave out the web view. */
export function assertHelperAttributed(tree, shell, platform = process.platform) {
  if (platform === 'darwin' && shell === 'tauri' && !tree.some((p) => /com\.apple\.WebKit\.WebContent/.test(p.name))) {
    throw new Error('no WebKit WebContent helper process is attributed to the app: the web view memory would be missing from the measurement');
  }
}

/** Responsible pids are only needed to attribute WebKit helpers to the Tauri app, so other shells never query launchctl. */
export function snapshotFrom(procs, rootPid, shell, requireHelper = true, platform = process.platform, run = runLaunchctl, cache = responsibleCache) {
  const tree = collectTree(shell === 'tauri' ? withResponsible(procs, platform, run, cache) : procs, rootPid, shell, platform);
  if (requireHelper) assertHelperAttributed(tree, shell, platform);
  return tree;
}

function snapshotTree(rootPid, shell, requireHelper = true) {
  return snapshotFrom(listProcesses(), rootPid, shell, requireHelper);
}

/**
 * Two measurements compare only when OS, architecture, build mode (release or debug) and world size (result.entries) all match and are known.
 * A record without arch or buildMode (the old docs/decisions/0002-desktop-shell-data/tauri.json) is never comparable.
 * B4 is the consumer: it must call this before setting any `comparable` flag.
 */
export function isComparable(a, b) {
  return Boolean(a.os && a.arch && a.buildMode)
    && a.result?.entries !== undefined && a.result.entries === b.result?.entries
    && a.os === b.os && a.arch === b.arch && a.buildMode === b.buildMode;
}

/** Peak of a series of total-memory samples (bytes). */
export function peakOf(series) {
  return { peak: series.length ? Math.max(...series) : 0, count: series.length };
}

const USAGE = 'Usage: node spikes/measure/measure.mjs --shell tauri --app <executable, or the .app bundle on macOS> --installer <file> --world <dir> --out <file> --build release|debug [--contract] [--peak]\n'
  + '       node spikes/measure/measure.mjs --command <executable> --build release|debug [--out <file>] -- <args...>';

/** Refuses a build mode that contradicts the binary's path (a cargo target folder names its profile). */
function checkBuildAgainstPath(exe, mode) {
  const p = exe.replace(/\\/g, '/');
  // cargo puts --target builds under target/<triple>/<profile>/ and Tauri universal bundles under target/universal-apple-darwin/<profile>/
  const m = /\/target\/(?:[^/]+\/)?(release|debug)\//i.exec(`/${p}`);
  const found = m?.[1].toLowerCase();
  if (found && found !== mode) throw new Error(`--build ${mode} but the binary path is under a ${found} target folder\n${USAGE}`);
}

/** @returns {{mode:'app'|'command', [k:string]:any}} Throws the usage text on bad input. */
export function parseCli(argv, platform = process.platform) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        shell: { type: 'string' }, app: { type: 'string' }, installer: { type: 'string' },
        world: { type: 'string' }, out: { type: 'string' }, contract: { type: 'boolean', default: false },
        peak: { type: 'boolean', default: false }, build: { type: 'string' },
        command: { type: 'string' },
      },
    });
  } catch (e) { throw new Error(`${e.message}\n${USAGE}`, { cause: e }); }
  const v = parsed.values;
  if (!['release', 'debug'].includes(v.build)) throw new Error(USAGE);
  if (v.command) {
    if (v.shell || v.app || v.installer || v.world || v.contract || v.peak) throw new Error(USAGE);
    checkBuildAgainstPath(v.command, v.build);
    return { mode: 'command', command: v.command, args: parsed.positionals, out: v.out, buildMode: v.build };
  }
  if (v.shell !== 'tauri' || !v.app || !v.installer || !v.world || !v.out || parsed.positionals.length > 0) throw new Error(USAGE);
  if (platform === 'darwin' && NON_ASCII.test(v.app)) throw new Error(nonAsciiMessage(v.app));
  if (platform === 'darwin' && !/\.app\/?$/.test(v.app)) {
    throw new Error(`--app must be a .app bundle on macOS: the app has to be started through LaunchServices (open), because an executable spawned directly makes its WebKit helpers report the spawning terminal as their responsible pid, and they would not be counted\n${USAGE}`);
  }
  checkBuildAgainstPath(v.app, v.build);
  return { mode: 'app', shell: v.shell, app: v.app, installer: v.installer, world: v.world, out: v.out, contract: v.contract, peak: v.peak, buildMode: v.build };
}

/**
 * The per-process "real" memory figure, in bytes, keyed by pid:
 *  - macOS: phys_footprint (what Activity Monitor's Memory column shows), via `footprint`.
 *  - Windows: private working set (Task Manager's "Memory"), Win32_PerfFormattedData_PerfProc_Process
 *    WorkingSetPrivate; shared DLL pages are not charged to every process.
 *  - Linux: PSS from /proc/<pid>/smaps_rollup (shared pages divided among their users).
 * RSS is unfit as the gate figure: it counts reclaimable allocator pages and charges shared code to every process.
 */
export function parseFootprint(text) {
  const m = /phys_footprint:\s*(\d+) B/.exec(text);
  return m ? Number(m[1]) : undefined;
}
export function parseSmapsRollup(text) {
  const m = /^Pss:\s+(\d+) kB/m.exec(text);
  return m ? Number(m[1]) * 1024 : undefined;
}
export function privateMemory(pids) {
  const out = new Map();
  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Select-Object IDProcess,WorkingSetPrivate | ConvertTo-Json -Compress'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const rows = JSON.parse(ps.stdout);
    for (const r of Array.isArray(rows) ? rows : [rows]) if (pids.includes(r.IDProcess)) out.set(r.IDProcess, Number(r.WorkingSetPrivate));
    return out;
  }
  for (const pid of pids) {
    let v;
    if (process.platform === 'darwin') {
      const r = spawnSync('footprint', ['-f', 'bytes', '--noCategories', '-p', String(pid)], { encoding: 'utf8' });
      v = parseFootprint(r.stdout ?? '');
    } else {
      try { v = parseSmapsRollup(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')); } catch { v = undefined; }
    }
    if (v !== undefined) out.set(pid, v);
  }
  return out;
}

function killTree(child, pids, appPid) {
  if (appPid !== undefined) { try { process.kill(appPid, 'SIGKILL'); } catch { /* already gone */ } }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

// ---------- running the app ----------

/** Copies the pristine world into a fresh `Spike Worlds` folder with an accented world name. */
function freshWorld(pristine) {
  const root = mkdtempSync(join(tmpdir(), 'purana-spike-'));
  const dir = join(root, 'Spike Worlds', 'C\u00f4te Bris\u00e9e');
  mkdirSync(dirname(dir), { recursive: true });
  cpSync(pristine, dir, { recursive: true });
  return { root, dir };
}

/**
 * Starts the app. On macOS `app` is a .app bundle started with `open -n -W` so LaunchServices makes the app its own
 * responsible process; `child` is then the `open` process (it exits when the app quits) and `rootPid` is the app's pid,
 * found by its executable path. Elsewhere `child` is the app and `rootPid` its pid.
 * On macOS the app's exit code is unknown: `exited` resolves to null when `open` exits 0, and success rests on the
 * report file alone. The app's stderr goes to `app.stderr` next to the output file.
 */
export async function launch(app, mode, world, outFile, extraEnv = {}) {
  const env = { PURANA_SPIKE_MODE: mode, PURANA_SPIKE_WORLD: world, PURANA_SPIKE_OUT: outFile, ...extraEnv };
  const mac = process.platform === 'darwin';
  const stderrFile = join(dirname(outFile), 'app.stderr');
  let bundle;
  let exePath;
  let before = new Set();
  if (mac) {
    bundle = resolveBundle(app);
    const plist = spawnSync('plutil', ['-extract', 'CFBundleExecutable', 'raw', join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    const executable = (plist.stdout ?? '').trim();
    if (plist.status !== 0 || !executable) throw new Error(`could not read CFBundleExecutable from ${bundle}/Contents/Info.plist: ${plist.stderr ?? ''}`.trim());
    exePath = bundleExecutablePath(bundle, executable);
    before = new Set(listProcesses().filter((p) => p.name === exePath).map((p) => p.pid));
  }
  const launchedAt = Date.now();
  const child = mac
    ? spawn('open', openArgs(bundle, env, stderrFile), { stdio: ['ignore', 'ignore', 'pipe'], detached: true })
    : spawn(app, [], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  const run = { child, exited: undefined, hasExited: false, launchMs: launchedAt, rootPid: child.pid, appPid: undefined };
  run.exited = new Promise((res) => {
    child.once('exit', (code) => { run.hasExited = true; res(mac && code === 0 ? null : code); });
    child.once('error', (e) => { run.hasExited = true; stderr += `spawn failed: ${e.message}`; res(-1); });
  });
  run.stderrTail = () => {
    let appErr = '';
    if (mac) { try { appErr = readFileSync(stderrFile, 'utf8').slice(-2000); } catch { /* no file yet */ } }
    return `${appErr}${stderr}`.slice(-2000);
  };
  if (mac) {
    const deadline = Date.now() + 30_000;
    while (run.appPid === undefined) {
      run.appPid = appPidFrom(listProcesses(), exePath, launchedAt, before);
      if (run.appPid !== undefined) break;
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline) {
        // Never leave an app behind: stop every process running the executable that was not there before the launch.
        for (const p of listProcesses()) if (p.name === exePath && !before.has(p.pid)) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ } }
        killTree(child, []);
        throw new Error(`the app process ${exePath} did not appear after open (open --env needs macOS 13 or later): ${run.stderrTail()}`.trim());
      }
      await sleep(100);
    }
    run.rootPid = run.appPid;
  }
  return run;
}

/** Stops a run; the app pid is skipped once `open`/the app has exited, because the pid may have been reused. */
export function stopRun(run, pids) {
  killTree(run.child, pids, run.hasExited ? undefined : run.appPid);
}

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** Runs a mode that exits by itself; returns { code, report }. */
async function runToExit(app, shell, mode, pristine, label) {
  const w = freshWorld(pristine);
  const outFile = join(w.root, `${mode}.json`);
  try {
    const run = await launch(app, mode, w.dir, outFile);
    run.shell = shell;
    const code = await Promise.race([run.exited, sleep(RUN_TIMEOUT_MS).then(() => 'timeout')]);
    if (code === 'timeout') {
      let pids = [];
      try { pids = snapshotTree(run.rootPid, run.shell, false).map((p) => p.pid); } catch { /* the process group kill below still runs */ }
      stopRun(run, pids);
      throw new Error(`${label}: timed out`); }
    const report = existsSync(outFile) ? readJson(outFile) : undefined;
    if (code === 2 || (report && report.error)) throw new Error(`${label}: app reported error: ${report?.error ?? run.stderrTail()}`);
    if (code === 3) throw new Error(`${label}: app watchdog fired`);
    if (code === -1) throw new Error(`${label}: could not start: ${run.stderrTail()}`);
    return { code, report };
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
}

async function sampleIdle(app, shell, pristine) {
  const w = freshWorld(pristine);
  const outFile = join(w.root, 'idle.json');
  let run;
  let pids = [];
  try {
    run = await launch(app, 'idle', w.dir, outFile);
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    while (!existsSync(outFile)) {
      if (Date.now() > deadline) throw new Error('idle: result file never appeared');
      if (run.child.exitCode !== null || run.child.signalCode !== null) throw new Error(`idle: app exited early (launcher status ${run.child.exitCode ?? run.child.signalCode}): ${run.stderrTail()}`);
      await sleep(250);
    }
    await sleep(IDLE_SETTLE_MS);
    const samples = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(2000);
      const tree = snapshotTree(run.rootPid, shell);
      pids = tree.map((p) => p.pid);
      const priv = privateMemory(pids);
      const procs = tree.map((p) => ({ pid: p.pid, name: p.name, memoryBytes: priv.get(p.pid) ?? 0, rssBytes: p.bytes }));
      if (procs.some((p) => p.memoryBytes === 0)) throw new Error('idle: could not read private memory for every process');
      samples.push({ total: procs.reduce((s, p) => s + p.memoryBytes, 0), rss: procs.reduce((s, p) => s + p.rssBytes, 0), tree: procs });
    }
    if (samples.some((s) => s.tree.length === 0)) throw new Error(`idle: app process tree not found (exitCode ${run.child.exitCode}, stderr: ${run.stderrTail()})`);
    samples.sort((a, b) => a.total - b.total);
    const median = samples[1];
    return {
      idleMemoryBytes: median.total,
      idleRssBytes: median.rss,
      memoryBreakdown: median.tree,
      samples: samples.map((s) => s.total),
    };
  } finally {
    if (run) { stopRun(run, pids); await Promise.race([run.exited, sleep(5000)]); }
    rmSync(w.root, { recursive: true, force: true });
  }
}

// ---------- peak memory ----------

const PEAK_INTERVAL_MS = 100;

/** Samples the process tree's summed private memory every 100 ms until `done()` is true; a tick where a process's read failed is counted in `incomplete`. */
async function sampleSeries(rootPid, shell, done, active = () => true) {
  const series = [];
  let pids = [];
  let activeMs = 0;
  let incomplete = 0;
  while (!(await done())) {
    const t0 = Date.now();
    const isActive = active();
    if (isActive) {
      const tree = snapshotTree(rootPid, shell);
      pids = tree.map((p) => p.pid);
      const priv = privateMemory(pids);
      if (priv.size < pids.length) incomplete++;
      series.push([...priv.values()].reduce((s, n) => s + n, 0));
    }
    await sleep(Math.max(0, PEAK_INTERVAL_MS - (Date.now() - t0)));
    if (isActive) activeMs += Date.now() - t0;
  }
  // The 100 ms target is not met where a tick is slow (PowerShell CIM queries, launchctl per helper): report what was achieved.
  return { series, pids, incomplete, meanIntervalMs: series.length ? round1(activeMs / series.length) : 0 };
}

/**
 * Scenario run with peak sampling. The app marks the span to measure by creating `rebuild-start` and
 * `rebuild-end` in the directory named by PURANA_SPIKE_MARKER_DIR; samples are kept only between them.
 */
async function samplePeak(app, shell, pristine) {
  const w = freshWorld(pristine);
  const outFile = join(w.root, 'scenario.json');
  const markers = join(w.root, 'markers');
  mkdirSync(markers);
  let run;
  let pids = [];
  try {
    run = await launch(app, 'scenario', w.dir, outFile, { PURANA_SPIKE_MARKER_DIR: markers });
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    const ended = () => existsSync(join(markers, 'rebuild-end'));
    const started = () => existsSync(join(markers, 'rebuild-start'));
    const r = await sampleSeries(run.rootPid, shell, async () => {
      if (Date.now() > deadline) throw new Error('peak: rebuild-end marker never appeared');
      if ((run.child.exitCode !== null || run.child.signalCode !== null) && !ended()) throw new Error(`peak: app exited before rebuild-end (launcher status ${run.child.exitCode ?? run.child.signalCode}): ${run.stderrTail()}`);
      return ended();
    }, () => started() && !ended());
    pids = r.pids;
    if (r.series.length === 0) throw new Error('peak: no samples between the markers');
    if (r.incomplete > 0) throw new Error(`peak: ${r.incomplete} sample(s) could not read every process's memory, so the peak may be too low`);
    const code = await Promise.race([run.exited, sleep(60_000).then(() => 'timeout')]);
    if (code !== 0 && code !== null) throw new Error(`peak: scenario run did not exit cleanly (${code}): ${run.stderrTail()}`);
    const report = existsSync(outFile) ? readJson(outFile) : undefined;
    if (!report || report.error) throw new Error(`peak: scenario reported ${report ? `error: ${report.error}` : 'no result'}`);
    return { ...peakOf(r.series), meanIntervalMs: r.meanIntervalMs };
  } finally {
    if (run) { stopRun(run, pids); await Promise.race([run.exited, sleep(5000)]); }
    rmSync(w.root, { recursive: true, force: true });
  }
}

/** Runs a headless command and reports its peak tree memory, sampled every 100 ms until it exits. */
async function measureCommand(exe, args) {
  // The child's stdout goes to our stderr so that stdout carries only the JSON.
  const child = spawn(exe, args, { stdio: ['ignore', 2, 'inherit'], detached: process.platform !== 'win32' });
  let exitCode = null;
  let spawnError;
  const exited = new Promise((res) => {
    child.once('exit', (c) => { exitCode = c ?? -1; res(); });
    child.once('error', (e) => { spawnError = e.message; exitCode = -1; res(); });
  });
  const t0 = Date.now();
  let sampled;
  try {
    sampled = await sampleSeries(child.pid, 'headless', async () => exitCode !== null);
  } finally {
    if (exitCode === null) killTree(child, []);
  }
  const { series, meanIntervalMs, incomplete } = sampled;
  await exited;
  const { peak } = peakOf(series);
  // A run that ended before the first useful sample, or never started, has no peak: fail rather than report 0.
  const failure = spawnError ?? (series.length === 0 || peak === 0 ? 'no memory sample was taken before the command exited' : undefined);
  return { command: [exe, ...args], exitCode: failure ? (exitCode === 0 ? -1 : exitCode) : exitCode, wallMs: Date.now() - t0, peakMemoryBytes: peak, peakSamples: series.length, incompleteSamples: incomplete, meanIntervalMs, ...(failure ? { error: failure } : {}) };
}

// ---------- main ----------

async function main() {
  let cli;
  try { cli = parseCli(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(64); }
  if (cli.mode === 'command') {
    const r = await measureCommand(cli.command, cli.args);
    const text = JSON.stringify({ os: OS, arch: process.arch, buildMode: cli.buildMode, ...r }, null, 2) + '\n';
    if (cli.out) { mkdirSync(dirname(resolve(cli.out)), { recursive: true }); writeFileSync(cli.out, text); }
    console.log(text);
    process.exit(r.exitCode === 0 ? 0 : 1);
  }
  const values = cli;
  if (!OS) throw new Error(`unsupported platform ${process.platform}`);
  const shell = values.shell;
  const pristine = resolve(values.world);

  console.error(`[${shell}] scenario run`);
  const scenario = await runToExit(values.app, shell, 'scenario', pristine, 'scenario');
  if ((scenario.code !== null && scenario.code !== 0) || !scenario.report) throw new Error(`scenario: exit code ${scenario.code ?? 'unknown (macOS)'}, report ${scenario.report ? 'present' : 'missing'}`);
  const result = { ...scenario.report, shell, os: OS };
  result.coldRebuildMs = round1(result.coldRebuildMs);
  result.editMs = round1(result.editMs);

  if (values.contract) {
    console.error(`[${shell}] contract run`);
    const c = await runToExit(values.app, shell, 'contract', pristine, 'contract');
    if (c.code !== null && c.code !== 0 && c.code !== 1) throw new Error(`contract: exit code ${c.code}`);
    if (!c.report?.contract) throw new Error('contract: no report written');
    result.contract = c.report.contract;
  }

  console.error(`[${shell}] idle runs (3 launches; each 30 s settle, 3 samples)`);
  const idleRuns = [];
  for (let i = 0; i < 3; i++) idleRuns.push(await sampleIdle(values.app, shell, pristine));
  const idle = [...idleRuns].sort((a, b) => a.idleMemoryBytes - b.idleMemoryBytes)[1]; // median launch

  const peak = values.peak ? await samplePeak(values.app, shell, pristine) : undefined;

  const measurement = {
    shell, os: OS, arch: process.arch, buildMode: values.buildMode,
    installerBytes: statSync(values.installer).size,
    idleMemoryBytes: idle.idleMemoryBytes,
    idleRssBytes: idle.idleRssBytes,
    ...(peak ? { peakMemoryBytes: peak.peak, peakSamples: peak.count, peakMeanIntervalMs: peak.meanIntervalMs } : {}),
    result,
    memoryBreakdown: idle.memoryBreakdown,
    idleRuns,
  };
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, JSON.stringify(measurement, null, 2) + '\n');
  console.log(JSON.stringify(measurement, null, 2));
  process.exit(0); // the run-timeout timers would otherwise keep the event loop alive
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
}
