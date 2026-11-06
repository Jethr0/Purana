// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Platform } from '../adapters.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(s: string): boolean {
  return ULID_RE.test(s) && s.charCodeAt(0) <= 0x37; // first char 0-7: 128-bit limit
}

function encodeTime(ms: number): string {
  let out = '';
  let n = ms;
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

/** Monotonic ULID factory: within one millisecond the 80-bit random part is incremented. */
export function createUlidFactory(
  platform: Pick<Platform, 'now' | 'randomBytes'>,
): () => string {
  let lastTime = -1;
  let lastRandom = new Uint8Array(10);
  return () => {
    const now = Math.max(Math.floor(platform.now()), lastTime); // never go backwards
    if (now === lastTime) {
      let i = 9;
      while (i >= 0 && lastRandom[i] === 255) lastRandom[i--] = 0;
      if (i < 0) throw new Error('ULID random part overflow within one millisecond');
      lastRandom[i] = (lastRandom[i] ?? 0) + 1;
    } else {
      lastTime = now;
      lastRandom = Uint8Array.from(platform.randomBytes(10));
    }
    return encodeTime(lastTime) + encodeRandom(lastRandom);
  };
}
