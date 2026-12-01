// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { memoryFileStore } from '../src/testing/index.js';
import { fileStoreContract } from './contracts/file-store.contract.js';

const enc = (s: string) => new TextEncoder().encode(s);

fileStoreContract('memoryFileStore', (files) => Promise.resolve(memoryFileStore(files)));
fileStoreContract('memoryFileStore (case-insensitive)', (files) =>
  Promise.resolve(memoryFileStore(files, { caseInsensitive: true })),
);

describe('memoryFileStore case-insensitive mode', () => {
  const paths = async (s: ReturnType<typeof memoryFileStore>) => {
    const out: string[] = [];
    for await (const f of s.list('', { recursive: true })) out.push(f.path);
    return out.sort();
  };

  it('one file per case-folded name; writing another case replaces it', async () => {
    const s = memoryFileStore({ 'a/Note.md': 'one' }, { caseInsensitive: true });
    await s.writeAtomic('a/NOTE.md', enc('two'));
    expect(await paths(s)).toEqual(['a/NOTE.md']);
    expect(new TextDecoder().decode(await s.read('a/NOTE.md'))).toBe('two');
    expect(await s.stat('a/Note.md')).toBeNull();
  });

  it('rename and remove find a file by any case, like the OS', async () => {
    const s = memoryFileStore({ 'x.md': 'x', 'y.md': 'y' }, { caseInsensitive: true });
    await s.rename('X.md', 'z.md');
    await s.remove('Y.MD');
    expect(await paths(s)).toEqual(['z.md']);
  });

  it('the default mode is case-sensitive', async () => {
    const s = memoryFileStore({ 'x.md': 'x' });
    await s.writeAtomic('X.md', enc('X'));
    expect(await paths(s)).toEqual(['X.md', 'x.md']);
  });
});

describe('memoryFileStore seeds', () => {
  it('copies Uint8Array seed values instead of aliasing them', async () => {
    const seed = enc('abc');
    const store = memoryFileStore({ 'a.bin': seed });
    seed[0] = 0x7a;
    expect(new TextDecoder().decode(await store.read('a.bin'))).toBe('abc');
  });
});
