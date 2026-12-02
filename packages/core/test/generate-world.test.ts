// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createNodeDatabase } from '../../adapter-node/src/index.js';
import { openIndex, scanWorld } from '../src/index.js';
import { generateWorld, memoryFileStore, testPlatform } from '../src/testing/index.js';

describe('generateWorld', () => {
  it('is deterministic', () => {
    expect(generateWorld({ seed: 7, entries: 200 })).toEqual(generateWorld({ seed: 7, entries: 200 }));
  });

  it('differs between seeds', () => {
    expect(generateWorld({ seed: 7, entries: 50 })).not.toEqual(generateWorld({ seed: 8, entries: 50 }));
  });

  it('produces the requested features', async () => {
    const scan = await scanWorld(memoryFileStore(generateWorld({ seed: 7, entries: 1000 })), testPlatform());
    expect(scan.entries.length).toBeGreaterThan(980);
    const codes = new Set(scan.problems.map((p) => p.code));
    expect(codes.has('frontmatter.invalid-yaml')).toBe(true);
    expect(codes.has('id.missing')).toBe(true);
    // No visibility or template problems: generated ids and values are valid.
    expect([...codes].filter((c) => c.startsWith('visibility.') || c.startsWith('template.') || c.startsWith('settings.'))).toEqual([]);
  });

  it('produces unresolved and ambiguous links in the index', async () => {
    const fs = memoryFileStore(generateWorld({ seed: 7, entries: 1000 }));
    const index = await openIndex({ fs, db: createNodeDatabase({ rootDir: '.' }), platform: testPlatform(), indexPath: ':memory:' });
    try {
      await index.rebuild();
      const codes = new Set((await index.problems()).map((p) => p.code));
      expect(codes.has('link.ambiguous')).toBe(true);
      expect(codes.has('link.unresolved')).toBe(true);
    } finally {
      await index.close();
    }
  });

  it('spreads entries over nested folders', () => {
    const paths = Object.keys(generateWorld({ seed: 3, entries: 300 })).filter((p) => p.endsWith('.md'));
    const deep = new Set(paths.filter((p) => p.split('/').length >= 4).map((p) => p.split('/').slice(0, -1).join('/')));
    expect(deep.size).toBeGreaterThanOrEqual(3);
  });

  it('honours players and groups', () => {
    const w = generateWorld({ seed: 1, entries: 20, players: 5, groups: 2 });
    expect(w['purana.yaml']).toContain('id: p5');
    expect(w['purana.yaml']).toContain('id: g2');
  });
});
