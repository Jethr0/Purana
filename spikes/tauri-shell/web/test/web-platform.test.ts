// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createNodePlatform } from '@purana/adapter-node';
import { webCryptoPlatform } from '../src/web-platform.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('webCryptoPlatform', () => {
  const web = webCryptoPlatform();
  const node = createNodePlatform();

  it('hashes like the Node platform', async () => {
    for (const s of ['', 'abc', 'Côte Brisée 潮見']) expect(await web.sha256(enc(s))).toBe(await node.sha256(enc(s)));
  });

  it('computes HMAC-SHA-256 like the Node platform', async () => {
    expect(await web.hmacSha256(enc('key'), enc('data'))).toBe(await node.hmacSha256(enc('key'), enc('data')));
    expect(await web.hmacSha256(new Uint8Array(0), enc(''))).toBe(await node.hmacSha256(new Uint8Array(0), enc('')));
  });

  it('returns random bytes of the requested length and a wall-clock now', () => {
    expect(web.randomBytes(16)).toHaveLength(16);
    expect(Math.abs(web.now() - Date.now())).toBeLessThan(1000);
  });
});
