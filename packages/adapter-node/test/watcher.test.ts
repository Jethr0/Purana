// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FsEvent } from '@purana/core';
import { createNodeWatcher } from '../src/index.js';

// No fixed sleeps: readiness and "nothing else arrived" are both established with sentinel files whose
// events must come through. Assertions are containment or deduplicated, since some platforms (Windows)
// may report an add or change more than once.

const dirs: string[] = [];
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function until(pred: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for watcher event');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const PROBE = /(^|\/)probe-\d+\.md$/;
let probes = 0;

/**
 * Writes a fresh sentinel file under `root` until its event is delivered. Used after `ready` (the
 * native watcher may still be arming) and as a barrier: events for files written before it have had
 * the same chance to arrive.
 */
async function sentinel(dir: string, root: string, events: FsEvent[]): Promise<void> {
  const rel = `${root === '' ? '' : root + '/'}probe-${++probes}.md`;
  const abs = join(dir, ...rel.split('/'));
  const deadline = Date.now() + 10_000;
  for (let i = 0; !events.some((e) => e.path === rel); i++) {
    if (Date.now() > deadline) throw new Error(`watcher never reported sentinel ${rel}`);
    writeFileSync(abs, `probe ${i}`);
    await until(() => events.some((e) => e.path === rel), 250).catch(() => undefined);
  }
}

/** Distinct non-sentinel paths seen, in first-seen order. */
const seenPaths = (events: FsEvent[]) => [...new Set(events.map((e) => e.path).filter((p) => !PROBE.test(p)))];

async function setup(root = '') {
  const dir = mkdtempSync(join(tmpdir(), 'purana-watch-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'Places', 'deep'), { recursive: true });
  mkdirSync(join(dir, '.purana'), { recursive: true });
  mkdirSync(join(dir, '.hidden'), { recursive: true });
  const events: FsEvent[] = [];
  const watcher = createNodeWatcher(dir);
  const d = watcher.watch(root, (e) => events.push(e));
  disposers.push(() => d.dispose());
  await d.ready;
  await sentinel(dir, root, events);
  return { dir, events };
}

describe('createNodeWatcher', { timeout: 60_000 }, () => {
  it('emits add, change and unlink with world-relative POSIX paths', async () => {
    const { dir, events } = await setup();
    const file = join(dir, 'Places', 'deep', 'a.md');
    const has = (type: FsEvent['type']) => () => events.some((e) => e.type === type && e.path === 'Places/deep/a.md');
    writeFileSync(file, 'one');
    await until(has('add'));
    writeFileSync(file, 'two, longer');
    await until(has('change'));
    unlinkSync(file);
    await until(has('unlink'));
    expect(seenPaths(events)).toEqual(['Places/deep/a.md']);
  });

  it('ignores .purana/ and any dot-folder', async () => {
    const { dir, events } = await setup();
    writeFileSync(join(dir, '.purana', 'index.db'), 'x');
    writeFileSync(join(dir, '.hidden', 'h.md'), 'x');
    writeFileSync(join(dir, 'visible.md'), 'x');
    await until(() => events.some((e) => e.path === 'visible.md'));
    await sentinel(dir, '', events);
    expect(seenPaths(events)).toEqual(['visible.md']);
  });

  it('scopes events to a sub-root, still reporting world-relative paths', async () => {
    const { dir, events } = await setup('Places');
    writeFileSync(join(dir, 'outside.md'), 'x');
    writeFileSync(join(dir, 'Places', 'in.md'), 'x');
    await until(() => events.some((e) => e.path === 'Places/in.md'));
    await sentinel(dir, 'Places', events);
    expect(seenPaths(events)).toEqual(['Places/in.md']);
    expect(events.some((e) => e.path.startsWith('Places/probe-'))).toBe(true);
  });
});
