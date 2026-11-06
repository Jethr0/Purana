// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Platform } from '@purana/core';

export function createNodePlatform(): Platform {
  return {
    sha256: (data) => Promise.resolve(createHash('sha256').update(data).digest('hex')),
    hmacSha256: (key, data) =>
      Promise.resolve(createHmac('sha256', key).update(data).digest('hex')),
    randomBytes: (n) => new Uint8Array(randomBytes(n)),
    now: () => Date.now(),
  };
}
