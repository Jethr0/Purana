// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { isUlid, type FileStore } from '../src/index.js';
import { NotAWorldError, scanWorld } from '../src/world/load.js';
import { memoryFileStore, sampleWorld, testPlatform } from '../src/testing/index.js';

const MAREN = 'People/Maren Vos.md';
const COPY = "People/Maren Vos (Ana's conflicted copy 2026-11-06).md";

describe('scanWorld', () => {
  it('sample ids are valid ULIDs', () => {
    for (const id of ['01JC9X7B1VQ3H8E2D5K4M9TNPR', '01JC9XA0000000000000000S7T']) expect(isUlid(id)).toBe(true);
  });

  it('extracts Maren', async () => {
    const scan = await scanWorld(memoryFileStore(sampleWorld()), testPlatform());
    const m = scan.entries.find((e) => e.title === 'Maren Vos')!;
    expect(m).toMatchObject({
      id: '01JC9X4ZQ6M5B8T2R7W3N0KDYA',
      hasId: true,
      template: 'npc',
      templateVersion: 2,
      aliases: ['The Salt Widow'],
      tags: ['saltmere', 'merchant'],
    });
    expect([...m.audience].sort()).toEqual(['ana', 'bo']);
    expect(m.relations).toEqual([expect.objectContaining({ field: 'culture', label: 'Culture', inverseLabel: 'People' })]);
    expect(m.fts.map((r) => r.part)).toEqual(
      expect.arrayContaining(['head', 'body', 'field:status', 'field:secret_goal']),
    );
    expect(scan.entries.map((e) => e.file.path)).toEqual([...scan.entries.map((e) => e.file.path)].sort());
    expect(scan.assets.map((a) => a.path)).toEqual(['assets/maren-vos.webp']);
    expect(scan.templates.has('npc')).toBe(true);
    expect(scan.problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('sample links: Saltmere links to Maren Vos', async () => {
    const scan = await scanWorld(memoryFileStore(sampleWorld()), testPlatform());
    const s = scan.entries.find((e) => e.title === 'Saltmere')!;
    expect(s.links.map((l) => l.target)).toEqual(['Maren Vos']);
    expect(s.links[0]!.regionOrd).toBe(s.regions.filter((r) => !r.isMarker).at(-1)!.ord);
  });

  it('generator files are not entries', async () => {
    const scan = await scanWorld(memoryFileStore(sampleWorld()), testPlatform());
    expect(scan.entries.some((e) => e.file.path === 'generators/coastal-names.md')).toBe(false);
    expect(scan.generators).toHaveLength(1);
    expect(scan.generators[0]).toMatchObject({ isGenerator: true, generatorKey: 'coastal-names', hasId: true });
    expect(scan.generators[0]!.audience.size).toBe(0);
  });

  it('missing id gives a temporary id and DM-only', async () => {
    const files = { ...sampleWorld(), 'Notes/Loose.md': '---\nvisibility: everyone\n---\nhello\n' };
    const scan = await scanWorld(memoryFileStore(files), testPlatform());
    const e = scan.entries.find((x) => x.title === 'Loose')!;
    expect(e.hasId).toBe(false);
    expect(e.id.startsWith('~')).toBe(true);
    expect(e.id).toHaveLength(26);
    expect(e.audience.size).toBe(0);
    expect(e.problems.map((p) => p.code)).toContain('id.missing');
    expect(e.problems.every((p) => p.path === 'Notes/Loose.md')).toBe(true);
  });

  it('invalid YAML gives a DM-only raw entry', async () => {
    const files = { ...sampleWorld(), 'Notes/Bad.md': '---\nid: [oops\n---\nbody text\n' };
    const scan = await scanWorld(memoryFileStore(files), testPlatform());
    const e = scan.entries.find((x) => x.title === 'Bad')!;
    expect(e.invalidYaml).toBe(true);
    expect(e.audience.size).toBe(0);
    expect(e.regions).toHaveLength(1);
    expect(e.regions[0]!.audience.size).toBe(0);
    const p = e.problems.find((x) => x.code === 'frontmatter.invalid-yaml')!;
    expect(p.data).toMatchObject({ line: expect.any(Number) });
  });

  it('unknown template gives a warning and no fields', async () => {
    const files = { ...sampleWorld(), 'Notes/T.md': `---\nid: 01JC9XC0000000000000000AAA\ntemplate: nope\nfoo: 1\n---\n` };
    const scan = await scanWorld(memoryFileStore(files), testPlatform());
    const e = scan.entries.find((x) => x.title === 'T')!;
    expect(e.fields).toEqual({});
    expect(e.problems.find((p) => p.code === 'template.unknown')?.severity).toBe('warning');
  });

  it('duplicate ids: first path wins on fresh scan', async () => {
    const files = { ...sampleWorld(), [COPY]: sampleWorld()[MAREN]! };
    const scan = await scanWorld(memoryFileStore(files), testPlatform());
    expect(scan.entries.filter((e) => e.id === '01JC9X4ZQ6M5B8T2R7W3N0KDYA').map((e) => e.file.path)).toEqual([MAREN]);
    expect(scan.quarantined).toHaveLength(1);
    expect(scan.quarantined[0]).toMatchObject({ reason: 'duplicate-id', canonicalPath: MAREN });
    expect(scan.quarantined[0]!.facts.file.path).toBe(COPY);
    expect(scan.quarantined[0]!.facts.audience.size).toBe(0);
    expect(scan.quarantined[0]!.facts.regions.every((r) => r.audience.size === 0)).toBe(true);
    const codes = scan.problems.map((p) => p.code);
    expect(codes).toContain('id.duplicate');
    expect(codes).toContain('file.sync-conflict');
  });

  it('duplicate ids: known path wins', async () => {
    const files = { ...sampleWorld(), [COPY]: sampleWorld()[MAREN]! };
    const scan = await scanWorld(memoryFileStore(files), testPlatform(), {
      knownPathForId: (id) => (id === '01JC9X4ZQ6M5B8T2R7W3N0KDYA' ? COPY : undefined),
    });
    expect(scan.entries.find((e) => e.id === '01JC9X4ZQ6M5B8T2R7W3N0KDYA')!.file.path).toBe(COPY);
    expect(scan.quarantined[0]!.facts.file.path).toBe(MAREN);
    expect(scan.quarantined[0]!.canonicalPath).toBe(COPY);
  });

  it('missing purana.yaml', async () => {
    await expect(scanWorld(memoryFileStore({ 'a.md': 'x' }), testPlatform())).rejects.toBeInstanceOf(NotAWorldError);
  });

  it('file deleted mid-scan is skipped', async () => {
    const base = memoryFileStore(sampleWorld());
    const fs: FileStore = {
      ...base,
      async *list(dir, opts) {
        yield* base.list(dir, opts);
        yield { path: 'Gone.md', size: 1, mtimeMs: 1 };
      },
      read: (p) => base.read(p),
    };
    const scan = await scanWorld(fs, testPlatform());
    expect(scan.entries.some((e) => e.file.path === 'Gone.md')).toBe(false);
    expect(scan.problems.some((p) => p.path === 'Gone.md')).toBe(false);
  });

  it('other read errors give file.unreadable', async () => {
    const base = memoryFileStore(sampleWorld());
    const fs: FileStore = {
      ...base,
      read: (p) => (p === MAREN ? Promise.reject(new Error('EACCES')) : base.read(p)),
    };
    const scan = await scanWorld(fs, testPlatform());
    expect(scan.problems.find((p) => p.path === MAREN)?.code).toBe('file.unreadable');
  });

  it('ignored files are never read', async () => {
    const base = memoryFileStore({ ...sampleWorld(), 'Scratch/x.md': 'x', '.hidden/y.md': 'y' });
    const reads: string[] = [];
    const fs: FileStore = { ...base, read: (p) => (reads.push(p), base.read(p)) };
    await scanWorld(fs, testPlatform());
    expect(reads.some((p) => p.startsWith('Scratch/') || p.startsWith('.hidden/'))).toBe(false);
  });
});
