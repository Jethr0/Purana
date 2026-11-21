// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Database, DbConnection } from '@purana/core';
import { callMapped } from './errors.js';
import type { Transport } from './transport.js';

export function createHostDatabase(t: Transport): Database {
  return {
    async open(path, mode) {
      const h = await callMapped<number>(t, 'db_open', { path, mode });
      return hostConnection(t, h);
    },
  };
}

function hostConnection(t: Transport, h: number): DbConnection {
  // One call in flight per handle, in issue order.
  let tail: Promise<unknown> = Promise.resolve();
  let txActive = false;
  const queued = <T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> => {
    const p = tail.then(() => callMapped<T>(t, cmd, { h, ...args }));
    tail = p.catch(() => undefined);
    return p;
  };

  return {
    async exec(sql) {
      await queued<void>('db_exec', { sql });
    },
    run: (sql, params = []) => queued('db_run', { sql, params }),
    runMany: (sql, rows) => queued('db_run_many', { sql, rows }),
    all: <T>(sql: string, params: unknown[] = [], opts?: { timeoutMs?: number; maxRows?: number }) =>
      queued<T[]>('db_all', { sql, params, timeoutMs: opts?.timeoutMs, maxRows: opts?.maxRows }),
    /**
     * One transaction at a time per connection, as with the Node adapter: a nested or concurrent
     * transaction() rejects immediately (no db_begin sent) and leaves the active one untouched. The
     * core never nests or overlaps transactions on one connection. Plain calls from other callers may
     * still interleave inside a transaction.
     */
    async transaction(fn) {
      if (txActive) throw new Error('A transaction is already active on this connection');
      txActive = true;
      try {
        await queued<void>('db_begin');
        let result;
        try {
          result = await fn();
        } catch (e) {
          await queued<void>('db_rollback');
          throw e;
        }
        await queued<void>('db_commit');
        return result;
      } finally {
        txActive = false;
      }
    },
    async close() {
      await queued<void>('db_close');
    },
  };
}
