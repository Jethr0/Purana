// SPDX-License-Identifier: AGPL-3.0-or-later
import { FileNotFoundError } from '@purana/core';
import type { Transport } from './transport.js';

export class QueryTimeoutError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Query timed out', options);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'QueryTimeoutError';
  }
}

/** Maps a serialised Rust `ShellError` to the error classes core and callers expect. */
export function mapShellError(e: unknown): unknown {
  if (typeof e !== 'object' || e === null || typeof (e as { kind?: unknown }).kind !== 'string') return e;
  const s = e as { kind: string; path?: string; message?: string };
  if (s.kind === 'not_found') return new FileNotFoundError(s.path ?? '');
  if (s.kind === 'query_timeout') return new QueryTimeoutError({ cause: e });
  const detail = s.message ?? s.path ?? '';
  return new Error(`${s.kind}${detail ? `: ${detail}` : ''}`, { cause: e });
}

/** `Transport.call` with shell errors mapped. */
export async function callMapped<T>(
  t: Transport,
  cmd: string,
  args?: Record<string, unknown>,
  body?: ArrayBuffer,
  headers?: Record<string, string>,
): Promise<T> {
  try {
    return await t.call<T>(cmd, args, body, headers);
  } catch (e) {
    throw mapShellError(e);
  }
}
