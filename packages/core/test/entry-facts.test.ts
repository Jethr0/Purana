// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { viewerRegistry, parseSettings, parseTemplate } from '../src/index.js';
import { extractEntryFacts, type EntryContext, type FileMeta } from '../src/world/entry-facts.js';
import { sampleWorld, testPlatform } from '../src/testing/index.js';

const platform = testPlatform();
const enc = new TextEncoder();
const sha = (s: string) => platform.sha256(enc.encode(s));
const { settings } = parseSettings(sampleWorld()['purana.yaml'] as string);
const ctx: EntryContext = { settings, registry: viewerRegistry(settings), templates: new Map() };
const meta = (path: string): FileMeta => ({ path, size: 0, mtimeMs: 0, sha256: 'x' });
const run = (path: string, text: string, c: EntryContext = ctx) => extractEntryFacts(meta(path), text, c, sha);
const ID = '01JC9XC0000000000000000AAA';

describe('extractEntryFacts', () => {
  it('tags union frontmatter and inline, dedup case-insensitively', async () => {
    const f = await run('A.md', `---\nid: ${ID}\ntags: ["#Foo", bar]\n---\nhi #foo #baz\n`);
    expect(f.tags).toEqual(['Foo', 'bar', 'baz']);
  });

  it('aliases accept a single string; generators keep valid ULIDs; source string or null', async () => {
    const f = await run('A.md', `---\nid: ${ID}\naliases: Solo\ngenerators: [${ID}, nope, 3]\nsource: 5\n---\n`);
    expect(f.aliases).toEqual(['Solo']);
    expect(f.generators).toEqual([ID]);
    expect(f.source).toBeNull();
  });

  it('invalid id value reports id.invalid and id.missing', async () => {
    const f = await run('A.md', `---\nid: abc\nvisibility: everyone\n---\n`);
    expect(f.hasId).toBe(false);
    expect(f.audience.size).toBe(0);
    expect(f.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['id.invalid', 'id.missing']));
  });

  it('problem offsets are file-relative', async () => {
    const f = await run('A.md', `---\nid: ${ID}\n---\n\n%% purana:visible dm\nx\n`);
    const p = f.problems.find((x) => x.code === 'visibility.malformed-marker')!;
    expect(p.path).toBe('A.md');
    expect(p.startOffset).toBe(f.bodyStart + 1);
  });

  it('generator flag values', async () => {
    expect((await run('G.md', `---\nid: ${ID}\nfcg-generator: false\n---\n`)).isGenerator).toBe(false);
    expect((await run('G.md', `---\nid: ${ID}\nfcg-generator: ""\n---\n`)).isGenerator).toBe(false);
    const g = await run('G.md', `---\nid: ${ID}\nfcg-generator: yes-please\nvisibility: everyone\n---\n`);
    expect(g.isGenerator).toBe(true);
    expect(g.audience.size).toBe(0);
    expect(g.generatorKey).toBeNull();
  });

  it('malformed entry visibility is an error', async () => {
    const f = await run('A.md', `---\nid: ${ID}\nvisibility: [nobody]\n---\n`);
    expect(f.problems.find((p) => p.code === 'visibility.unknown-id')?.severity).toBe('error');
  });

  const bodyText = (f: Awaited<ReturnType<typeof run>>) => f.fts.filter((r) => r.part === 'body');

  it('FTS: hidden text without blank lines around markers does not leak into wider rows', async () => {
    const f = await run('A.md', `---\nid: ${ID}\nvisibility: everyone\n---\nPublic line\n%% purana:visible dm %%\nTOPSECRET\n%% /purana:visible %%\nAfter\n`);
    const rows = bodyText(f);
    const wide = rows.filter((r) => f.regions[r.blockOrd!]!.audience.has('public'));
    expect(wide.length).toBeGreaterThan(0);
    for (const r of wide) {
      expect(r.body).not.toContain('TOPSECRET');
      expect(r.body).not.toContain('purana:');
    }
    const hidden = rows.filter((r) => r.body.includes('TOPSECRET'));
    expect(hidden).toHaveLength(1);
    expect(f.regions[hidden[0]!.blockOrd!]!.audience.size).toBe(0);
    expect(rows.every((r) => !r.body.includes('purana:'))).toBe(true);
  });

  it('FTS: marker inside a list item continuation stays in its own region', async () => {
    const f = await run(
      'A.md',
      `---\nid: ${ID}\nvisibility: everyone\n---\n- item\n  %% purana:visible dm %%\n  SECRET\n  %% /purana:visible %%\n- last\n`,
    );
    const rows = bodyText(f).filter((r) => r.body.includes('SECRET'));
    expect(rows).toHaveLength(1);
    expect(f.regions[rows[0]!.blockOrd!]!.audience.size).toBe(0);
    expect(bodyText(f).filter((r) => f.regions[r.blockOrd!]!.audience.has('public')).some((r) => r.body.includes('SECRET'))).toBe(false);
  });

  it('links are extracted per region and never leak hidden label text', async () => {
    const f = await run(
      'A.md',
      `---\nid: ${ID}\nvisibility: everyone\n---\n[lab\n%% purana:visible dm %%\nTOPSECRET\n%% /purana:visible %%\nmore](x.md)\n`,
    );
    for (const l of f.links) {
      expect(l.raw).not.toContain('TOPSECRET');
      expect(l.label ?? '').not.toContain('TOPSECRET');
    }
    expect(f.regions.filter((r) => r.audience.has('public')).length).toBeGreaterThan(0);
  });

  it('a link in a dm block gets that region and a body-relative start', async () => {
    const f = await run(
      'A.md',
      `---\nid: ${ID}\nvisibility: everyone\n---\nopen [[Pub]]\n%% purana:visible dm %%\nhidden [[Hid]]\n%% /purana:visible %%\n`,
    );
    const body = `open [[Pub]]\n%% purana:visible dm %%\nhidden [[Hid]]\n%% /purana:visible %%\n`;
    const hid = f.links.find((l) => l.target === 'Hid')!;
    expect(f.regions[hid.regionOrd]!.audience.size).toBe(0);
    expect(body.slice(hid.start, hid.start + hid.raw.length)).toBe(hid.raw);
    const pub = f.links.find((l) => l.target === 'Pub')!;
    expect(f.regions[pub.regionOrd]!.audience.has('public')).toBe(true);
    expect(body.slice(pub.start, pub.start + pub.raw.length)).toBe(pub.raw);
  });

  it('entry-level malformed visibility value is an error', async () => {
    const f = await run('A.md', `---\nid: ${ID}\nvisibility: 5\n---\n`);
    expect(f.problems.find((p) => p.code === 'visibility.malformed-value')?.severity).toBe('error');
  });

  it('tags from narrower regions are excluded; same-audience region tags are included', async () => {
    const f = await run(
      'A.md',
      `---\nid: ${ID}\nvisibility: everyone\ntags: [fm]\n---\nopen #opentag\n%% purana:visible dm %%\nhidden #secrettag\n%% /purana:visible %%\n%% purana:visible everyone %%\nagain #sametag\n%% /purana:visible %%\n`,
    );
    expect(f.tags).toEqual(['fm', 'opentag', 'sametag']);
  });

  it('field fts rows render values and skip mismatched fields', async () => {
    const t = parseTemplate(
      'thing',
      `name: Thing\nversion: 1\nfields:\n  - { key: tags_list, kind: list, label: L, of: { kind: text } }\n  - { key: born, kind: date, label: B }\n  - { key: age, kind: number, label: A }\n  - { key: bad, kind: number, label: Bad }\n`,
    ).template!;
    const c: EntryContext = { ...ctx, templates: new Map([['thing', t]]) };
    const f = await run(
      'A.md',
      `---\nid: ${ID}\ntemplate: thing\ntags_list: [a, b]\nborn: { text: Year 3 }\nage: 42\nbad: nope\n---\n`,
      c,
    );
    const field = (k: string) => f.fts.find((r) => r.part === `field:${k}`)?.fields;
    expect(field('tags_list')).toBe('a, b');
    expect(field('born')).toBe('Year 3');
    expect(field('age')).toBe('42');
    expect(field('bad')).toBeUndefined();
  });
});
