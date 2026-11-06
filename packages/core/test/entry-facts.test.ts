// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { defaultSettings, viewerRegistry, parseSettings } from '../src/index.js';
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

  it('defaultSettings is usable', () => {
    expect(defaultSettings().ignore).toEqual([]);
  });
});
