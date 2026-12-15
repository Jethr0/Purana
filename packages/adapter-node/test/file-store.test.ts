// SPDX-License-Identifier: AGPL-3.0-or-later
import fsp from 'node:fs/promises';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileStoreContract } from '../../core/test/contracts/file-store.contract.js';
import { createNodeFileStore } from '../src/index.js';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'purana-fs-'));
  dirs.push(d);
  return d;
};

fileStoreContract('createNodeFileStore', async (files) => {
  const root = tmp();
  for (const [p, content] of Object.entries(files)) {
    const abs = join(root, ...p.split('/'));
    await fsp.mkdir(dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content);
  }
  return createNodeFileStore(root);
});

describe('createNodeFileStore', () => {
  it('mtime is integer milliseconds truncated from nanoseconds', async () => {
    const root = tmp();
    writeFileSync(join(root, 'a.md'), 'x');
    utimesSync(join(root, 'a.md'), 1765600000.1234567, 1765600000.1234567);
    const store = createNodeFileStore(root);
    const st = await store.stat('a.md');
    expect(Number.isInteger(st?.mtimeMs)).toBe(true);
    // Truncated, not rounded: .1234567 s keeps 123 ms.
    expect(st?.mtimeMs).toBe(1765600000123);
    const listed: number[] = [];
    for await (const f of store.list('', { recursive: true })) listed.push(f.mtimeMs);
    expect(listed).toEqual([1765600000123]);
  });

  it('writeAtomic writes a dot-prefixed temp file then renames it into place', async () => {
    const root = tmp();
    const store = createNodeFileStore(root);
    await store.mkdirp('d');
    const spy = vi.spyOn(fsp, 'rename');
    await store.writeAtomic('d/note.md', new TextEncoder().encode('x'));
    expect(spy).toHaveBeenCalledTimes(1);
    const [from, to] = spy.mock.calls[0] as [string, string];
    expect(dirname(from)).toBe(join(root, 'd'));
    expect(from.slice(dirname(from).length + 1)).toMatch(/^\.note\.md\.purana-tmp-[0-9a-f]+$/);
    expect(to).toBe(join(root, 'd', 'note.md'));
  });

  it('cleans up the temp file when the rename fails', async () => {
    const root = tmp();
    const store = createNodeFileStore(root);
    await store.mkdirp('d');
    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(new Error('boom'));
    await expect(store.writeAtomic('d/note.md', new Uint8Array([1]))).rejects.toThrow('boom');
    expect(await fsp.readdir(join(root, 'd'))).toEqual([]);
  });

  it('rejects paths that escape the root', async () => {
    const store = createNodeFileStore(tmp());
    await expect(store.read('../x')).rejects.toThrow(/outside/);
  });
});
