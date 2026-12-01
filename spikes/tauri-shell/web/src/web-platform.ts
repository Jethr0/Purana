// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Platform } from '@purana/core';

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
// WebCrypto wants ArrayBuffer-backed views; core's bytes always are.
const view = (b: Uint8Array) => b as Uint8Array<ArrayBuffer>;

/** `Platform` from WebCrypto, available in workers: no shell call needed. */
export function webCryptoPlatform(): Platform {
  return {
    sha256: async (data) => hex(await crypto.subtle.digest('SHA-256', view(data))),
    async hmacSha256(key, data) {
      // WebCrypto refuses empty keys; HMAC zero-pads keys to the 64-byte block, so this is the same MAC.
      const raw = key.length === 0 ? new Uint8Array(64) : view(key);
      const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return hex(await crypto.subtle.sign('HMAC', k, view(data)));
    },
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    now: () => Date.now(),
  };
}
