#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Measures one shell: scenario run (SpikeResult), optional contract run (Tauri), then an idle run whose
// whole process tree's memory is sampled (idleMemoryBytes: macOS phys_footprint, Windows private working set,
// Linux PSS; idleRssBytes: resident set). The idle run is repeated 3 times; the median launch is reported. Every run uses a FRESH copy of the pristine world.
// Usage: node spikes/measure/measure.mjs --shell tauri|electron --app <executable> --installer <file>
//          --world <pristine dir> --out <file> [--contract]
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** The root's process tree, plus (Tauri on macOS) launchd-spawned WebKit processes started at/after launch. */
export function collectTree(procs, rootPid, shell, launchMs) {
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
  if (process.platform === 'darwin' && shell === 'tauri') {
    const since = Math.floor(launchMs / 1000) * 1000; // lstart has one-second resolution
    for (const p of procs) if (/com\.apple\.WebKit\./.test(p.name) && p.start >= since) picked.set(p.pid, p);
  }
  return [...picked.values()];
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

function killTree(child, pids) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

// ---------- running the app ----------

/** Copies the pristine world into a fresh `.../Spike Worlds/Côte Brisée` folder. */
function freshWorld(pristine) {
  const root = mkdtempSync(join(tmpdir(), 'purana-spike-'));
  const dir = join(root, 'Spike Worlds', 'Côte Brisée');
  mkdirSync(dirname(dir), { recursive: true });
  cpSync(pristine, dir, { recursive: true });
  return { root, dir };
}

function launch(app, mode, world, outFile) {
  const child = spawn(app, [], {
    env: { ...process.env, PURANA_SPIKE_MODE: mode, PURANA_SPIKE_WORLD: world, PURANA_SPIKE_OUT: outFile },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  const exited = new Promise((res) => {
    child.once('exit', (code) => res(code));
    child.once('error', (e) => { stderr += `spawn failed: ${e.message}`; res(-1); });
  });
  return { child, exited, launchMs: Date.now(), stderrTail: () => stderr };
}

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** Runs a mode that exits by itself; returns { code, report }. */
async function runToExit(app, shell, mode, pristine, label) {
  const w = freshWorld(pristine);
  const outFile = join(w.root, `${mode}.json`);
  const run = launch(app, mode, w.dir, outFile);
  run.shell = shell;
  try {
    const code = await Promise.race([run.exited, sleep(RUN_TIMEOUT_MS).then(() => 'timeout')]);
    if (code === 'timeout') {
      killTree(run.child, collectTree(listProcesses(), run.child.pid, run.shell, run.launchMs).map((p) => p.pid));
      throw new Error(`${label}: timed out`); }
    const report = existsSync(outFile) ? readJson(outFile) : undefined;
    if (code === 2 || (report && report.error)) throw new Error(`${label}: app reported error: ${report?.error ?? run.stderrTail()}`);
    if (code === 3) throw new Error(`${label}: app watchdog fired`);
    return { code, report };
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
}

async function sampleIdle(app, shell, pristine) {
  const w = freshWorld(pristine);
  const outFile = join(w.root, 'idle.json');
  const run = launch(app, 'idle', w.dir, outFile);
  let pids = [];
  try {
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    while (!existsSync(outFile)) {
      if (Date.now() > deadline) throw new Error('idle: result file never appeared');
      if (run.child.exitCode !== null) throw new Error(`idle: app exited early (${run.child.exitCode}): ${run.stderrTail()}`);
      await sleep(250);
    }
    await sleep(IDLE_SETTLE_MS);
    const samples = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(2000);
      const tree = collectTree(listProcesses(), run.child.pid, shell, run.launchMs);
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
    killTree(run.child, pids);
    await Promise.race([run.exited, sleep(5000)]);
    rmSync(w.root, { recursive: true, force: true });
  }
}

// ---------- main ----------

async function main() {
  const { values } = parseArgs({
    options: {
      shell: { type: 'string' }, app: { type: 'string' }, installer: { type: 'string' },
      world: { type: 'string' }, out: { type: 'string' }, contract: { type: 'boolean', default: false },
    },
  });
  if (!['tauri', 'electron'].includes(values.shell) || !values.app || !values.installer || !values.world || !values.out) {
    console.error('Usage: node spikes/measure/measure.mjs --shell tauri|electron --app <executable> --installer <file> --world <dir> --out <file> [--contract]');
    process.exit(64);
  }
  if (!OS) throw new Error(`unsupported platform ${process.platform}`);
  const shell = values.shell;
  const pristine = resolve(values.world);

  console.error(`[${shell}] scenario run`);
  const scenario = await runToExit(values.app, shell, 'scenario', pristine, 'scenario');
  if (scenario.code !== 0 || !scenario.report) throw new Error(`scenario: exit code ${scenario.code}`);
  const result = { ...scenario.report, shell, os: OS };
  result.coldRebuildMs = round1(result.coldRebuildMs);
  result.editMs = round1(result.editMs);

  if (values.contract) {
    console.error(`[${shell}] contract run`);
    const c = await runToExit(values.app, shell, 'contract', pristine, 'contract');
    if (c.code !== 0 && c.code !== 1) throw new Error(`contract: exit code ${c.code}`);
    if (!c.report?.contract) throw new Error('contract: no report written');
    result.contract = c.report.contract;
  }

  console.error(`[${shell}] idle runs (3 launches; each 30 s settle, 3 samples)`);
  const idleRuns = [];
  for (let i = 0; i < 3; i++) idleRuns.push(await sampleIdle(values.app, shell, pristine));
  const idle = [...idleRuns].sort((a, b) => a.idleMemoryBytes - b.idleMemoryBytes)[1]; // median launch

  const measurement = {
    shell, os: OS,
    installerBytes: statSync(values.installer).size,
    idleMemoryBytes: idle.idleMemoryBytes,
    idleRssBytes: idle.idleRssBytes,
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
