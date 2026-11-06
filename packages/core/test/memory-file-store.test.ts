// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { memoryFileStore } from '../src/testing/index.js';
import { fileStoreContract } from './contracts/file-store.contract.js';

const enc = (s: string) => new TextEncoder().encode(s);

fileStoreContract('memoryFileStore', (files) => Promise.resolve(memoryFileStore(files)));

describe('memoryFileStore seeds', () => {
  it('copies Uint8Array seed values instead of aliasing them', async () => {
    const seed = enc('abc');
    const store = memoryFileStore({ 'a.bin': seed });
    seed[0] = 0x7a;
    expect(new TextDecoder().decode(await store.read('a.bin'))).toBe('abc');
  });
});
