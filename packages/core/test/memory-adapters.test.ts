// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { FileNotFoundError, type FileInfo, type FsEvent } from '../src/index.js';
import { memoryFileStore, memoryWatcher, testPlatform } from '../src/testing/index.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('testPlatform', () => {
  it('sha256 matches the known vector', async () =>
    expect(await testPlatform().sha256(enc('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    ));
  it('sha256 handles multi-block input', async () =>
    expect(
      await testPlatform().sha256(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'));
  it('hmacSha256 matches RFC 4231 case 2', async () =>
    expect(await testPlatform().hmacSha256(enc('Jefe'), enc('what do ya want for nothing?'))).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    ));
  it('is deterministic per seed and advances time', () => {
    const a = testPlatform({ seed: 3, now: 10 });
    const b = testPlatform({ seed: 3, now: 10 });
    expect(a.randomBytes(8)).toEqual(b.randomBytes(8));
    a.advance(5);
    expect(a.now()).toBe(15);
  });
});

describe('memoryFileStore', () => {
  it('read of a missing file rejects with FileNotFoundError', async () => {
    const err = await memoryFileStore().read('x.md').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileNotFoundError);
    expect((err as FileNotFoundError).path).toBe('x.md');
  });
  it('list is recursive and returns POSIX paths', async () => {
    const fs = memoryFileStore({ 'a/b/c.md': 'x', 'd.md': 'y' });
    const out: FileInfo[] = [];
    for await (const f of fs.list('', { recursive: true })) out.push(f);
    expect(out.map((f) => f.path).sort()).toEqual(['a/b/c.md', 'd.md']);
    const sub: string[] = [];
    for await (const f of fs.list('a', { recursive: true })) sub.push(f.path);
    expect(sub).toEqual(['a/b/c.md']);
  });
  it('writes, renames, removes and snapshots', async () => {
    const fs = memoryFileStore({ 'a.md': 'one' });
    await fs.writeAtomic('b.md', enc('two'));
    await fs.rename('a.md', 'c.md');
    await fs.remove('b.md');
    expect(fs.snapshot()).toEqual({ 'c.md': 'one' });
    expect(await fs.stat('a.md')).toBeNull();
  });
  it('mtime strictly increases on write and rename; setMtime overrides', async () => {
    const fs = memoryFileStore({ 'a.md': 'x' });
    const m0 = (await fs.stat('a.md'))!.mtimeMs;
    await fs.writeAtomic('a.md', enc('y'));
    const m1 = (await fs.stat('a.md'))!.mtimeMs;
    await fs.rename('a.md', 'b.md');
    const m2 = (await fs.stat('b.md'))!.mtimeMs;
    expect(m1).toBeGreaterThan(m0);
    expect(m2).toBeGreaterThan(m1);
    fs.setMtime('b.md', 5);
    expect((await fs.stat('b.md'))!.mtimeMs).toBe(5);
    expect((await fs.stat('b.md'))!.size).toBe(1);
  });
});

describe('memoryWatcher', () => {
  it('delivers emitted events until disposed', () => {
    const w = memoryWatcher();
    const got: FsEvent[] = [];
    const d = w.watch('', (e) => got.push(e));
    w.emit({ type: 'add', path: 'a.md' });
    d.dispose();
    w.emit({ type: 'change', path: 'a.md' });
    expect(got).toEqual([{ type: 'add', path: 'a.md' }]);
  });
});
