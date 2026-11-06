// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs in a worker_threads worker; owns one read-only connection. Self-contained on purpose:
// it is loaded as raw .ts under Vitest (Node type stripping), so it must only use erasable syntax.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const db = new DatabaseSync(workerData.path as string, { readOnly: true });

type Req = { id: number; sql: string; params: unknown[]; maxRows?: number };

parentPort!.on('message', (req: Req) => {
  try {
    const stmt = db.prepare(req.sql);
    const rows: unknown[] = [];
    const limit = req.maxRows ?? Infinity;
    if (limit > 0) {
      for (const row of stmt.iterate(...(req.params as never[]))) {
        rows.push({ ...row });
        if (rows.length >= limit) break;
      }
    }
    parentPort!.postMessage({ id: req.id, rows });
  } catch (e) {
    parentPort!.postMessage({ id: req.id, error: e instanceof Error ? e.message : String(e) });
  }
});
