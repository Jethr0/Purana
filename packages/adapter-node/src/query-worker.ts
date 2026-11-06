// SPDX-License-Identifier: AGPL-3.0-or-later
// Child process (forked by database.ts) owning one read-only connection. Self-contained on purpose:
// it is loaded as raw .ts under Vitest (Node type stripping), so it must only use erasable syntax.
import { DatabaseSync } from 'node:sqlite';

type Req = { id: number; sql: string; params: unknown[]; maxRows?: number };

const send = process.send!.bind(process) as (m: unknown, cb?: () => void) => void;
let db: DatabaseSync;
try {
  db = new DatabaseSync(process.argv[2]!, { readOnly: true });
} catch (e) {
  send({ error: e instanceof Error ? e.message : String(e) }, () => process.exit(1));
  db = undefined as never;
}
process.on('disconnect', () => process.exit(0)); // parent is gone
send({ ready: true });

process.on('message', (req: Req) => {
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
    send({ id: req.id, rows });
  } catch (e) {
    send({ id: req.id, error: e instanceof Error ? e.message : String(e) });
  }
});
