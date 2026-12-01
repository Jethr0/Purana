// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNodeDatabase } from '../../adapter-node/src/index.js';
import { memoryFileStore, sampleWorld, testPlatform } from '../src/testing/index.js';
import { NotAWorldError, openIndex, SCHEMA_VERSION, type Database } from '../src/index.js';

const open = async (files: Record<string, string | Uint8Array> = sampleWorld()) => {
  const idx = await openIndex({
    fs: memoryFileStore(files),
    db: createNodeDatabase(),
    platform: testPlatform(),
    indexPath: ':memory:',
  });
  await idx.rebuild();
  return idx;
};

describe('index build', () => {
  it('stores entries and visibility', async () => {
    const c = (await open()).connection();
    expect(await c.all(`SELECT title, visibility FROM q_entries ORDER BY title`)).toEqual([
      { title: 'Maren Vos', visibility: '["ana","bo"]' },
      { title: 'Saltmere', visibility: '["ana","bo","public"]' },
      { title: 'Saltmere Folk', visibility: '["ana","bo","public"]' },
    ]);
  });

  it('exposes tags and aliases as JSON arrays', async () => {
    const c = (await open()).connection();
    expect(await c.all(`SELECT tags, aliases FROM q_entries WHERE title='Maren Vos'`)).toEqual([
      { tags: '["saltmere","merchant"]', aliases: '["The Salt Widow"]' },
    ]);
    expect(await c.all(`SELECT tag FROM q_tags ORDER BY tag`)).toEqual([{ tag: 'merchant' }, { tag: 'saltmere' }]);
  });

  it('resolves links with regions', async () => {
    const c = (await open()).connection();
    expect(
      await c.all(`SELECT raw, status FROM q_links WHERE src_id = (SELECT id FROM entries WHERE title='Saltmere')`),
    ).toEqual([{ raw: '[[Maren Vos]]', status: 'resolved' }]);
  });

  it('stores the normalised lookup key of each link', async () => {
    const c = (await open({
      ...sampleWorld(),
      'Notes/Keys.md': '---\nid: 01JC9XC0000000000000000KKK\n---\n[[Deep/Thing.MD]] ![[Pics/Café.PNG]] [m](../People/Maren%20Vos.md) [[#Top]] [up](../../x.md)\n',
    })).connection();
    expect(await c.all(`SELECT kind, target_key FROM links WHERE src_id='01JC9XC0000000000000000KKK' ORDER BY start_offset`)).toEqual([
      { kind: 'wikilink', target_key: 'deep/thing' },
      { kind: 'embed', target_key: 'pics/café.png' },
      { kind: 'mdlink', target_key: 'people/maren vos' },
      { kind: 'wikilink', target_key: '' },
      { kind: 'mdlink', target_key: '' },
    ]);
    expect(await c.all(`SELECT target_key FROM links WHERE src_id='01JC9XA0000000000000000S7T'`)).toEqual([
      { target_key: 'maren vos' },
    ]);
  });

  it('computes inverse relations', async () => {
    const c = (await open()).connection();
    expect(
      await c.all(`SELECT label FROM q_relations WHERE from_id = (SELECT id FROM entries WHERE title='Saltmere Folk')`),
    ).toEqual([{ label: 'People' }]);
  });

  it('searches words with diacritics folded', async () => {
    const c = (await open()).connection();
    expect(await c.all(`SELECT DISTINCT entry_id FROM fts_words WHERE fts_words MATCH 'harbourmaster'`)).toHaveLength(1);
    expect(await c.all(`SELECT DISTINCT entry_id FROM fts_words WHERE fts_words MATCH 'harbourmaster' AND part='body'`)).toHaveLength(1);
  });

  it('searches CJK by trigram', async () => {
    const c = (await open({ ...sampleWorld(), 'Places/潮見の港町.md': '潮見の港町は霧が深い\n' })).connection();
    const hits = await c.all<{ entry_id: string }>(`SELECT DISTINCT entry_id FROM fts_trigram WHERE fts_trigram MATCH '港町は'`);
    expect(hits).toHaveLength(1);
  });

  it('stores body FTS per region with part', async () => {
    const c = (await open()).connection();
    const id = '01JC9XA0000000000000000S7T';
    const blocks = await c.all<{ ord: number; visibility: string }>(`SELECT ord, visibility FROM blocks WHERE entry_id=? ORDER BY ord`, [id]);
    const body = await c.all<{ block_ord: number }>(`SELECT block_ord FROM fts_words WHERE entry_id=? AND part='body' ORDER BY block_ord`, [id]);
    expect(body.map((r) => r.block_ord)).toEqual([0, 2, 4, 8]);
    expect(blocks.map((b) => b.ord)).toEqual(expect.arrayContaining([0, 2, 4, 8]));
    const hidden = await c.all<{ block_ord: number }>(
      `SELECT block_ord FROM fts_words WHERE entry_id=? AND part='body' AND fts_words MATCH 'brothers'`, [id]);
    expect(hidden).toHaveLength(1);
    expect(blocks.find((b) => b.ord === hidden[0]!.block_ord)!.visibility).toBe('[]');
    const head = await c.all<{ block_ord: number | null }>(`SELECT block_ord FROM fts_words WHERE entry_id=? AND part='head'`, [id]);
    expect(head).toEqual([{ block_ord: null }]);
  });

  it('keeps generators out of entries', async () => {
    const c = (await open()).connection();
    expect(await c.all(`SELECT key FROM generators`)).toEqual([{ key: 'coastal-names' }]);
    expect(await c.all(`SELECT 1 FROM entries WHERE path LIKE 'generators/%'`)).toEqual([]);
    expect(await c.all(`SELECT kind FROM files WHERE path='generators/coastal-names.md'`)).toEqual([{ kind: 'generator' }]);
  });

  it('records schema version and is idempotent', async () => {
    const idx = await open();
    await idx.rebuild();
    const c = idx.connection();
    expect(await c.all(`SELECT value FROM meta WHERE key='schema_version'`)).toEqual([{ value: SCHEMA_VERSION }]);
    expect(SCHEMA_VERSION).toBe('2');
    expect(await c.all(`SELECT COUNT(*) AS n FROM entries`)).toEqual([{ n: 3 }]);
  });

  it('exposes problems incl. ambiguous links', async () => {
    const idx = await open({
      ...sampleWorld(),
      'A/Twin.md': '---\nid: 01JC9XC0000000000000000AAA\n---\nx\n',
      'B/Twin.md': '---\nid: 01JC9XC0000000000000000BBB\n---\nx\n',
      'Notes/Linker.md': '---\nid: 01JC9XC0000000000000000CCC\n---\nSee [[Twin]] and [[Nowhere]].\n',
    });
    const ps = await idx.problems();
    const amb = ps.find((p) => p.code === 'link.ambiguous')!;
    expect(amb.severity).toBe('warning');
    expect((amb.data as { candidates: string[] }).candidates).toHaveLength(2);
    expect(ps.find((p) => p.code === 'link.unresolved')!.severity).toBe('info');
  });

  it('writes quarantined files only to files and problems', async () => {
    const dup = '---\nid: 01JC9X4ZQ6M5B8T2R7W3N0KDYA\n---\n\nclone [[Saltmere]] zzquarantined\n';
    const idx = await open({ ...sampleWorld(), 'People/Zed Clone.md': dup });
    const c = idx.connection();
    expect(await c.all(`SELECT entry_id FROM files WHERE path='People/Zed Clone.md'`)).toEqual([{ entry_id: null }]);
    expect(await c.all(`SELECT 1 FROM entries WHERE path='People/Zed Clone.md'`)).toEqual([]);
    expect(await c.all(`SELECT 1 FROM fts_words WHERE fts_words MATCH 'zzquarantined'`)).toEqual([]);
    expect((await idx.problems()).some((p) => p.code === 'id.duplicate')).toBe(true);
  });
});

describe('Obsidian comments in the index', () => {
  it('comment text, tags and links never reach fts, tags or links', async () => {
    const id = '01JC9XC0000000000000000CMT';
    const idx = await open({
      ...sampleWorld(),
      'Notes/Commented.md': `---\nid: ${id}\nvisibility: everyone\n---\nHello %% zzsecret #zztag [[Saltmere]] %% world\n\n%%\nzzblock #zztag2\n%%\n`,
    });
    const c = idx.connection();
    for (const word of ['zzsecret', 'zzblock', 'zztag', 'zztag2']) {
      expect(await c.all(`SELECT 1 FROM fts_words WHERE fts_words MATCH ?`, [word])).toEqual([]);
      expect(await c.all(`SELECT 1 FROM fts_trigram WHERE body LIKE ?`, [`%${word}%`])).toEqual([]);
    }
    expect(await c.all(`SELECT tag FROM tags WHERE entry_id=?`, [id])).toEqual([]);
    expect(await c.all(`SELECT raw FROM links WHERE src_id=?`, [id])).toEqual([]);
    expect(await c.all(`SELECT 1 FROM fts_words WHERE entry_id=? AND fts_words MATCH 'hello AND world'`, [id])).toHaveLength(1);
  });
});

describe('index robustness', () => {
  it('leaves files.entry_id NULL for entries without an id', async () => {
    const idx = await open({ ...sampleWorld(), 'Notes/Noid.md': 'no frontmatter id\n' });
    const c = idx.connection();
    expect(await c.all(`SELECT kind, entry_id FROM files WHERE path='Notes/Noid.md'`)).toEqual([
      { kind: 'entry', entry_id: null },
    ]);
    expect(await c.all(`SELECT has_id FROM entries WHERE path='Notes/Noid.md'`)).toEqual([{ has_id: 0 }]);
  });

  it('drops and rebuilds on schema version mismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'purana-idx-'));
    try {
      const path = join(dir, 'index.sqlite');
      const db = createNodeDatabase();
      const deps = { fs: memoryFileStore(sampleWorld()), db, platform: testPlatform(), indexPath: path };
      const first = await openIndex(deps);
      await first.rebuild();
      await first.close();

      const raw = await db.open(path, 'readwrite');
      await raw.run(`UPDATE meta SET value='0' WHERE key='schema_version'`);
      await raw.exec(`CREATE VIEW stale_view AS SELECT 1 AS x`);
      await raw.exec(`CREATE TABLE stale_table (x)`);
      await raw.close();

      const idx = await openIndex(deps);
      const c = idx.connection();
      expect(await c.all(`SELECT name FROM sqlite_master WHERE name LIKE 'stale%'`)).toEqual([]);
      await idx.rebuild();
      expect(await c.all(`SELECT value FROM meta WHERE key='schema_version'`)).toEqual([{ value: SCHEMA_VERSION }]);
      for (const t of ['fts_words', 'fts_trigram']) {
        const names = await c.all<{ name: string }>(
          `SELECT name FROM sqlite_master WHERE name = ? OR name LIKE ? ESCAPE '\\' ORDER BY name`,
          [t, `${t}\\_%` ],
        );
        const dup = new Set(names.map((n) => n.name));
        expect(dup.size).toBe(names.length);
        expect(names.map((n) => n.name)).toContain(t);
        expect(names.map((n) => n.name)).toContain(`${t}_data`);
      }
      expect(await c.all(`SELECT title FROM q_entries ORDER BY title`)).toHaveLength(3);
      await idx.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the previous index when a rebuild fails midway', async () => {
    const inner = createNodeDatabase();
    let failAt = Infinity;
    let inserts = 0;
    // Seam: a Database wrapper whose connection's run() throws on the Nth INSERT.
    const db: Database = {
      async open(path, mode) {
        const real = await inner.open(path, mode);
        return {
          exec: (s) => real.exec(s),
          all: (s, p, o) => real.all(s, p, o),
          transaction: (fn) => real.transaction(fn),
          close: () => real.close(),
          run(s, p) {
            if (/^\s*INSERT/i.test(s) && ++inserts >= failAt) return Promise.reject(new Error('boom'));
            return real.run(s, p);
          },
          runMany(s, rows) {
            inserts += rows.length; // each row counts as one INSERT
            if (/^\s*INSERT/i.test(s) && inserts >= failAt) return Promise.reject(new Error('boom'));
            return real.runMany(s, rows);
          },
        };
      },
    };
    const idx = await openIndex({ fs: memoryFileStore(sampleWorld()), db, platform: testPlatform(), indexPath: ':memory:' });
    await idx.rebuild();
    const c = idx.connection();
    const hits = () => c.all(`SELECT entry_id FROM fts_words WHERE fts_words MATCH 'harbourmaster'`);
    expect(await hits()).toHaveLength(1);

    inserts = 0;
    failAt = 40; // partway through the second write
    await expect(idx.rebuild()).rejects.toThrow('boom');
    expect(inserts).toBeGreaterThanOrEqual(40);
    expect(await c.all(`SELECT COUNT(*) AS n FROM entries`)).toEqual([{ n: 3 }]);
    expect(await hits()).toHaveLength(1);
    expect(await c.all(`SELECT value FROM meta WHERE key='schema_version'`)).toEqual([{ value: SCHEMA_VERSION }]);
  });
});

describe('openIndex outside a world', () => {
  it('throws NotAWorldError before creating anything or opening a database', async () => {
    const fs = memoryFileStore({ 'Notes/a.md': 'hello' });
    const before = fs.snapshot();
    let opened = 0;
    let made = 0;
    const real = createNodeDatabase();
    const db: Database = { open: (...a) => (opened++, real.open(...a)) };
    const mkdirp = fs.mkdirp.bind(fs);
    fs.mkdirp = (p) => (made++, mkdirp(p));
    await expect(openIndex({ fs, db, platform: testPlatform(), indexPath: '.purana/index.sqlite' })).rejects.toBeInstanceOf(NotAWorldError);
    expect(fs.snapshot()).toEqual(before);
    expect(Object.keys(fs.snapshot()).some((p) => p.startsWith('.purana'))).toBe(false);
    expect([opened, made]).toEqual([0, 0]);
  });
});
