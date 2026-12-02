// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbConnection } from '@purana/core';
import { createNodeDatabase, QueryTimeoutError } from '../src/index.js';

const db = createNodeDatabase();
let dir: string;
let tmpFile: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'purana-db-'));
  tmpFile = join(dir, 'test.db');
  const c = await db.open(tmpFile, 'readwrite');
  await c.exec('CREATE TABLE t (a INTEGER)');
  await c.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('node SQLite adapter', () => {
  it('has FTS5 unicode61 and trigram', async () => {
    const c = await db.open(':memory:', 'readwrite');
    await c.exec(`CREATE VIRTUAL TABLE w USING fts5(t, tokenize='unicode61 remove_diacritics 2');
                  CREATE VIRTUAL TABLE g USING fts5(t, tokenize='trigram');
                  INSERT INTO w VALUES ('Café harbour'); INSERT INTO g VALUES ('潮見の港町');`);
    expect(await c.all(`SELECT t FROM w WHERE w MATCH 'cafe'`)).toHaveLength(1);
    // trigram MATCH needs >= 3 characters; shorter CJK terms (e.g. '港町') match nothing via MATCH
    // and must use LIKE, which the trigram index also accelerates.
    expect(await c.all(`SELECT t FROM g WHERE g MATCH '見の港'`)).toHaveLength(1);
    expect(await c.all(`SELECT t FROM g WHERE g MATCH '港町'`)).toHaveLength(0);
    expect(await c.all(`SELECT t FROM g WHERE t LIKE '%港町%'`)).toHaveLength(1);
    await c.close();
  });

  it('has JSON1', async () => {
    const c = await db.open(':memory:', 'readwrite');
    expect(await c.all(`SELECT json_extract('{"a":2}','$.a') AS v`)).toEqual([{ v: 2 }]);
    await c.close();
  });

  it('uses WAL for file databases', async () => {
    const c = await db.open(tmpFile, 'readwrite');
    expect(await c.all(`PRAGMA journal_mode`)).toEqual([{ journal_mode: 'wal' }]);
    await c.close();
  });

  it('readonly connections reject writes', async () => {
    const ro = await db.open(tmpFile, 'readonly');
    await expect(ro.run('INSERT INTO t VALUES (1)')).rejects.toThrow();
    await ro.close();
  });

  it('times out a runaway query within timeout + 1s', async () => {
    const ro = await db.open(tmpFile, 'readonly');
    const t0 = Date.now();
    await expect(
      ro.all(
        `WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r`,
        [],
        { timeoutMs: 2000 },
      ),
    ).rejects.toBeInstanceOf(QueryTimeoutError);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await ro.all('SELECT 1 AS x')).toEqual([{ x: 1 }]);
    await ro.close();
  });

  it('caps rows at maxRows', async () => {
    const cte = `WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n < 5000) SELECT n FROM r`;
    const ro = await db.open(tmpFile, 'readonly');
    expect(await ro.all(cte, [], { maxRows: 1000 })).toHaveLength(1000);
    await ro.close();
    const rw = await db.open(tmpFile, 'readwrite');
    expect(await rw.all(cte, [], { maxRows: 1000 })).toHaveLength(1000);
    await rw.close();
  });

  it('transactions commit and roll back', async () => {
    const c = await db.open(tmpFile, 'readwrite');
    await c.run('DELETE FROM t');
    await c.transaction(async () => {
      await c.run('INSERT INTO t VALUES (?)', [1]);
    });
    await expect(
      c.transaction(async () => {
        await c.run('INSERT INTO t VALUES (?)', [2]);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await c.all('SELECT a FROM t')).toEqual([{ a: 1 }]);
    await c.close();
  });

  it('rejects a readonly open of an unopenable file instead of hanging', async () => {
    await expect(db.open(join(dir, 'missing.db'), 'readonly')).rejects.toThrow();
    const notDb = join(dir, 'garbage.db');
    writeFileSync(notDb, 'this is not a sqlite database, just text padding'.repeat(20));
    let conn: DbConnection;
    try {
      conn = await db.open(notDb, 'readonly');
    } catch {
      return; // open may fail eagerly...
    }
    await expect(conn.all('SELECT * FROM sqlite_master')).rejects.toThrow(); // ...or on first read
    await conn.close();
  });

  it('respawns after the query process dies while idle', async () => {
    const ro = await db.open(tmpFile, 'readonly');
    expect(await ro.all('SELECT 1 AS x')).toEqual([{ x: 1 }]);
    const pid = (ro as unknown as { __pid(): number | undefined }).__pid();
    expect(pid).toBeTypeOf('number');
    process.kill(pid!, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
    expect(await ro.all('SELECT 2 AS x')).toEqual([{ x: 2 }]);
    await ro.close();
  });

  it('really stops a timed-out query: a standalone process exits on its own', () => {
    const script = join(dir, 'timeout-exit.mjs');
    // file: URL specifier: a raw absolute path is not a valid import specifier on Windows
    const src = pathToFileURL(fileURLToPath(new URL('../src/database.ts', import.meta.url))).href;
    writeFileSync(
      script,
      `import { createNodeDatabase, QueryTimeoutError } from ${JSON.stringify(src)};
const ro = await createNodeDatabase().open(${JSON.stringify(tmpFile)}, 'readonly');
try {
  await ro.all('WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r', [], { timeoutMs: 500 });
} catch (e) { if (!(e instanceof QueryTimeoutError)) throw e; }
await ro.close();
`,
    );
    // A process holding an unkilled worker never exits, so execFileSync would hit its timeout and throw.
    // A clean run takes ~1 s (startup + 500 ms query timeout + close); the generous bounds only absorb
    // full-suite load (a 6 s bound flaked) and still prove that the process exits on its own.
    const t0 = Date.now();
    execFileSync(process.execPath, [script], { timeout: 20_000, stdio: 'pipe' });
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);

  it('runMany inserts every row and sums changes', async () => {
    const c = await db.open(':memory:', 'readwrite');
    await c.exec('CREATE TABLE t (a INTEGER, b TEXT)');
    const rows = Array.from({ length: 1000 }, (_, i) => [i, `r${i}`]);
    expect(await c.runMany('INSERT INTO t VALUES (?, ?)', rows)).toEqual({ changes: 1000 });
    expect(await c.all('SELECT count(*) AS n FROM t')).toEqual([{ n: 1000 }]);
    await c.close();
  });

  it('runMany is all-or-nothing, also inside an outer transaction', async () => {
    const c = await db.open(':memory:', 'readwrite');
    await c.exec('CREATE TABLE u (a INTEGER UNIQUE)');
    await expect(c.runMany('INSERT INTO u VALUES (?)', [[1], [1]])).rejects.toThrow();
    expect(await c.all('SELECT count(*) AS n FROM u')).toEqual([{ n: 0 }]);
    await c.transaction(async () => {
      await c.run('INSERT INTO u VALUES (10)');
      await expect(c.runMany('INSERT INTO u VALUES (?)', [[2], [10]])).rejects.toThrow();
      await c.runMany('INSERT INTO u VALUES (?)', [[3]]);
    });
    expect(await c.all('SELECT a FROM u ORDER BY a')).toEqual([{ a: 3 }, { a: 10 }]);
    await c.close();
  });

  it('runMany rethrows the original error when its savepoint cleanup fails', async () => {
    const c = await db.open(':memory:', 'readwrite');
    await c.exec('CREATE TABLE v (a INTEGER)');
    // RAISE(ROLLBACK) ends the whole transaction, so ROLLBACK TO run_many then fails with "no such savepoint".
    await c.exec("CREATE TRIGGER v_boom BEFORE INSERT ON v BEGIN SELECT RAISE(ROLLBACK, 'original-boom'); END");
    await expect(c.runMany('INSERT INTO v VALUES (?)', [[1], [2]])).rejects.toThrow('original-boom');
    await c.close();
  });

  it('runMany rejects on a readonly connection', async () => {
    const c = await db.open(tmpFile, 'readonly');
    await expect(c.runMany('INSERT INTO t VALUES (?)', [[1]])).rejects.toThrow();
    await c.close();
  });
});
