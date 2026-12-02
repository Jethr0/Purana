// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseSettings, viewerRegistry } from '../src/index.js';

const SPEC_EXAMPLE = `purana: 1                       # world format version (integer)
name: The Shattered Coast
language: en                    # BCP 47; sets the default text direction and export lang attribute
modules: {}                     # reserved: per-world module switches (first used by the M3 campaign module)
viewers:
  players:
    - id: ana                   # lowercase letters, digits, '-'; unique
      name: Ana
    - id: bo
      name: Bo
  groups:
    - id: party
      name: The Party
      members: [ana, bo]
ids:
  auto_assign: ask              # ask | always | never   (§4.2)
ignore:
  - "Scratch/**"
export:
  targets:
    - id: public
      viewer: everyone
      out: ../shattered-coast-site
    - id: ana
      viewer: ana
      out: ../shattered-coast-ana
  site_title: The Shattered Coast
  custom_css: assets/export.css # optional
passthrough_keys: []            # extra frontmatter keys never moved to _orphaned (§5.5)
`;

const codes = (r: { problems: { code: string }[] }) => r.problems.map((p) => p.code);

describe('parseSettings', () => {
  it('parses the spec example', () => {
    const { settings, problems } = parseSettings(SPEC_EXAMPLE);
    expect(problems).toEqual([]);
    expect(settings.groups).toEqual([{ id: 'party', name: 'The Party', members: ['ana', 'bo'] }]);
    expect(settings.export.targets[1]).toEqual({ id: 'ana', viewer: 'ana', out: '../shattered-coast-ana', allowUserImport: false });
    expect(settings.ids.autoAssign).toBe('ask');
    expect(settings.export.siteTitle).toBe('The Shattered Coast');
    expect(settings.export.customCss).toBe('assets/export.css');
    expect(settings.ignore).toEqual(['Scratch/**']);
  });
  it('rejects reserved viewer ids', () => {
    const r = parseSettings('purana: 1\nname: X\nviewers:\n  players:\n    - {id: public, name: P}');
    expect(codes(r)).toContain('settings.reserved-viewer-id');
    expect(r.settings.players).toEqual([]);
  });
  it('rejects nested groups', () => {
    const r = parseSettings('purana: 1\nname: X\nviewers:\n  groups:\n    - {id: party, name: P, members: [party]}');
    expect(codes(r)).toContain('settings.nested-group');
  });
  it('rejects duplicate ids and unknown members', () => {
    const r = parseSettings('purana: 1\nname: X\nviewers:\n  players:\n    - {id: a, name: A}\n    - {id: a, name: B}\n  groups:\n    - {id: g, name: G, members: [zed]}');
    expect(codes(r)).toContain('settings.duplicate-viewer-id');
    expect(codes(r)).toContain('settings.invalid');
    expect(r.settings.players).toHaveLength(1);
    expect(r.settings.groups).toEqual([]);
  });
  it('warns on unknown top-level keys', () => {
    expect(parseSettings('purana: 1\nname: X\nfoo: 1').problems[0]).toMatchObject({ code: 'settings.unknown-key', severity: 'warning', path: 'purana.yaml' });
  });
  it('defaults on invalid yaml or non-map', () => {
    expect(codes(parseSettings('a: ['))).toContain('settings.invalid');
    const r = parseSettings('- a');
    expect(r.problems[0]).toMatchObject({ code: 'settings.invalid', severity: 'error' });
    expect(r.settings.language).toBe('en');
  });
  it('warns on missing name', () => {
    const r = parseSettings('purana: 1');
    expect(r.settings.name).toBe('');
    expect(r.problems[0]).toMatchObject({ code: 'settings.invalid', severity: 'warning' });
  });
  it('reads allow_user_import', () => {
    const r = parseSettings('purana: 1\nname: X\nexport:\n  targets:\n    - {id: t, viewer: everyone, out: o, allow_user_import: true}');
    expect(r.settings.export.targets[0]?.allowUserImport).toBe(true);
  });
  it('builds a viewer registry', () => {
    const { settings } = parseSettings(SPEC_EXAMPLE);
    const reg = viewerRegistry(settings);
    expect(reg.players.has('ana')).toBe(true);
    expect([...(reg.groups.get('party') ?? [])]).toEqual(['ana', 'bo']);
  });
});
