// SPDX-License-Identifier: AGPL-3.0-or-later
// Records and checks fixtures/parity/regex/resolve.json, which crates/core/tests/parity_regex_resolve.rs
// reads. The three regexes of links/resolve.ts (the .md strip and the two extension tests) are
// exercised through linkTargetKey, linkKeys, pathSuffixKeys and resolveLink with targets that
// separate ECMAScript matching from Unicode matching. With PURANA_PARITY_RECORD=1 the fixture is
// rewritten; otherwise it is compared.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildLinkCatalog,
  linkKeys,
  linkTargetKey,
  pathSuffixKeys,
  resolveLink,
  type CatalogEntry,
} from '../../src/links/resolve.js';

const file = fileURLToPath(new URL('../../../../fixtures/parity/regex/resolve.json', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';

const wave = '\u{1F30A}';
const tilde = '\uff5e';

const entries: CatalogEntry[] = [
  { id: 'S', path: 'Places/Saltmere.md', title: 'Saltmere', aliases: [] },
  { id: 'W', path: 'Notes/Dr.Who.md', title: 'Dr.Who', aliases: ['Mk.II'] },
  { id: 'K', path: 'Places/\u212aelp.MD', title: '\u212aelp', aliases: [] },
  { id: 'L', path: 'Places/Ma\u017fk.md', title: 'Ma\u017fk', aliases: ['Tall.\u017f'] },
  { id: `${wave}1`, path: `Wave/${wave}Tide.md`, title: 'Tide', aliases: [] },
  { id: `${tilde}1`, path: `Wave/${tilde}Tide.md`, title: 'Tide', aliases: [] },
  { id: 'N', path: 'Notes/Spaced .md', title: 'Spaced', aliases: [] },
  { id: `${wave}2`, path: 'X/Deep/Tide.md', title: 'Deep One', aliases: [] },
  { id: `${tilde}2`, path: 'Y/Deep/Tide.md', title: 'Deep Two', aliases: [] },
  { id: 'D', path: 'Index.md', title: 'Index', aliases: ['A.\u0085B'] },
];
const assets = [
  'assets/Maren.WEBP',
  'assets/a/dup.png',
  'assets/b/dup.png',
  'docs/Sheet.PDF',
  'assets/\u017f.png',
  'assets/\u212a.png',
  'assets/x.\u0085y',
  `assets/${wave}.png`,
  `assets/${tilde}.png`,
  'assets/x.\ufeff',
  'assets/x. ',
  'assets/x.\u00a0',
  'assets/x.\u3000',
  'assets/x. y',
];

const targets = [
  '', 'Saltmere', 'saltmere.md', 'Saltmere.MD', 'Saltmere.Md', 'Places/Saltmere', 'Places/Saltmere.mD',
  'Dr.Who', 'dr.who.md', 'Notes/Dr.Who', 'Mk.II', 'mk.ii',
  '\u212aelp', 'kelp', 'Kelp.MD', 'Ma\u017fk', 'mask', 'Tall.\u017f', 'tall.s',
  'x.\ufeff', 'x.\u0085', `x.${wave}`, 'x.\u212a', 'x.\u017f', 'x. y', 'x. ', 'x.\u00a0', 'x.\u3000',
  'a.b.c', 'a.', '.md', 'dir.d/name', 'dir.d/name.md', 'Spaced .md', 'Spaced ',
  'maren.webp', 'Maren.WEBP', 'sheet.pdf', 'dup.png', 'a/dup.png', '\u017f.png', 's.png', '\u212a.png', 'k.png',
  'x.\u0085y', 'A.\u0085B', `${wave}.png`, `${tilde}.png`, 'Deep/Tide', 'Tide', `Wave/${wave}Tide`, 'Wave/Tide',
  '../Index.md', './Index', '/Index.md', '../../Index.md', 'Places/../Index.md', '#', 'Index',
];
const kinds = ['wikilink', 'embed', 'mdlink'] as const;
const froms = ['Places/a.md', 'Index.md'];

function build(): Record<string, unknown> {
  const cat = buildLinkCatalog(entries, assets);
  const cases: unknown[] = [];
  for (const kind of kinds) {
    for (const from of froms) {
      for (const target of targets) {
        const link = { kind, target };
        cases.push({ kind, from, target, key: linkTargetKey(link, from), result: resolveLink(link, from, cat) });
      }
    }
  }
  return {
    entries,
    assets,
    link_keys: entries.map((e) => linkKeys(e)),
    suffix_keys: entries.map((e) => pathSuffixKeys(e.path)),
    cases,
  };
}

/** One entry per line inside the arrays so diffs stay readable. */
function render(doc: Record<string, unknown>): string {
  const parts = Object.entries(doc).map(
    ([k, v]) => `  ${JSON.stringify(k)}: [\n${(v as unknown[]).map((i) => `    ${JSON.stringify(i)}`).join(',\n')}\n  ]`,
  );
  return `{\n${parts.join(',\n')}\n}\n`;
}

describe('regex fixtures for link resolution', () => {
  it('records and checks resolve.json', () => {
    const text = render(build());
    if (record) {
      mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      writeFileSync(file, text);
      return;
    }
    expect(readFileSync(file, 'utf8')).toBe(text);
  });
});
