// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  audienceToJson,
  intersect,
  isVisibleTo,
  normaliseVisibility,
  viewerPrincipals,
  type ViewerRegistry,
} from '../src/index.js';

const S = (...xs: string[]) => new Set(xs);
const reg: ViewerRegistry = {
  players: S('ana', 'bo', 'cy'),
  groups: new Map([
    ['party', S('ana', 'bo')],
    ['empty', S()],
  ]),
};

describe('normaliseVisibility', () => {
  it.each([
    [undefined, [], null],
    ['dm', [], null],
    ['everyone', ['ana', 'bo', 'cy', 'public'], null],
    [['party', 'cy'], ['ana', 'bo', 'cy'], null],
    [['ana', 'ana'], ['ana'], null],
    [['ana', 'zed'], [], 'visibility.unknown-id'],
    [[], [], 'visibility.malformed-value'],
    [42, [], 'visibility.malformed-value'],
    [null, [], 'visibility.malformed-value'],
    ['party', [], 'visibility.malformed-value'],
    [['dm', 'ana'], [], 'visibility.malformed-value'],
    [['everyone'], [], 'visibility.malformed-value'],
    [['ana', 5], [], 'visibility.malformed-value'],
    [['Ana'], [], 'visibility.malformed-value'],
    [[' ana'], [], 'visibility.malformed-value'],
    [{ a: 1 }, [], 'visibility.malformed-value'],
  ])('normaliseVisibility(%j)', (raw, aud, code) => {
    const r = normaliseVisibility(raw, reg);
    expect([...r.audience].sort()).toEqual(aud);
    expect(r.problem?.code ?? null).toBe(code);
  });
});

describe('audienceToJson / intersect', () => {
  it('serialises sorted', () => {
    expect(audienceToJson(S('bo', 'ana'))).toBe('["ana","bo"]');
    expect(audienceToJson(S())).toBe('[]');
  });
  it('intersects', () => {
    expect([...intersect(S('a', 'b'), S('b', 'c'))]).toEqual(['b']);
    expect(intersect(S('a'), S()).size).toBe(0);
  });
});

describe('viewers', () => {
  it('group viewers need every member', () => {
    const party = viewerPrincipals({ kind: 'group', id: 'party' }, reg)!;
    expect(isVisibleTo(S('ana', 'bo', 'cy'), party)).toBe(true);
    expect(isVisibleTo(S('ana'), party)).toBe(false);
    expect(isVisibleTo(S('ana', 'bo', 'cy'), S())).toBe(false);
    expect(viewerPrincipals({ kind: 'everyone' }, reg)).toEqual(S('public'));
  });
  it('players, unknown viewers and empty groups', () => {
    expect(viewerPrincipals({ kind: 'player', id: 'ana' }, reg)).toEqual(S('ana'));
    expect(viewerPrincipals({ kind: 'player', id: 'zed' }, reg)).toBeNull();
    expect(viewerPrincipals({ kind: 'player', id: 'party' }, reg)).toBeNull();
    expect(viewerPrincipals({ kind: 'group', id: 'nope' }, reg)).toBeNull();
    expect(viewerPrincipals({ kind: 'group', id: 'empty' }, reg)).toBeNull();
  });
  it('public sees only everyone items', () => {
    const pub = S('public');
    expect(isVisibleTo(S('ana', 'bo', 'cy', 'public'), pub)).toBe(true);
    expect(isVisibleTo(S('ana', 'bo', 'cy'), pub)).toBe(false);
    expect(isVisibleTo(S(), pub)).toBe(false);
  });
});
