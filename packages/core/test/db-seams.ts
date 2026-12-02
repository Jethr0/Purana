// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Database, DbConnection } from '../src/index.js';

/** Seam: a Database whose connections forward every method to `inner`'s, except those `patch` overrides. */
export function wrapDb(inner: Database, patch: (real: DbConnection) => Partial<DbConnection>): Database {
  return {
    async open(path, mode) {
      const real = await inner.open(path, mode);
      return {
        exec: (s) => real.exec(s),
        run: (s, p) => real.run(s, p),
        runMany: (s, rows) => real.runMany(s, rows),
        all: (s, p, o) => real.all(s, p, o),
        transaction: (fn) => real.transaction(fn),
        close: () => real.close(),
        ...patch(real),
      };
    },
  };
}

/**
 * Seam: a Database whose connections throw 'boom' on the Nth INSERT, N = `state.failAt` (off by default).
 * `state.inserts` counts INSERTs; runMany counts each row as one.
 */
export function failingInserts(inner: Database): { db: Database; state: { failAt: number; inserts: number } } {
  const state = { failAt: Infinity, inserts: 0 };
  const db = wrapDb(inner, (real) => ({
    run(s, p) {
      if (/^\s*INSERT/i.test(s) && ++state.inserts >= state.failAt) return Promise.reject(new Error('boom'));
      return real.run(s, p);
    },
    runMany(s, rows) {
      state.inserts += rows.length; // each row counts as one INSERT
      if (/^\s*INSERT/i.test(s) && state.inserts >= state.failAt) return Promise.reject(new Error('boom'));
      return real.runMany(s, rows);
    },
  }));
  return { db, state };
}
