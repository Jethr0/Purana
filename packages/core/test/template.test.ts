// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  RESERVED_KEYS,
  checkFieldValues,
  parseTemplate,
  relationRefs,
} from '../src/templates/template.js';

const NPC_YAML = `# templates/npc.yaml
name: NPC
version: 2
folder: People                  # default folder for new entries
icon: user                      # icon name from the app's icon set
portrait: portrait              # key of the image field shown as the article portrait
name_from: [culture]            # fields whose targets' generators are offered for titles (§11.5)
fields:
  - key: portrait
    kind: image
    label: Portrait
  - key: culture
    kind: entry
    label: Culture
    targets: [culture]          # allowed target templates; omit = any entry
    relation: { label: Culture, inverse: People }
  - key: status
    kind: enum
    label: Status
    options: [alive, dead, missing]
    default: alive
  - key: age
    kind: number
    label: Age
    min: 0
    integer: true
  - key: born
    kind: date
    label: Born
  - key: allies
    kind: list
    label: Allies
    of: { kind: entry, targets: [npc, faction] }
    relation: { label: Allies, inverse: Allied with }
  - key: secret_goal
    kind: text
    label: Secret goal
    multiline: true
    visibility: dm
groups:                         # optional infobox grouping, in order
  - label: Basics
    fields: [status, age, born, culture]
body: |                         # optional starting body for new entries
  ## Appearance

  ## Personality
migrations:
  - from: 1
    to: 2
    rename: { faction: allies }
    convert: { allies: to_list }
`;

const A = '01JC9X4ZQ6M5B8T2R7W3N0KDYA';
const B = '01JC9X7B1VQ3H8E2D5K4M9TNPR';
const C = '01JC9X7B1VQ3H8E2D5K4M9TNPS';
const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);
const mk = (fields: string, extra = '') => `name: X\nversion: 1\n${extra}fields:\n${fields}`;
const bad = (yaml: string) => {
  const r = parseTemplate('x', yaml);
  expect(r.template).toBeNull();
  expect(codes(r)).toContain('template.invalid');
  return r;
};

describe('parseTemplate', () => {
  it('parses the spec example', () => {
    const { template, problems } = parseTemplate('npc', NPC_YAML);
    expect(problems).toEqual([]);
    expect(template).toMatchObject({ id: 'npc', version: 2, portrait: 'portrait', nameFrom: ['culture'] });
    expect(template!.fields.find((f) => f.key === 'secret_goal')).toMatchObject({
      kind: 'text',
      multiline: true,
      visibility: 'dm',
    });
    expect(template!.fields.find((f) => f.key === 'status')).toMatchObject({ visibility: 'inherit', required: false, label: 'Status' });
    expect(template!.fields.find((f) => f.key === 'allies')!.of).toMatchObject({ kind: 'entry', targets: ['npc', 'faction'] });
    expect(template!.groups).toEqual([{ label: 'Basics', fields: ['status', 'age', 'born', 'culture'] }]);
    expect(template!.migrations).toHaveLength(1);
  });
  it('maps snake_case and defaults label to key', () => {
    const t = parseTemplate('x', mk('  - { key: s, kind: text, max_length: 5 }')).template!;
    expect(t.fields[0]).toMatchObject({ label: 's', maxLength: 5 });
    expect(t).toMatchObject({ folder: null, icon: null, portrait: null, nameFrom: [], groups: [], body: null, migrations: [] });
  });
  it('rejects reserved field keys', () => {
    const r = parseTemplate('x', mk('  - { key: tags, kind: text }'));
    expect(codes(r)).toContain('template.reserved-key');
    expect(r.template).toBeNull();
    expect(r.problems[0]).toMatchObject({ path: 'templates/x.yaml', severity: 'error' });
  });
  it('rejects enum without options', () => bad(mk('  - { key: s, kind: enum }')));
  it('rejects enum with empty or duplicate options', () => {
    bad(mk('  - { key: s, kind: enum, options: [] }'));
    bad(mk('  - { key: s, kind: enum, options: [a, a] }'));
  });
  it('rejects bad name, version, fields', () => {
    bad('version: 1\nfields: []');
    bad('name: X\nversion: 0\nfields: []');
    bad('name: X\nversion: 1.5\nfields: []');
    bad('name: X\nversion: 1\nfields: {}');
    bad('not: [valid');
  });
  it('rejects duplicate keys, bad kinds and bad key chars', () => {
    bad(mk('  - { key: a, kind: text }\n  - { key: a, kind: text }'));
    bad(mk('  - { key: a, kind: blob }'));
    bad(mk('  - { key: A, kind: text }'));
    bad(mk('  - { kind: text }'));
  });
  it('validates list of', () => {
    bad(mk('  - { key: l, kind: list }'));
    bad(mk('  - { key: l, kind: list, of: { kind: list, of: { kind: text } } }'));
    expect(parseTemplate('x', mk('  - { key: l, kind: list, of: { kind: text } }')).template).not.toBeNull();
  });
  it('validates relation placement', () => {
    bad(mk('  - { key: a, kind: text, relation: { label: L, inverse: I } }'));
    bad(mk('  - { key: a, kind: list, of: { kind: text }, relation: { label: L, inverse: I } }'));
    bad(mk('  - { key: a, kind: entry, relation: { label: L } }'));
    expect(parseTemplate('x', mk('  - { key: a, kind: list, of: { kind: entry }, relation: { label: L, inverse: I } }')).template).not.toBeNull();
  });
  it('validates groups, portrait, name_from', () => {
    bad(mk('  - { key: a, kind: text }', 'groups: [{ label: G, fields: [zz] }]\n'));
    bad(mk('  - { key: a, kind: text }', 'portrait: a\n'));
    bad(mk('  - { key: a, kind: text }', 'name_from: [a]\n'));
    bad(mk('  - { key: a, kind: text }', 'portrait: nope\n'));
  });
  it('validates ids and migrations', () => {
    expect(parseTemplate('Bad Id', mk('  - { key: a, kind: text }')).template).toBeNull();
    bad(mk('  - { key: a, kind: text }', 'migrations: [{ from: 2, to: 1 }]\n'));
    bad(mk('  - { key: a, kind: text }', 'migrations: [{ from: 1, to: 2, bogus: 1 }]\n'));
    bad(mk('  - { key: a, kind: text }', 'migrations: [{ from: 1, to: 2, convert: { a: to_blob } }]\n'));
    bad(mk('  - { key: a, kind: text }', 'migrations: nope\n'));
  });
  it('reports every structural problem', () => {
    const r = parseTemplate('x', mk('  - { key: a, kind: enum }\n  - { key: b, kind: list }'));
    expect(r.problems.filter((p) => p.code === 'template.invalid').length).toBeGreaterThanOrEqual(2);
  });
  it('detects changed fields without a version bump', () => {
    const prev = parseTemplate('npc', NPC_YAML).template!;
    const changed = NPC_YAML.replace('kind: number\n    label: Age', 'kind: text\n    label: Age');
    const r = parseTemplate('npc', changed, prev);
    expect(codes(r)).toContain('template.version-not-raised');
    expect(r.problems.find((p) => p.code === 'template.version-not-raised')!.severity).toBe('error');
    expect(r.template).toBe(prev);
  });
  it('treats added fields as changes and label-only edits as fine', () => {
    const prev = parseTemplate('npc', NPC_YAML).template!;
    const added = NPC_YAML.replace('groups:', '  - key: extra\n    kind: text\ngroups:');
    expect(codes(parseTemplate('npc', added, prev))).toContain('template.version-not-raised');
    const relabel = NPC_YAML.replace('label: Age', 'label: Years');
    const r = parseTemplate('npc', relabel, prev);
    expect(r.problems).toEqual([]);
    expect(r.template).not.toBe(prev);
  });
  it('exposes reserved keys', () => {
    expect(RESERVED_KEYS.size).toBe(12);
    expect(RESERVED_KEYS.has('_orphaned')).toBe(true);
  });
});

describe('checkFieldValues', () => {
  const t = parseTemplate('npc', NPC_YAML).template!;
  it('checks values', () => {
    const r = checkFieldValues(
      t,
      { id: A, status: 'alive', age: 'old', culture: 'not-an-id', born: { text: '12 Brinemonth 1043 AC', day: null, precision: null }, mood: 'grim' },
      new Set(),
    );
    expect(r.mismatched.sort()).toEqual(['age', 'culture']);
    expect(r.unknownKeys).toEqual(['mood']);
    expect(Object.keys(r.values).sort()).toEqual(['age', 'born', 'culture', 'status']);
  });
  it('honours passthrough and ignores reserved keys', () => {
    const r = checkFieldValues(t, { tags: ['a'], template: 'npc', foo: 1 }, new Set(['foo']));
    expect(r.unknownKeys).toEqual([]);
    expect(r.values).toEqual({});
  });
  it('treats null/absent as absent and computes missingRequired', () => {
    const rt = parseTemplate('x', mk('  - { key: a, kind: text, required: true }\n  - { key: b, kind: list, of: { kind: text }, required: true }\n  - { key: c, kind: text, required: true }\n  - { key: d, kind: text, required: true }')).template!;
    const r = checkFieldValues(rt, { a: '', b: [], c: null, d: 'x' }, new Set());
    expect(r.missingRequired).toEqual(['a', 'b', 'c']);
    expect(r.mismatched).toEqual([]);
  });
  const one = (field: string, value: unknown) =>
    checkFieldValues(parseTemplate('x', mk('  - ' + field)).template!, { k: value }, new Set()).mismatched;
  it('checks text constraints', () => {
    expect(one('{ key: k, kind: text }', 5)).toEqual(['k']);
    expect(one('{ key: k, kind: text }', 'a\nb')).toEqual(['k']);
    expect(one('{ key: k, kind: text, multiline: true }', 'a\nb')).toEqual([]);
    expect(one('{ key: k, kind: text, max_length: 2 }', 'abc')).toEqual(['k']);
  });
  it('checks number, enum, image', () => {
    expect(one('{ key: k, kind: number, min: 1, max: 3 }', 0)).toEqual(['k']);
    expect(one('{ key: k, kind: number, max: 3 }', 4)).toEqual(['k']);
    expect(one('{ key: k, kind: number, integer: true }', 1.5)).toEqual(['k']);
    expect(one('{ key: k, kind: number }', Infinity)).toEqual(['k']);
    expect(one('{ key: k, kind: number }', 2.5)).toEqual([]);
    expect(one('{ key: k, kind: enum, options: [a, b] }', 'c')).toEqual(['k']);
    expect(one('{ key: k, kind: image }', '')).toEqual(['k']);
    expect(one('{ key: k, kind: image }', 'assets/a.webp')).toEqual([]);
  });
  it('checks dates', () => {
    expect(one('{ key: k, kind: date }', '1043')).toEqual(['k']);
    expect(one('{ key: k, kind: date }', { day: 1 })).toEqual(['k']);
    expect(one('{ key: k, kind: date }', { text: 'x', day: 1.5 })).toEqual(['k']);
    expect(one('{ key: k, kind: date }', { text: 'x', precision: 'decade' })).toEqual(['k']);
    expect(one('{ key: k, kind: date }', { text: 'x', day: 4, precision: 'month' })).toEqual([]);
    expect(one('{ key: k, kind: date }', { text: 'x' })).toEqual([]);
  });
  it('checks lists: any bad item mismatches the key', () => {
    expect(one('{ key: k, kind: list, of: { kind: entry } }', [A, 'zzz'])).toEqual(['k']);
    expect(one('{ key: k, kind: list, of: { kind: entry } }', A)).toEqual(['k']);
    expect(one('{ key: k, kind: list, of: { kind: entry } }', [A, B])).toEqual([]);
  });
});

describe('relationRefs', () => {
  const t = parseTemplate('npc', NPC_YAML).template!;
  it('extracts relations from entry and list fields', () => {
    const refs = relationRefs(t, { culture: A, allies: [B, C] }, []);
    expect(refs).toEqual([
      { field: 'culture', dstId: A, label: 'Culture', inverseLabel: 'People', ord: 0 },
      { field: 'allies', dstId: B, label: 'Allies', inverseLabel: 'Allied with', ord: 0 },
      { field: 'allies', dstId: C, label: 'Allies', inverseLabel: 'Allied with', ord: 1 },
    ]);
  });
  it('skips mismatched relation values and invalid items', () => {
    expect(relationRefs(t, { culture: 'nope', allies: [B] }, ['culture'])).toHaveLength(1);
    expect(relationRefs(t, { allies: [B, 7, 'bad', C] }, [])).toEqual([
      expect.objectContaining({ dstId: B, ord: 0 }),
      expect.objectContaining({ dstId: C, ord: 3 }),
    ]);
    expect(relationRefs(t, { allies: [B] }, ['allies'])).toEqual([]);
  });
});
