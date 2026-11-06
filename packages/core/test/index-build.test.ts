// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createNodeDatabase } from '../../adapter-node/src/index.js';
import { memoryFileStore, sampleWorld, testPlatform } from '../src/testing/index.js';
import { openIndex, SCHEMA_VERSION } from '../src/index.js';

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
    expect(await c.all(`SELECT value FROM meta WHERE key='schema_version'`)).toEqual([{ value: '1' }]);
    expect(SCHEMA_VERSION).toBe('1');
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
