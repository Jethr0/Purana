// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createUlidFactory, isUlid } from '../src/index.js';
import { testPlatform } from '../src/testing/index.js';

describe('ulid', () => {
  const p = testPlatform({ seed: 1, now: 1_762_400_000_000 });
  const next = createUlidFactory(p);
  it('is 26 Crockford chars', () => expect(next()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/));
  it('is strictly increasing within one millisecond', () => {
    const ids = Array.from({ length: 1000 }, next);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(1000);
  });
  it('encodes time in the first 10 chars', () => {
    const a = next();
    p.advance(1);
    expect(next().slice(0, 10) > a.slice(0, 10)).toBe(true);
  });
  it('isUlid accepts valid and rejects lowercase and I/L/O/U', () => {
    expect(isUlid(next())).toBe(true);
    expect(isUlid('01jc9x4zq6m5b8t2r7w3n0kdya')).toBe(false);
    expect(isUlid('01JC9X4ZQ6M5B8T2R7W3N0KDYU')).toBe(false);
    expect(isUlid('01JC9X4ZQ6M5B8T2R7W3N0KDY')).toBe(false);
  });
});
