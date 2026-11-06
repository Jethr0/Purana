// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FsEvent } from '@purana/core';
import { createNodeWatcher } from '../src/index.js';

const dirs: string[] = [];
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for watcher event');
    await new Promise((r) => setTimeout(r, 20));
  }
}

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
  await new Promise((r) => setTimeout(r, 150)); // let the native watcher settle after ready
  return { dir, events };
}

describe('createNodeWatcher', () => {
  it('emits add, change and unlink with world-relative POSIX paths', async () => {
    const { dir, events } = await setup();
    const file = join(dir, 'Places', 'deep', 'a.md');
    writeFileSync(file, 'one');
    await until(() => events.some((e) => e.type === 'add'));
    expect(events).toContainEqual({ type: 'add', path: 'Places/deep/a.md' });
    writeFileSync(file, 'two, longer');
    await until(() => events.some((e) => e.type === 'change'));
    expect(events).toContainEqual({ type: 'change', path: 'Places/deep/a.md' });
    unlinkSync(file);
    await until(() => events.some((e) => e.type === 'unlink'));
    expect(events).toContainEqual({ type: 'unlink', path: 'Places/deep/a.md' });
  });

  it('ignores .purana/ and any dot-folder', async () => {
    const { dir, events } = await setup();
    writeFileSync(join(dir, '.purana', 'index.db'), 'x');
    writeFileSync(join(dir, '.hidden', 'h.md'), 'x');
    writeFileSync(join(dir, 'visible.md'), 'x');
    await until(() => events.some((e) => e.path === 'visible.md'));
    await new Promise((r) => setTimeout(r, 200));
    expect(events.map((e) => e.path)).toEqual(['visible.md']);
  });

  it('scopes events to a sub-root, still reporting world-relative paths', async () => {
    const { dir, events } = await setup('Places');
    writeFileSync(join(dir, 'outside.md'), 'x');
    writeFileSync(join(dir, 'Places', 'in.md'), 'x');
    await until(() => events.some((e) => e.path === 'Places/in.md'));
    await new Promise((r) => setTimeout(r, 200));
    expect(events.map((e) => e.path)).toEqual(['Places/in.md']);
  });
});
