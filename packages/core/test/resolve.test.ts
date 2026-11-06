// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { buildLinkCatalog, linkKeys, normaliseKey, resolveLink } from '../src/links/resolve.js';

const wl = (target: string) => ({ kind: 'wikilink' as const, target });
const md = (target: string) => ({ kind: 'mdlink' as const, target });
const embed = (target: string) => ({ kind: 'embed' as const, target });

const cat = buildLinkCatalog(
  [
    { id: 'M', path: 'People/Maren Vos.md', title: 'Maren Vos', aliases: ['The Salt Widow'] },
    { id: 'S1', path: 'Places/Saltmere.md', title: 'Saltmere', aliases: [] },
    { id: 'S2', path: 'Old/Saltmere.md', title: 'Saltmere', aliases: [] },
    { id: 'C', path: 'Places/Café.md'.normalize('NFD'), title: 'Café'.normalize('NFD'), aliases: [] },
    { id: 'T', path: 'Index.md', title: 'Index', aliases: [] },
  ],
  ['assets/maren-vos.webp', 'assets/a/dup.png', 'assets/b/dup.png', 'docs/Sheet.PDF'],
);

describe('resolveLink', () => {
  it('title, case-insensitive', () => expect(resolveLink(wl('maren vos'), 'x.md', cat)).toEqual({ status: 'resolved', id: 'M' }));
  it('alias', () => expect(resolveLink(wl('the salt widow'), 'x.md', cat)).toEqual({ status: 'resolved', id: 'M' }));
  it('ambiguous title', () => expect(resolveLink(wl('Saltmere'), 'x.md', cat)).toEqual({ status: 'ambiguous', candidates: ['S1', 'S2'] }));
  it('path disambiguates', () => expect(resolveLink(wl('Places/Saltmere'), 'x.md', cat)).toEqual({ status: 'resolved', id: 'S1' }));
  it('relative md link', () => expect(resolveLink(md('../Places/Saltmere.md'), 'People/Maren Vos.md', cat)).toEqual({ status: 'resolved', id: 'S1' }));
  it('NFC link finds NFD file', () => expect(resolveLink(wl('Café'.normalize('NFC')), 'x.md', cat)).toEqual({ status: 'resolved', id: 'C' }));
  it('asset embed by filename', () => expect(resolveLink(embed('maren-vos.webp'), 'x.md', cat)).toEqual({ status: 'resolved-asset', path: 'assets/maren-vos.webp' }));
  it('unresolved', () => expect(resolveLink(wl('Nowhere'), 'x.md', cat)).toEqual({ status: 'unresolved' }));

  it('strips .md (any case) from wikilink target', () => {
    expect(resolveLink(wl('Maren Vos.MD'), 'x.md', cat)).toEqual({ status: 'resolved', id: 'M' });
  });
  it('non-md extension on a wikilink is an asset lookup', () => {
    expect(resolveLink(wl('assets/maren-vos.webp'), 'x.md', cat)).toEqual({ status: 'resolved-asset', path: 'assets/maren-vos.webp' });
    expect(resolveLink(wl('sheet.pdf'), 'x.md', cat)).toEqual({ status: 'resolved-asset', path: 'docs/Sheet.PDF' });
  });
  it('ambiguous asset filename lists sorted asset paths', () => {
    expect(resolveLink(embed('dup.png'), 'x.md', cat)).toEqual({ status: 'ambiguous', candidates: ['assets/a/dup.png', 'assets/b/dup.png'] });
  });
  it('missing asset is unresolved', () => expect(resolveLink(embed('nope.png'), 'x.md', cat)).toEqual({ status: 'unresolved' }));
  it('partial path matches by suffix', () => {
    expect(resolveLink(wl('People/Maren Vos'), 'x.md', cat)).toEqual({ status: 'resolved', id: 'M' });
    const c2 = buildLinkCatalog([{ id: 'D', path: 'World/Places/Deep.md', title: 'Other', aliases: [] }], []);
    expect(resolveLink(wl('Places/Deep'), 'x.md', c2)).toEqual({ status: 'resolved', id: 'D' });
  });
  it('full path beats suffix match', () => {
    const c2 = buildLinkCatalog(
      [
        { id: 'A', path: 'Places/Deep.md', title: 'a', aliases: [] },
        { id: 'B', path: 'World/Places/Deep.md', title: 'b', aliases: [] },
      ],
      [],
    );
    expect(resolveLink(wl('Places/Deep'), 'x.md', c2)).toEqual({ status: 'resolved', id: 'A' });
  });
  it('suffix match can be ambiguous', () => {
    const c2 = buildLinkCatalog(
      [
        { id: 'A', path: 'X/Places/Deep.md', title: 'a', aliases: [] },
        { id: 'B', path: 'Y/Places/Deep.md', title: 'b', aliases: [] },
      ],
      [],
    );
    expect(resolveLink(wl('Places/Deep'), 'x.md', c2)).toEqual({ status: 'ambiguous', candidates: ['A', 'B'] });
  });
  it('mdlink escaping the world root is unresolved', () => {
    expect(resolveLink(md('../../Index.md'), 'People/a.md', cat)).toEqual({ status: 'unresolved' });
  });
  it('mdlink handles ./ and has no title fallback', () => {
    expect(resolveLink(md('./Index.md'), 'a.md', cat)).toEqual({ status: 'resolved', id: 'T' });
    expect(resolveLink(md('Saltmere.md'), 'Places/a.md', cat)).toEqual({ status: 'resolved', id: 'S1' });
    expect(resolveLink(md('The Salt Widow.md'), 'a.md', cat)).toEqual({ status: 'unresolved' });
  });
  it('empty wikilink target resolves to the current entry', () => {
    expect(resolveLink(wl(''), 'Index.md', cat)).toEqual({ status: 'resolved', id: 'T' });
    expect(resolveLink(wl(''), 'missing.md', cat)).toEqual({ status: 'unresolved' });
  });
  it('duplicate catalog entries for one id do not count twice', () => {
    const e = { id: 'Z', path: 'Z.md', title: 'Zed', aliases: ['Zed'] };
    const c2 = buildLinkCatalog([e, e], []);
    expect(resolveLink(wl('zed'), 'x.md', c2)).toEqual({ status: 'resolved', id: 'Z' });
  });
});

describe('fix round 1', () => {
  const c = buildLinkCatalog(
    [
      { id: 'W', path: 'Who/Dr.Who.md', title: 'Dr.Who', aliases: ['Mk.II'] },
      { id: 'N', path: 'Notes v1.2.md', title: 'Notes v1.2', aliases: [] },
      { id: 'M', path: 'People/Maren Vos.md', title: 'Maren Vos', aliases: [] },
    ],
    ['assets/maren-vos.webp'],
  );
  it('dotted titles resolve', () => {
    expect(resolveLink(wl('Dr.Who'), 'x.md', c)).toEqual({ status: 'resolved', id: 'W' });
    expect(resolveLink(wl('Notes v1.2'), 'x.md', c)).toEqual({ status: 'resolved', id: 'N' });
    expect(resolveLink(wl('Who/Dr.Who'), 'x.md', c)).toEqual({ status: 'resolved', id: 'W' });
    expect(resolveLink(embed('Dr.Who'), 'x.md', c)).toEqual({ status: 'resolved', id: 'W' });
  });
  it('dotted alias resolves', () => expect(resolveLink(wl('mk.ii'), 'x.md', c)).toEqual({ status: 'resolved', id: 'W' }));
  it('asset embed still wins', () => expect(resolveLink(embed('maren-vos.webp'), 'x.md', c)).toEqual({ status: 'resolved-asset', path: 'assets/maren-vos.webp' }));
  it('matching neither is unresolved', () => expect(resolveLink(wl('Nope.v2'), 'x.md', c)).toEqual({ status: 'unresolved' }));
  it('mdlink does not suffix-match', () => expect(resolveLink(md('Maren Vos.md'), 'index.md', c)).toEqual({ status: 'unresolved' }));
  it('root-relative mdlink resolves from any folder', () => {
    expect(resolveLink(md('/People/Maren Vos.md'), 'a/b/c.md', c)).toEqual({ status: 'resolved', id: 'M' });
  });
});

describe('linkKeys', () => {
  it('returns deduplicated normalised keys', () => {
    expect(linkKeys({ id: 'a', path: 'People/Maren.md', title: 'Maren', aliases: ['MAREN', 'The Widow'] })).toEqual([
      'people/maren',
      'maren',
      'the widow',
    ]);
  });
  it('normaliseKey is NFC + lowercase', () => expect(normaliseKey('Café'.normalize('NFD'))).toBe('café'.normalize('NFC')));
});
