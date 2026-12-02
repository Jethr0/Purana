// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { isFileNotFoundError, type FileInfo, type FileStore } from '../../src/adapters.js';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function collect(store: FileStore, dir = ''): Promise<FileInfo[]> {
  const out: FileInfo[] = [];
  for await (const f of store.list(dir, { recursive: true })) out.push(f);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Uses the realm-safe guard so the suite works across module instances of the error class. */
async function expectNotFound(p: Promise<unknown>, path: string): Promise<void> {
  const err: unknown = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(isFileNotFoundError(err)).toBe(true);
  expect((err as { path?: string }).path).toBe(path);
}

/** Shared FileStore contract. `make` seeds a fresh store with the given UTF-8 files. */
export function fileStoreContract(
  name: string,
  make: (files: Record<string, string>) => Promise<FileStore>,
): void {
  describe(`FileStore contract: ${name}`, () => {
    it('lists files recursively with POSIX paths and sizes', async () => {
      const store = await make({ 'a.md': 'hello', 'dir/b.md': 'xy', 'dir/sub/c.md': '' });
      const all = await collect(store, '');
      expect(all.map((f) => [f.path, f.size])).toEqual([
        ['a.md', 5],
        ['dir/b.md', 2],
        ['dir/sub/c.md', 0],
      ]);
      expect(all.every((f) => typeof f.mtimeMs === 'number')).toBe(true);
      expect((await collect(store, 'dir')).map((f) => f.path)).toEqual([
        'dir/b.md',
        'dir/sub/c.md',
      ]);
    });

    it('does not list directories', async () => {
      const store = await make({ 'dir/sub/c.md': 'x' });
      await store.mkdirp('empty/nested');
      expect((await collect(store)).map((f) => f.path)).toEqual(['dir/sub/c.md']);
    });

    it('reads file content', async () => {
      const store = await make({ 'a.md': 'hello' });
      expect(dec(await store.read('a.md'))).toBe('hello');
    });

    it('read of a missing path rejects with FileNotFoundError', async () => {
      const store = await make({});
      await expectNotFound(store.read('nope/x.md'), 'nope/x.md');
    });

    it('writeAtomic creates a new file in an existing directory and replaces content', async () => {
      const store = await make({});
      await store.mkdirp('d');
      await store.writeAtomic('d/n.md', enc('one'));
      expect(dec(await store.read('d/n.md'))).toBe('one');
      await store.writeAtomic('d/n.md', enc('two!'));
      expect(dec(await store.read('d/n.md'))).toBe('two!');
      expect((await store.stat('d/n.md'))?.size).toBe(4);
    });

    it('leaves no temp files after writeAtomic', async () => {
      const store = await make({});
      await store.mkdirp('d');
      await store.writeAtomic('d/n.md', enc('one'));
      await store.writeAtomic('d/n.md', enc('two'));
      const paths = (await collect(store)).map((f) => f.path);
      expect(paths).toEqual(['d/n.md']);
      expect(paths.some((p) => /\.purana-tmp-/.test(p))).toBe(false);
    });

    it('rename moves a file', async () => {
      const store = await make({ 'a.md': 'hi' });
      await store.mkdirp('d');
      await store.rename('a.md', 'd/b.md');
      expect(await store.stat('a.md')).toBeNull();
      expect(dec(await store.read('d/b.md'))).toBe('hi');
    });

    it('rename of a missing path rejects with FileNotFoundError', async () => {
      const store = await make({});
      await expectNotFound(store.rename('gone.md', 'x.md'), 'gone.md');
    });

    it('remove deletes a file', async () => {
      const store = await make({ 'a.md': 'hi' });
      await store.remove('a.md');
      expect(await store.stat('a.md')).toBeNull();
      expect(await collect(store)).toEqual([]);
    });

    it('remove of a missing path rejects with FileNotFoundError', async () => {
      const store = await make({});
      await expectNotFound(store.remove('gone.md'), 'gone.md');
    });

    it('stat returns info for files and null for missing paths', async () => {
      const store = await make({ 'a/b.md': 'abc' });
      const s = await store.stat('a/b.md');
      expect(s).toMatchObject({ path: 'a/b.md', size: 3 });
      expect(typeof s?.mtimeMs).toBe('number');
      expect(await store.stat('a/missing.md')).toBeNull();
    });

    it('stat and read are case-exact: a path differing only in case is missing', async () => {
      const store = await make({ 'People/Maren Vos.md': 'm' });
      expect(await store.stat('People/maren vos.md')).toBeNull();
      expect(await store.stat('People/MAREN VOS.md')).toBeNull();
      await expectNotFound(store.read('People/maren vos.md'), 'People/maren vos.md');
      expect(await store.stat('People/Maren Vos.md')).toMatchObject({ path: 'People/Maren Vos.md', size: 1 });
      expect(dec(await store.read('People/Maren Vos.md'))).toBe('m');
    });

    it('a case-only rename leaves exactly the new name', async () => {
      const store = await make({ 'People/maren vos.md': 'm' });
      await store.rename('People/maren vos.md', 'People/Maren Vos.md');
      expect((await collect(store)).map((f) => f.path)).toEqual(['People/Maren Vos.md']);
      expect(await store.stat('People/maren vos.md')).toBeNull();
      expect(await store.stat('People/Maren Vos.md')).toMatchObject({ path: 'People/Maren Vos.md' });
      await expectNotFound(store.read('People/maren vos.md'), 'People/maren vos.md');
    });

    it('round-trips non-ASCII names', async () => {
      const store = await make({ 'Places/潮見.md': 'umi', 'Café.md': 'au lait' });
      expect((await collect(store)).map((f) => f.path).sort()).toEqual(
        ['Café.md', 'Places/潮見.md'].sort(),
      );
      expect(dec(await store.read('Places/潮見.md'))).toBe('umi');
      expect(dec(await store.read('Café.md'))).toBe('au lait');
    });
  });
}
