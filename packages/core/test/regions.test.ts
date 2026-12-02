// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseVisibilityRegions, type Region, type ViewerRegistry } from '../src/index.js';

const S = (...xs: string[]) => new Set(xs);
const reg: ViewerRegistry = {
  players: S('ana', 'bo', 'cy'),
  groups: new Map([['party', S('ana', 'bo')]]),
};
const everyone = S('ana', 'bo', 'cy', 'public');
const everyoneList = ['ana', 'bo', 'cy', 'public'];

const SPEC_BODY = `The harbourmaster greets everyone warmly.

%% purana:visible party %%
She is secretly paying the smugglers.

%% purana:visible dm %%
The smugglers are her brothers.
%% /purana:visible %%

%% /purana:visible %%
`;

const parse = (body: string, entry = everyone) => parseVisibilityRegions(body, entry, reg);
const audAt = (regions: Region[], body: string, needle: string): string[] => {
  const i = body.indexOf(needle);
  expect(i).toBeGreaterThanOrEqual(0);
  const r = regions.find((x) => x.start <= i && i < x.end);
  expect(r).toBeDefined();
  return [...r!.audience].sort();
};
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);
const coverage = (regions: Region[]) => {
  let pos = 0;
  regions.forEach((r, i) => {
    expect(r.ord).toBe(i);
    expect(r.start).toBe(pos);
    expect(r.end).toBeGreaterThan(r.start);
    pos = r.end;
  });
  return [regions[0]?.start ?? 0, pos];
};

describe('parseVisibilityRegions', () => {
  it('applies nested markers by intersection', () => {
    const { regions, problems } = parse(SPEC_BODY);
    expect(problems).toEqual([]);
    expect(audAt(regions, SPEC_BODY, 'greets everyone')).toEqual(everyoneList);
    expect(audAt(regions, SPEC_BODY, 'secretly paying')).toEqual(['ana', 'bo']);
    expect(audAt(regions, SPEC_BODY, 'her brothers')).toEqual([]);
    expect(regions.filter((r) => r.isMarker).length).toBe(4);
    expect(regions.filter((r) => r.isMarker).every((r) => r.audience.size === 0)).toBe(true);
    expect(coverage(regions)).toEqual([0, SPEC_BODY.length]);
  });

  it('empty body gives no regions', () => expect(parse('')).toEqual({ regions: [], problems: [] }));

  it('block cannot widen the entry', () => {
    const body = '%% purana:visible everyone %%\nx\n%% /purana:visible %%\n';
    expect(audAt(parse(body, S('ana')).regions, body, 'x')).toEqual(['ana']);
  });

  it('malformed marker makes the rest DM-only', () => {
    const body = 'a\n%% purana:visble party %%\nb\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'a')).toEqual(everyoneList);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(audAt(r.regions, body, 'visble')).toEqual([]);
    expect(coverage(r.regions)).toEqual([0, body.length]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ code: 'visibility.malformed-marker', severity: 'error', path: '' });
  });

  it('unclosed open makes everything from it DM-only', () => {
    const body = 'a\n%% purana:visible party %%\nb\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'a')).toEqual(everyoneList);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(coverage(r.regions)).toEqual([0, body.length]);
    expect(r.problems[0]).toMatchObject({ code: 'visibility.unclosed-marker', severity: 'error' });
  });

  it('unclosed outer block hides from the outermost open, even past closed inner blocks', () => {
    const body = 'a\n%% purana:visible party %%\nb\n%% purana:visible dm %%\nc\n%% /purana:visible %%\ntail\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(audAt(r.regions, body, 'tail')).toEqual([]);
    expect(codes(r)).toEqual(['visibility.unclosed-marker']);
    expect(coverage(r.regions)).toEqual([0, body.length]);
  });

  it('unmatched close makes the rest DM-only', () => {
    const body = 'a\n%% /purana:visible %%\nb\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'a')).toEqual(everyoneList);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(r.problems[0]).toMatchObject({ code: 'visibility.unmatched-close', severity: 'error' });
  });

  it('unknown id in marker makes only the block DM-only and parsing continues', () => {
    const body = 'a\n%% purana:visible ana, zed %%\nb\n%% purana:visible everyone %%\nc\n%% /purana:visible %%\n%% /purana:visible %%\ntail\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'a')).toEqual(everyoneList);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(audAt(r.regions, body, 'c')).toEqual([]);
    expect(audAt(r.regions, body, 'tail')).toEqual(everyoneList);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ code: 'visibility.unknown-id', severity: 'error' });
    expect(coverage(r.regions)).toEqual([0, body.length]);
  });

  it('accepts groups and id lists as values', () => {
    const body = '%% purana:visible party , cy %%\nx\n%% /purana:visible %%\n';
    const r = parse(body);
    expect(r.problems).toEqual([]);
    expect(audAt(r.regions, body, 'x')).toEqual(['ana', 'bo', 'cy']);
  });

  it.each([
    ['dm, ana'],
    ['everyone,ana'],
    ['ana,'],
    ['ana bo'],
    [''],
    ['Ana'],
  ])('malformed value %j fails closed', (value) => {
    const body = `a\n%% purana:visible ${value} %%\nb\n%% /purana:visible %%\n`;
    const r = parse(body);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(codes(r)).toContain('visibility.malformed-marker');
  });

  it('is case-sensitive in grammar but case-insensitive in detection (fails closed)', () => {
    const body = 'a\n%% Purana:visible dm %%\nb\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(codes(r)).toEqual(['visibility.malformed-marker']);
  });

  it('applies markers inside fenced code too', () => {
    const body = '```\n%% purana:visible dm %%\nx\n%% /purana:visible %%\n```\n';
    const r = parse(body);
    expect(r.problems).toEqual([]);
    expect(audAt(r.regions, body, 'x')).toEqual([]);
  });

  it.each([
    ['backtick in info string', '```` ``` `x` ``` is inline code ````\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n'],
    ['opener with backtick in info', '```a`b\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n'],
    ['fence ended by list item', '- item\n\n  ```\n  code\n- next\n\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n'],
    ['lone CR line endings', 'a\r```\r%% purana:visible dm %%\rsecret\r%% /purana:visible %%\r'],
  ])('fence trick cannot leak: %s', (_n, body) => {
    const r = parse(body);
    expect(audAt(r.regions, body, 'secret')).toEqual([]);
  });

  it('lone CR ends a line and is part of the marker region', () => {
    const body = 'a\r%% purana:visible dm %%\rsecret\r%% /purana:visible %%\rtail\r';
    const r = parse(body);
    expect(r.problems).toEqual([]);
    expect(audAt(r.regions, body, 'a')).toEqual(everyoneList);
    expect(audAt(r.regions, body, 'secret')).toEqual([]);
    expect(audAt(r.regions, body, 'tail')).toEqual(everyoneList);
    expect(body.slice(r.regions[1]!.start, r.regions[1]!.end)).toBe('%% purana:visible dm %%\r');
    expect(coverage(r.regions)).toEqual([0, body.length]);
  });

  it('warns on likely typos', () => {
    const r = parse('%% visible: party %%\n');
    expect(codes(r)).toEqual(['visibility.possible-typo']);
    expect(r.problems[0]!.severity).toBe('warning');
    expect(r.regions).toHaveLength(1);
    expect([...r.regions[0]!.audience].sort()).toEqual(everyoneList);
  });

  it('lints typos in either order, even inside fences', () => {
    expect(codes(parse('visible %%\n'))).toEqual(['visibility.possible-typo']);
    expect(codes(parse('```\n%% visible: party %%\n```\n'))).toEqual(['visibility.possible-typo']);
  });

  it('quoted marker fails closed', () => {
    const body = 'a\n> %% purana:visible dm %%\nsecret\n';
    const r = parse(body);
    expect(audAt(r.regions, body, 'secret')).toEqual([]);
    expect(codes(r)).toContain('visibility.malformed-marker');
  });

  it('indented marker in a list item is valid', () => {
    const body = '- item\n  %% purana:visible dm %%\n  s\n  %% /purana:visible %%\n';
    const r = parse(body);
    expect(r.problems).toEqual([]);
    expect(audAt(r.regions, body, 's')).toEqual([]);
    expect(audAt(r.regions, body, 'item')).toEqual(everyoneList);
  });

  it('marker with trailing text fails closed', () => {
    const body = 'a\n%% purana:visible dm %% trailing\nb\n';
    expect(audAt(parse(body).regions, body, 'b')).toEqual([]);
  });

  it('marker without a final newline works', () => {
    const body = 'a\n%% purana:visible dm %%\nb\n%% /purana:visible %%';
    const r = parse(body);
    expect(r.problems).toEqual([]);
    expect(audAt(r.regions, body, 'b')).toEqual([]);
    expect(coverage(r.regions)).toEqual([0, body.length]);
  });

  it('CRLF bodies behave like LF', () => {
    const crlf = SPEC_BODY.replace(/\n/g, '\r\n');
    const { regions, problems } = parse(crlf);
    expect(problems).toEqual([]);
    expect(audAt(regions, crlf, 'greets everyone')).toEqual(everyoneList);
    expect(audAt(regions, crlf, 'secretly paying')).toEqual(['ana', 'bo']);
    expect(audAt(regions, crlf, 'her brothers')).toEqual([]);
    expect(coverage(regions)).toEqual([0, crlf.length]);
    const lf = parse(SPEC_BODY).regions;
    expect(regions.map((r) => r.isMarker)).toEqual(lf.map((r) => r.isMarker));
    const m = regions.find((r) => r.isMarker)!;
    expect(crlf.slice(m.start, m.end)).toBe('%% purana:visible party %%\r\n');
  });
});
