// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { extractBodyFacts, parseBody } from '../src/index.js';

const facts = (src: string) => extractBodyFacts(parseBody(src), src);

describe('links', () => {
  it.each([
    ['[[Saltmere]]', { kind: 'wikilink', target: 'Saltmere', heading: null, blockId: null, label: null }],
    ['[[Saltmere|the port]]', { target: 'Saltmere', label: 'the port' }],
    ['[[Saltmere#Harbour]]', { target: 'Saltmere', heading: 'Harbour' }],
    ['[[Saltmere#^ab12]]', { target: 'Saltmere', blockId: 'ab12' }],
    ['[[Places/Saltmere]]', { target: 'Places/Saltmere' }],
    ['![[Saltmere#Harbour]]', { kind: 'embed', target: 'Saltmere', heading: 'Harbour' }],
    ['![[maren-vos.webp]]', { kind: 'embed', target: 'maren-vos.webp' }],
    ['[x](../Places/Salt%20mere.md)', { kind: 'mdlink', target: '../Places/Salt mere.md' }],
    ['[[#Heading]]', { kind: 'wikilink', target: '', heading: 'Heading' }],
    ['[[ Saltmere # Harbour | port ]]', { target: 'Saltmere', heading: 'Harbour', label: 'port' }],
    ['[x](a.MD#Sec)', { kind: 'mdlink', target: 'a.MD', heading: 'Sec' }],
    ['[x](a%E0.md)', { kind: 'mdlink', target: 'a%E0.md' }],
  ])('%s', (src, expected) => expect(facts(src).links[0]).toMatchObject(expected));

  it('raw is the exact source slice', () => {
    for (const src of ['[[Saltmere|the port]]', '![[maren-vos.webp]]', '[x](../Places/Salt%20mere.md)']) {
      expect(facts(src).links[0]?.raw).toBe(src);
    }
  });
  it('reports link offsets', () => {
    expect(facts('ab [[X]]').links[0]?.start).toBe(3);
    expect(facts('ab ![[X]]').links[0]?.start).toBe(3);
  });
  it('ignores links in code', () => expect(facts('`[[X]]`\n\n```\n[[Y]]\n```').links).toEqual([]));
  it('ignores external links, anchors, absolute paths, images', () => {
    expect(
      facts('[a](https://x.y/z.md) [b](#h) [c](/a.md) [d](//h/a.md) [e](mailto:a@b.md) ![i](a.md) [f](a.png)').links,
    ).toEqual([]);
  });
  it('treats empty or unterminated wikilinks as text', () => {
    expect(facts('[[]] [[ ]] [[a\nb]] [[a').links).toEqual([]);
  });
});

describe('tags', () => {
  it('extracts tags', () =>
    expect(facts('#saltmere and #npc/merchant but not #123 or `#code` or a#b').tags).toEqual(['saltmere', 'npc/merchant']));
  it('dedupes and keeps case', () => expect(facts('#Foo #Foo #foo').tags).toEqual(['Foo', 'foo']));
  it('counts tags in headings, lists, tables, quotes', () => {
    expect(facts('## Title #h\n\n- item #l\n\n> quote #q\n\n| a |\n|---|\n| #t |').tags).toEqual(['h', 'l', 'q', 't']);
  });
  it('ignores tags in code blocks, urls, wikilinks', () => {
    expect(facts('```\n#c\n```\n\n[x](http://a/#frag) [[A#B]] http://a/#f2').tags).toEqual([]);
  });
});

describe('text and headings', () => {
  it('collects text for search', () => {
    const t = facts('Hello *salt* [[X|port]] [[Y]] ![[img.png]] `code`').text;
    const joined = t.map((x) => x.value).join('');
    expect(joined).toContain('salt');
    expect(joined).toContain('port');
    expect(joined).toContain('Y');
    expect(joined).not.toContain('X');
    expect(joined).not.toContain('img');
    expect(joined).not.toContain('code');
  });
  it('text includes standard link labels with offsets', () => {
    const t = facts('go [here](a.md)').text;
    expect(t.find((x) => x.value === 'here')?.start).toBe(4);
  });
  it('headings', () => {
    expect(facts('# One\n\ntext\n\n## Two [[X|y]]').headings).toEqual([
      { depth: 1, text: 'One', start: 0 },
      { depth: 2, text: 'Two y', start: 13 },
    ]);
  });
});
