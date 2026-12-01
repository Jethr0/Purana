// SPDX-License-Identifier: AGPL-3.0-or-later
// Core is pure: only the web-standard text codecs are assumed available at runtime.
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare class TextDecoder {
  constructor(label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean });
  decode(input?: ArrayBufferView | ArrayBuffer, options?: { stream?: boolean }): string;
}
