// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
});
