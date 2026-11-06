// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs inside an Electron utilityProcess (or plain Node with --node). Same six checks as the unit tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeDatabase, QueryTimeoutError } from '@purana/adapter-node';

const db = createNodeDatabase();
const dir = mkdtempSync(join(tmpdir(), 'purana-spike-'));
const file = join(dir, 'spike.db');
const failures = [];
const info = {};
const check = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    failures.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const seed = await db.open(file, 'readwrite');
await seed.exec('CREATE TABLE t (a INTEGER)');
await seed.close();

await check('fts5', async () => {
  const c = await db.open(':memory:', 'readwrite');
  info.sqlite = (await c.all('SELECT sqlite_version() AS v'))[0].v;
  info.node = process.versions.node;
  info.electron = process.versions.electron ?? null;
  await c.exec(`CREATE VIRTUAL TABLE w USING fts5(t, tokenize='unicode61 remove_diacritics 2');
                CREATE VIRTUAL TABLE g USING fts5(t, tokenize='trigram');
                INSERT INTO w VALUES ('Café harbour'); INSERT INTO g VALUES ('潮見の港町');`);
  assert((await c.all(`SELECT t FROM w WHERE w MATCH 'cafe'`)).length === 1, 'unicode61');
  assert((await c.all(`SELECT t FROM g WHERE g MATCH '見の港'`)).length === 1, 'trigram');
  await c.close();
});
await check('json1', async () => {
  const c = await db.open(':memory:', 'readwrite');
  const r = await c.all(`SELECT json_extract('{"a":2}','$.a') AS v`);
  assert(r[0].v === 2, 'json_extract');
  await c.close();
});
await check('wal', async () => {
  const c = await db.open(file, 'readwrite');
  const r = await c.all('PRAGMA journal_mode');
  assert(r[0].journal_mode === 'wal', `journal_mode=${r[0].journal_mode}`);
  await c.close();
});
await check('readonly-rejects-writes', async () => {
  const ro = await db.open(file, 'readonly');
  let rejected = false;
  await ro.run('INSERT INTO t VALUES (1)').catch(() => (rejected = true));
  await ro.close();
  assert(rejected, 'write was not rejected');
});
await check('timeout', async () => {
  const ro = await db.open(file, 'readonly');
  const t0 = Date.now();
  let err;
  await ro
    .all(`WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r`, [], { timeoutMs: 2000 })
    .catch((e) => (err = e));
  assert(err instanceof QueryTimeoutError, `expected QueryTimeoutError, got ${err}`);
  assert(Date.now() - t0 < 3000, 'took too long');
  const after = await ro.all('SELECT 1 AS x');
  assert(after[0].x === 1, 'not usable after timeout');
  await ro.close();
});
await check('maxRows', async () => {
  const ro = await db.open(file, 'readonly');
  const rows = await ro.all(
    'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n < 5000) SELECT n FROM r',
    [],
    { maxRows: 1000 },
  );
  await ro.close();
  assert(rows.length === 1000, `got ${rows.length}`);
});

rmSync(dir, { recursive: true, force: true });
const result = { ok: failures.length === 0, failures };
if (process.parentPort) process.parentPort.postMessage({ ...result, info });
else console.log(JSON.stringify({ ...result, info }));
