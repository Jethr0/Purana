// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNodeDatabase, createNodeFileStore } from '../../adapter-node/src/index.js';
import { memoryFileStore, sampleWorld, testPlatform } from '../src/testing/index.js';
import { FileNotFoundError, openIndex, type Database, type DbConnection, type FileStore } from '../src/index.js';

const enc = new TextEncoder();
const MAREN = '01JC9X4ZQ6M5B8T2R7W3N0KDYA';
const FOLK = '01JC9X7B1VQ3H8E2D5K4M9TNPR';
const SALTMERE = '01JC9XA0000000000000000S7T';

type MemFs = ReturnType<typeof memoryFileStore>;

/** Canonical, ordered dump of every index table; excludes only meta.built_at. */
async function dumpIndex(c: DbConnection): Promise<Record<string, unknown[]>> {
  const q = (sql: string) => c.all<Record<string, unknown>>(sql);
  const fts = 'entry_id, part, block_ord, title, aliases, body, fields';
  return {
    meta: await q(`SELECT key, value FROM meta WHERE key <> 'built_at' ORDER BY key`),
    files: await q(`SELECT * FROM files ORDER BY path`),
    entries: await q(`SELECT * FROM entries ORDER BY id`),
    // Per-entry order matters (q_entries orders by rowid), so keep it within each entry.
    aliases: await q(`SELECT entry_id, alias FROM aliases ORDER BY entry_id, rowid`),
    tags: await q(`SELECT entry_id, tag FROM tags ORDER BY entry_id, rowid`),
    blocks: await q(`SELECT * FROM blocks ORDER BY entry_id, ord`),
    links: await q(`SELECT * FROM links ORDER BY src_id, start_offset, block_ord, kind, raw, target_id, status`),
    relations: await q(`SELECT * FROM relations ORDER BY src_id, field, ord, dst_id, label, inverse_label`),
    templates: await q(`SELECT * FROM templates ORDER BY id`),
    generators: await q(`SELECT * FROM generators ORDER BY id`),
    assets: await q(`SELECT * FROM assets ORDER BY path`),
    problems: await q(`SELECT * FROM problems ORDER BY path, code, severity, message, start_offset, data`),
    fts_words: await q(`SELECT ${fts} FROM fts_words ORDER BY ${fts}`),
    fts_trigram: await q(`SELECT ${fts} FROM fts_trigram ORDER BY ${fts}`),
  };
}

async function setup(files: Record<string, string | Uint8Array> = sampleWorld()) {
  const fs = memoryFileStore(files);
  const reads: string[] = [];
  const store: FileStore = { ...fs, read: (p) => (reads.push(p), fs.read(p)) };
  const idx = await openIndex({ fs: store, db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
  await idx.rebuild();
  return { fs, idx, c: idx.connection(), reads };
}

/** Dump of a fresh rebuild over the same FileStore, on a second in-memory index. */
async function freshDump(fs: FileStore): Promise<Record<string, unknown[]>> {
  const idx = await openIndex({ fs, db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
  await idx.rebuild();
  const d = await dumpIndex(idx.connection());
  await idx.close();
  return d;
}

async function expectMatchesRebuild(c: DbConnection, fs: FileStore): Promise<void> {
  expect(await dumpIndex(c)).toEqual(await freshDump(fs));
}

const write = (fs: MemFs, path: string, text: string) => fs.writeAtomic(path, enc.encode(text));
const edit = (fs: MemFs, path: string, from: string, to: string) => {
  const text = fs.snapshot()[path]!;
  expect(text).toContain(from);
  return write(fs, path, text.replace(from, to));
};

const linkStatus = (c: DbConnection, src: string) =>
  c.all<{ raw: string; status: string; target_id: string | null }>(
    `SELECT raw, status, target_id FROM links WHERE src_id = ? ORDER BY start_offset`, [src]);

describe('incremental sync', () => {
  it('re-parses only changed files', async () => {
    const { fs, idx, c, reads } = await setup();
    await edit(fs, 'Places/Saltmere.md', 'greets everyone warmly', 'greets everyone coldly');
    reads.length = 0;
    const r = await idx.sync();
    expect(r).toMatchObject({ rebuilt: false, changed: ['Places/Saltmere.md'], added: [], removed: [], renamed: [] });
    expect(reads.filter((p) => p.endsWith('.md'))).toEqual(['Places/Saltmere.md']);
    expect(await c.all(`SELECT DISTINCT entry_id FROM fts_words WHERE fts_words MATCH 'coldly'`)).toEqual([
      { entry_id: SALTMERE },
    ]);
    await expectMatchesRebuild(c, fs);
  });

  it('mtime-only change is not a change', async () => {
    const { fs, idx, c } = await setup();
    fs.setMtime('Places/Saltmere.md', 987654);
    const r = await idx.sync();
    expect(r).toMatchObject({ rebuilt: false, changed: [], added: [], removed: [], renamed: [] });
    expect(await c.all(`SELECT mtime_ms FROM files WHERE path='Places/Saltmere.md'`)).toEqual([{ mtime_ms: 987654 }]);
    expect(await c.all(`SELECT mtime_ms FROM entries WHERE id=?`, [SALTMERE])).toEqual([{ mtime_ms: 987654 }]);
    await expectMatchesRebuild(c, fs);
  });

  it('detects renames by id', async () => {
    const { fs, idx, c } = await setup();
    await fs.rename('People/Maren Vos.md', 'People/Maren Vos the Elder.md');
    const r = await idx.sync();
    expect(r).toMatchObject({
      rebuilt: false, added: [], removed: [], changed: [],
      renamed: [{ from: 'People/Maren Vos.md', to: 'People/Maren Vos the Elder.md', id: MAREN }],
    });
    expect(await c.all(`SELECT title, path FROM entries WHERE id=?`, [MAREN])).toEqual([
      { title: 'Maren Vos the Elder', path: 'People/Maren Vos the Elder.md' },
    ]);
    expect(await c.all(`SELECT to_id, label FROM q_relations WHERE from_id=?`, [MAREN])).toEqual([
      { to_id: FOLK, label: 'Culture' },
    ]);
    // Wikilinks by the old title become unresolved.
    expect(await linkStatus(c, SALTMERE)).toEqual([{ raw: '[[Maren Vos]]', status: 'unresolved', target_id: null }]);
    await expectMatchesRebuild(c, fs);
  });

  it('detects renames via updatePaths', async () => {
    const { fs, idx, c } = await setup();
    await fs.rename('People/Maren Vos.md', 'People/Maren Vos the Elder.md');
    const r = await idx.updatePaths(['People/Maren Vos the Elder.md', 'People/Maren Vos.md']);
    expect(r.renamed).toEqual([{ from: 'People/Maren Vos.md', to: 'People/Maren Vos the Elder.md', id: MAREN }]);
    expect(r).toMatchObject({ added: [], removed: [], rebuilt: false });
    await expectMatchesRebuild(c, fs);
  });

  describe('case-only renames', () => {
    const lower = () => {
      const world = sampleWorld();
      world['People/maren vos.md'] = world['People/Maren Vos.md']!;
      delete world['People/Maren Vos.md'];
      return world;
    };
    const stores: [string, (files: Record<string, string | Uint8Array>) => Promise<{ fs: FileStore; done: () => void }>][] = [
      ['memoryFileStore', (f) => Promise.resolve({ fs: memoryFileStore(f), done: () => undefined })],
      [
        'memoryFileStore (case-insensitive)',
        (f) => Promise.resolve({ fs: memoryFileStore(f, { caseInsensitive: true }), done: () => undefined }),
      ],
      [
        'Node FileStore (temp dir)',
        async (f) => {
          const dir = mkdtempSync(join(tmpdir(), 'purana-case-'));
          for (const [p, v] of Object.entries(f)) {
            mkdirSync(dirname(join(dir, p)), { recursive: true });
            writeFileSync(join(dir, p), v);
          }
          return { fs: createNodeFileStore(dir), done: () => rmSync(dir, { recursive: true, force: true }) };
        },
      ],
    ];
    for (const [name, make] of stores) {
      for (const via of ['sync', 'updatePaths'] as const) {
        it(`${name}: detected via ${via}`, async () => {
          const { fs, done } = await make(lower());
          try {
            const idx = await openIndex({ fs, db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
            await idx.rebuild();
            const c = idx.connection();
            await fs.rename('People/maren vos.md', 'People/Maren Vos.md');
            const r =
              via === 'sync' ? await idx.sync() : await idx.updatePaths(['People/maren vos.md', 'People/Maren Vos.md']);
            expect(r).toMatchObject({
              rebuilt: false, added: [], removed: [], changed: [],
              renamed: [{ from: 'People/maren vos.md', to: 'People/Maren Vos.md', id: MAREN }],
            });
            expect(await c.all(`SELECT path, title FROM entries WHERE id=?`, [MAREN])).toEqual([
              { path: 'People/Maren Vos.md', title: 'Maren Vos' },
            ]);
            expect(await c.all(`SELECT path FROM files WHERE path LIKE 'People/%' ORDER BY path`)).toEqual([
              { path: 'People/Maren Vos.md' },
            ]);
            expect((await idx.problems()).filter((p) => p.code === 'id.duplicate')).toEqual([]);
            await expectMatchesRebuild(c, fs);
            await idx.close();
          } finally {
            done();
          }
        });
      }
    }
  });

  it('re-resolves links when a second entry takes the same title', async () => {
    const { fs, idx, c } = await setup();
    expect(await linkStatus(c, MAREN)).toEqual([{ raw: '[[Saltmere]]', status: 'resolved', target_id: SALTMERE }]);
    await write(fs, 'Old/Saltmere.md', '---\nid: 01JC9XC0000000000000000DDD\n---\nThe old town.\n');
    const r = await idx.sync();
    expect(r).toMatchObject({ added: ['Old/Saltmere.md'], changed: [], removed: [] });
    expect(await linkStatus(c, MAREN)).toEqual([{ raw: '[[Saltmere]]', status: 'ambiguous', target_id: null }]);
    expect((await idx.problems()).filter((p) => p.code === 'link.ambiguous').map((p) => p.path)).toEqual([
      'People/Maren Vos.md',
    ]);
    await expectMatchesRebuild(c, fs);

    await fs.remove('Old/Saltmere.md');
    const r2 = await idx.updatePaths(['Old/Saltmere.md']);
    expect(r2).toMatchObject({ removed: ['Old/Saltmere.md'], added: [], changed: [] });
    expect(await linkStatus(c, MAREN)).toEqual([{ raw: '[[Saltmere]]', status: 'resolved', target_id: SALTMERE }]);
    expect((await idx.problems()).filter((p) => p.code === 'link.ambiguous')).toEqual([]);
    await expectMatchesRebuild(c, fs);
  });

  it('rebuilds on settings change', async () => {
    const { fs, idx, c } = await setup();
    expect(await c.all(`SELECT visibility FROM entries WHERE id=?`, [MAREN])).toEqual([{ visibility: '["ana","bo"]' }]);
    await edit(fs, 'purana.yaml', 'members: [ana, bo]', 'members: [ana]');
    const r = await idx.sync();
    expect(r.rebuilt).toBe(true);
    expect(await c.all(`SELECT visibility FROM entries WHERE id=?`, [MAREN])).toEqual([{ visibility: '["ana"]' }]);
    await expectMatchesRebuild(c, fs);
    expect((await idx.updatePaths(['purana.yaml'])).rebuilt).toBe(true);
  });

  it('reprocesses entries when their template changes', async () => {
    const { fs, idx, c } = await setup();
    await edit(fs, 'templates/npc.yaml', 'inverse: People', 'inverse: Folk');
    const r = await idx.sync();
    expect(r).toMatchObject({ rebuilt: false, changed: ['templates/npc.yaml'] });
    expect(await c.all(`SELECT to_id, label FROM q_relations WHERE from_id=?`, [FOLK])).toEqual([
      { to_id: MAREN, label: 'Folk' },
    ]);
    await expectMatchesRebuild(c, fs);
  });

  it('keeps the indexed file canonical on duplicate id', async () => {
    const { fs, idx, c } = await setup();
    const maren = fs.snapshot()['People/Maren Vos.md']!;
    await write(fs, 'People/Maren Vos (conflicted copy).md', maren);
    await idx.sync();
    // Ranking agrees with the known path here, so a fresh rebuild is the oracle.
    await expectMatchesRebuild(c, fs);

    // 'People/A Maren.md' sorts first, so a fresh build would pick it; the index keeps the known file.
    // The fresh rebuild has no knownPathForId, so compare against expectations instead.
    await write(fs, 'People/A Maren.md', maren);
    const r = await idx.sync();
    expect(r.added).toEqual(['People/A Maren.md']);
    expect(await c.all(`SELECT path FROM entries WHERE id=?`, [MAREN])).toEqual([{ path: 'People/Maren Vos.md' }]);
    expect(await c.all(`SELECT path, entry_id FROM files WHERE path LIKE 'People/%' ORDER BY path`)).toEqual([
      { path: 'People/A Maren.md', entry_id: null },
      { path: 'People/Maren Vos (conflicted copy).md', entry_id: null },
      { path: 'People/Maren Vos.md', entry_id: MAREN },
    ]);
    const dups = (await idx.problems()).filter((p) => p.code === 'id.duplicate');
    expect(dups.map((p) => [p.path, (p.data as { canonicalPath: string }).canonicalPath]).sort()).toEqual([
      ['People/A Maren.md', 'People/Maren Vos.md'],
      ['People/Maren Vos (conflicted copy).md', 'People/Maren Vos.md'],
    ]);
    expect((await freshDump(fs)).entries).toContainEqual(expect.objectContaining({ path: 'People/A Maren.md' }));
  });

  it('full rebuilds keep the indexed canonical file of a duplicate id (settings change and explicit)', async () => {
    const { fs, idx, c } = await setup();
    const maren = fs.snapshot()['People/Maren Vos.md']!;
    expect(maren).toContain('visibility: [party]');
    // Sorts first and is public: a rebuild without the known paths would make it canonical.
    await write(fs, 'People/A Maren.md', maren.replace('visibility: [party]', 'visibility: everyone'));
    const gen = fs.snapshot()['generators/coastal-names.md']!;
    await write(fs, 'generators/a-names.md', gen);
    await idx.sync();
    const canonical = async () => {
      expect(await c.all(`SELECT path, visibility FROM entries WHERE id=?`, [MAREN])).toEqual([
        { path: 'People/Maren Vos.md', visibility: '["ana","bo"]' },
      ]);
      expect(await c.all(`SELECT path FROM generators`)).toEqual([{ path: 'generators/coastal-names.md' }]);
      expect(await c.all(`SELECT entry_id FROM files WHERE path='People/A Maren.md'`)).toEqual([{ entry_id: null }]);
    };
    await canonical();

    await edit(fs, 'purana.yaml', 'name: The Shattered Coast', 'name: The Broken Coast');
    expect((await idx.sync()).rebuilt).toBe(true);
    await canonical();

    expect((await idx.rebuild()).rebuilt).toBe(true);
    await canonical();
  });

  it('promotes a quarantined copy when the canonical entry is removed', async () => {
    const { fs, idx, c } = await setup();
    const maren = fs.snapshot()['People/Maren Vos.md']!;
    await write(fs, 'People/Maren Vos (conflicted copy).md', maren);
    await write(fs, 'People/Zed Maren.md', maren);
    await idx.sync();
    await fs.remove('People/Maren Vos.md');
    const r = await idx.sync();
    expect(r).toMatchObject({ removed: ['People/Maren Vos.md'], renamed: [] });
    expect(await c.all(`SELECT path FROM entries WHERE id=?`, [MAREN])).toEqual([{ path: 'People/Zed Maren.md' }]);
    const dups = (await idx.problems()).filter((p) => p.code === 'id.duplicate');
    expect(dups.map((p) => [p.path, (p.data as { canonicalPath: string }).canonicalPath])).toEqual([
      ['People/Maren Vos (conflicted copy).md', 'People/Zed Maren.md'],
    ]);
    await expectMatchesRebuild(c, fs);
  });

  it('survives a file vanishing between list and read', async () => {
    const files = sampleWorld();
    const fs = memoryFileStore(files);
    const ghosts = new Set<string>();
    const store: FileStore = {
      ...fs,
      async *list(dir, opts) {
        yield* fs.list(dir, opts);
        for (const g of ghosts) yield { path: g, size: 3, mtimeMs: 1 };
      },
      read: (p) => (ghosts.has(p) ? Promise.reject(new FileNotFoundError(p)) : fs.read(p)),
    };
    const idx = await openIndex({ fs: store, db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
    await idx.rebuild();
    const c = idx.connection();

    ghosts.add('Notes/Ghost.md');
    const r = await idx.sync();
    expect(r).toMatchObject({ added: [], changed: [], removed: [] });
    expect(await c.all(`SELECT 1 FROM files WHERE path='Notes/Ghost.md'`)).toEqual([]);

    // An indexed file that is still listed but can no longer be read is removed.
    ghosts.add('Places/Saltmere.md');
    const r2 = await idx.sync();
    expect(r2.removed).toEqual(['Places/Saltmere.md']);
    ghosts.delete('Places/Saltmere.md');

    ghosts.delete('Notes/Ghost.md');
    await write(fs, 'Notes/Ghost.md', 'boo\n');
    const r3 = await idx.sync();
    expect(r3.added.sort()).toEqual(['Notes/Ghost.md', 'Places/Saltmere.md']);
    await expectMatchesRebuild(c, store);

    // updatePaths with a vanished new path skips it.
    const r4 = await idx.updatePaths(['Notes/Never.md']);
    expect(r4).toMatchObject({ added: [], removed: [], changed: [] });
  });

  it('rebuilds on schema mismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'purana-sync-'));
    try {
      const path = join(dir, 'index.sqlite');
      const db = createNodeDatabase();
      const deps = { fs: memoryFileStore(sampleWorld()), db, platform: testPlatform(), indexPath: path };
      const first = await openIndex(deps);
      await first.rebuild();
      expect((await first.sync()).rebuilt).toBe(false);
      await first.close();

      const raw = await db.open(path, 'readwrite');
      await raw.run(`UPDATE meta SET value='0' WHERE key='schema_version'`);
      await raw.close();

      const idx = await openIndex(deps);
      expect((await idx.sync()).rebuilt).toBe(true);
      expect(await idx.connection().all(`SELECT COUNT(*) AS n FROM entries`)).toEqual([{ n: 3 }]);
      expect((await idx.sync()).rebuilt).toBe(false);
      await idx.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('incremental sync equivalence', () => {
  it('matches a fresh rebuild across a sequence of edits', async () => {
    const { fs, idx, c } = await setup();
    const steps: (() => Promise<unknown>)[] = [
      // A new entry whose relation targets an entry that does not exist yet.
      () => write(fs, 'People/Tobin.md',
        '---\nid: 01JC9XC0000000000000000TTT\ntemplate: npc\nallies: [01JC9XC0000000000000000HHH]\n---\nSee [[Hallard]] and ![[map.png]] and [x](../Places/Saltmere.md).\n'),
      // The relation target appears; Tobin's [[Hallard]] resolves.
      () => write(fs, 'People/Hallard.md', '---\nid: 01JC9XC0000000000000000HHH\naliases: [Old Hal]\n---\nHal.\n'),
      // Asset the embed points to appears, then disappears.
      () => fs.writeAtomic('assets/map.png', new Uint8Array([1, 2, 3])),
      () => fs.remove('assets/map.png'),
      // Alias change makes a link resolve by alias.
      () => edit(fs, 'Places/Saltmere.md', 'See [[Maren Vos]].', 'See [[Maren Vos]] and [[Old Hal]].'),
      () => edit(fs, 'People/Hallard.md', 'aliases: [Old Hal]', 'aliases: [Young Hal]'),
      // Relation target disappears.
      () => fs.remove('People/Hallard.md'),
      // Template becomes invalid, then is removed.
      () => write(fs, 'templates/npc.yaml', 'name: [broken\n'),
      () => fs.remove('templates/npc.yaml'),
      // A file without id, and invalid YAML.
      () => write(fs, 'Notes/Loose.md', 'loose [[Saltmere]] #idea\n'),
      () => write(fs, 'Notes/Loose.md', '---\nid: [\n---\nbroken\n'),
      // Generator changes and an 'other' file.
      () => edit(fs, 'generators/coastal-names.md', '- Vos', '- Vossen'),
      () => write(fs, 'data/thing.json', '{}'),
      () => fs.remove('Places/Saltmere.md'),
      // Partial-path and asset-basename links resolve when their target appears and break when it goes.
      () => write(fs, 'Notes/Paths.md', '---\nid: 01JC9XC0000000000000000NNN\n---\n[[Deep/Thing]]\n'),
      () => write(fs, 'Notes/Other.md',
        '---\nid: 01JC9XC0000000000000000MMM\n---\n[[thing]] ![[other/pic.png]] [y](../A/Deep/Thing.md) [[#Top]]\n'),
      () => write(fs, 'A/Deep/Thing.md', '---\nid: 01JC9XC0000000000000000QQQ\n---\nThing.\n'),
      () => fs.writeAtomic('assets/pics/pic.png', new Uint8Array([9])),
      () => fs.rename('A/Deep/Thing.md', 'B/Deep/Thing.md'),
      () => fs.writeAtomic('assets/more/pic.png', new Uint8Array([8])),
      () => fs.remove('assets/pics/pic.png'),
      () => fs.remove('B/Deep/Thing.md'),
    ];
    for (const step of steps) {
      await step();
      expect((await idx.sync()).rebuilt).toBe(false);
      await expectMatchesRebuild(c, fs);
    }
  });

  it('adds and drops relations when their target id appears and disappears', async () => {
    const { fs, idx, c } = await setup();
    const DRIFT = '01JC9XC0000000000000000CCC';
    await write(fs, 'People/Pell.md', `---\nid: 01JC9XC0000000000000000PPP\ntemplate: npc\nculture: ${DRIFT}\n---\nNo links here.\n`);
    await idx.sync();
    const rel = () => c.all(`SELECT src_id, dst_id FROM relations WHERE dst_id = ?`, [DRIFT]);
    expect(await rel()).toEqual([]);
    await write(fs, 'Cultures/Drift.md', `---\nid: ${DRIFT}\n---\nDrifters.\n`);
    expect((await idx.sync()).changed).toEqual([]);
    expect(await rel()).toEqual([{ src_id: '01JC9XC0000000000000000PPP', dst_id: DRIFT }]);
    await expectMatchesRebuild(c, fs);
    await fs.remove('Cultures/Drift.md');
    await idx.updatePaths(['Cultures/Drift.md']);
    expect(await rel()).toEqual([]);
    await expectMatchesRebuild(c, fs);
  });

  it('queues concurrent rebuild, sync and updatePaths', async () => {
    const { fs, idx, c } = await setup();
    await edit(fs, 'Places/Saltmere.md', 'warmly', 'gladly');
    const s1 = idx.sync();
    await fs.rename('People/Maren Vos.md', 'People/Maren.md');
    const u = idx.updatePaths(['People/Maren Vos.md', 'People/Maren.md']);
    const r = idx.rebuild();
    await write(fs, 'Old/Saltmere.md', '---\nid: 01JC9XC0000000000000000DDD\n---\nold\n');
    const s2 = idx.sync();
    const results = await Promise.all([s1, u, r, s2]);
    expect(results.map((x) => x.rebuilt)).toEqual([false, false, true, false]);
    await expectMatchesRebuild(c, fs);
  });

  it('rebuilds instead when the change set is large', async () => {
    const world = sampleWorld();
    for (let i = 0; i < 210; i++) {
      const id = '01JC9XD' + i.toString().padStart(19, '0');
      world[`Crowd/P${i}.md`] = `---\nid: ${id}\ntemplate: npc\nculture: ${FOLK}\n---\nSee [[P${(i + 1) % 210}]].\n`;
    }
    const { fs, idx, c } = await setup(world);
    await edit(fs, 'templates/npc.yaml', 'inverse: People', 'inverse: Folk');
    expect((await idx.sync()).rebuilt).toBe(true);
    await expectMatchesRebuild(c, fs);
    await edit(fs, 'Crowd/P3.md', 'See', 'Look at');
    expect((await idx.sync())).toMatchObject({ rebuilt: false, changed: ['Crowd/P3.md'] });
    await expectMatchesRebuild(c, fs);
  });

  it('lists problems in a deterministic, rebuild-identical order', async () => {
    const { fs, idx } = await setup();
    await write(fs, 'Notes/Loose.md', 'loose [[Nowhere]] [[Also nowhere]]\n');
    await write(fs, 'Old/Saltmere.md', '---\nid: 01JC9XC0000000000000000DDD\n---\n[[Gone]]\n');
    await idx.sync();
    const other = await openIndex({ fs, db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
    await other.rebuild();
    expect(await idx.problems()).toEqual(await other.problems());
    await other.close();
  });

  it('writes one call in one transaction', async () => {
    const inner = createNodeDatabase();
    let failAt = Infinity;
    let inserts = 0;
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
    const fs = memoryFileStore(sampleWorld());
    const idx = await openIndex({ fs, db, platform: testPlatform(), indexPath: ':memory:' });
    await idx.rebuild();
    const before = await dumpIndex(idx.connection());
    await fs.rename('People/Maren Vos.md', 'People/Maren.md');
    await write(fs, 'Old/Saltmere.md', '---\nid: 01JC9XC0000000000000000DDD\n---\nold\n');
    inserts = 0;
    failAt = 5;
    await expect(idx.sync()).rejects.toThrow('boom');
    expect(await dumpIndex(idx.connection())).toEqual(before);
    failAt = Infinity;
    await idx.sync();
    await expectMatchesRebuild(idx.connection(), fs);
  });

  it('rolls back the whole sync when a batched runMany fails after part of it was written', async () => {
    const inner = createNodeDatabase();
    let armed = false;
    let batchFailures = 0;
    const db: Database = {
      async open(path, mode) {
        const real = await inner.open(path, mode);
        return {
          exec: (s) => real.exec(s),
          all: (s, p, o) => real.all(s, p, o),
          transaction: (fn) => real.transaction(fn),
          close: () => real.close(),
          run: (s, p) => real.run(s, p),
          async runMany(s, rows) {
            if (armed && /^\s*INSERT/i.test(s) && rows.length > 0) {
              // Write the first row for real, then fail: the batch itself is atomic, so this
              // simulates a failure after earlier batches succeeded; the outer transaction must undo them.
              await real.runMany(s, rows.slice(0, 1));
              batchFailures++;
              throw new Error('batch-boom');
            }
            return real.runMany(s, rows);
          },
        };
      },
    };
    const fs = memoryFileStore(sampleWorld());
    const idx = await openIndex({ fs, db, platform: testPlatform(), indexPath: ':memory:' });
    await idx.rebuild();
    const before = await dumpIndex(idx.connection());
    await fs.rename('People/Maren Vos.md', 'People/Maren.md');
    await write(fs, 'Old/Saltmere.md', '---\nid: 01JC9XC0000000000000000DDD\n---\nold\n');
    armed = true;
    await expect(idx.sync()).rejects.toThrow('batch-boom');
    expect(batchFailures).toBe(1);
    expect(await dumpIndex(idx.connection())).toEqual(before);
    armed = false;
    await idx.sync();
    await expectMatchesRebuild(idx.connection(), fs);
  });
});
