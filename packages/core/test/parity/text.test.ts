// SPDX-License-Identifier: AGPL-3.0-or-later
// Records and checks the text-helper fixtures that crates/core/tests/parity_text.rs reads: string
// order (Array.prototype.sort), case folding (NFC then toLowerCase), ECMAScript whitespace and
// TextDecoder. Inputs are written here by hand; expected values come from this Node runtime.
// With PURANA_PARITY_RECORD=1 the fixtures are rewritten; otherwise they are compared.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../fixtures/parity/', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';

/** One top-level key per block; an array value is written one item per line so diffs stay readable. */
function render(doc: Record<string, unknown>): string {
  const parts = Object.entries(doc).map(([k, v]) =>
    Array.isArray(v)
      ? `  ${JSON.stringify(k)}: [\n${v.map((i) => `    ${JSON.stringify(i)}`).join(',\n')}\n  ]`
      : `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`,
  );
  return `{\n${parts.join(',\n')}\n}\n`;
}

/** Fields that depend on the Unicode data of the Node that runs the test; see check(). */
const VERSION_BOUND = ['nodeUnicode', 'changed'];

function check(rel: string, doc: Record<string, unknown>): void {
  const file = `${root}${rel}`;
  const text = render(doc);
  if (record) {
    mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
    writeFileSync(file, text);
    return;
  }
  const recorded = readFileSync(file, 'utf8');
  const recordedDoc = JSON.parse(recorded) as Record<string, unknown>;
  if (recordedDoc.nodeUnicode === undefined || recordedDoc.nodeUnicode === process.versions.unicode) {
    expect(recorded).toBe(text);
    return;
  }
  // A different Unicode version is an allowed difference: skip only the version-bound fields.
  console.warn(
    `${rel}: recorded with Unicode ${String(recordedDoc.nodeUnicode)}, running ${process.versions.unicode}; skipping ${VERSION_BOUND.join(', ')}`,
  );
  const keep = (d: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(d).filter(([k]) => !VERSION_BOUND.includes(k)));
  expect(keep(recordedDoc)).toEqual(keep(JSON.parse(JSON.stringify(doc)) as Record<string, unknown>));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

describe('string order', () => {
  it('matches Array.prototype.sort and < on code units', () => {
    const wave = '\u{1F30A}';
    const tilde = '\uff5e';
    const names = [
      'Wave', 'wave', 'tide', 'Tide', '', 'a', 'A', 'ab', 'a b', 'Ab', 'z', 'Z',
      `${wave}`, `${tilde}`, `${wave}tide`, `${tilde}tide`, '\ue000', '\uffff', '\u{10000}',
      '\u{10FFFF}', '\u00e9', 'e\u0301', 'Shattered Coast', 'shattered coast', '\u{1D11E}',
      '\ud7ff', '\u{20000}', '\u3042', '\u{1F30A}\u{1F30A}', 'x\u{1F30A}', 'x\uff5e',
    ];
    const pairs = [
      [tilde, wave], [wave, tilde], ['', ''], ['', 'a'], ['a', ''], ['a', 'A'], ['ab', 'a'],
      ['\uffff', '\u{10000}'], ['\u{10000}', '\ue000'], ['\u{10FFFF}', '\uffff'],
      ['\u{1F30A}', '\u{1F30B}'], ['\u{1F30A}a', '\u{1F30A}'], ['same', 'same'],
    ].map(([a, b]) => ({ a, b, expected: cmp(a!, b!) }));
    const lists = [
      { input: [wave, tilde], expected: [wave, tilde].sort() },
      { input: ['b', 'B', 'a', 'A', '', 'ab'], expected: ['b', 'B', 'a', 'A', '', 'ab'].sort() },
      { input: names, expected: [...names].sort() },
      { input: [...names].reverse(), expected: [...names].reverse().sort() },
    ];
    check('string-order/cases.json', { pairs, lists });
  });
});

describe('case folding', () => {
  const fold = (s: string): string => s.normalize('NFC').toLowerCase();
  it('matches normalize(NFC).toLowerCase()', () => {
    const inputs = [
      '', 'Shattered Coast', 'ABC xyz 123', 'Caf\u00e9', 'Cafe\u0301', 'CAFE\u0301', 'A\u030a', '\u212b',
      '\u212a', '\u00c5ngstr\u00f6m', '\u039f\u0394\u03a5\u03a3\u03a3\u0395\u03a5\u03a3', '\u0391\u03a3',
      '\u03a3', '\u0391\u03a3.', '\u0391\u03a3 \u0392', 'A\u03a3\u0301', '\u03a3\u0391', '\u0391\u0345\u03a3',
      '\u0130', '\u0130stanbul', 'I', '\u0131', '\u00df', '\u1e9e', 'STRA\u1e9eE', '\u01c5', '\u01c4',
      '\u13a0\u13a1\u13a2', '\uab70', '\u{10400}\u{10401}', '\u{10428}', '\uff21\uff22\uff23',
      '\uff41', '\u6f22\u5b57', '\u3042\u30a2', '\u0531\u0532', '\u0410\u0411\u0412', '\u1f08',
      '\u2160\u2161', '\u24b6', 'a\u{1F30A}B', '\u0345', '\u1e9b\u0323', '\u0958',
    ];
    const cases = inputs.map((input) => ({ input, expected: fold(input) }));
    const changed: [number, string][] = [];
    for (let cp = 0; cp <= 0x2ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const s = String.fromCodePoint(cp);
      const f = fold(s);
      if (f !== s) changed.push([cp, f]);
    }
    check('case-folding/cases.json', {
      nodeUnicode: process.versions.unicode,
      cases,
      rangeEnd: 0x2ffff,
      changed,
    });
  });
});

describe('ECMAScript white space and TextDecoder', () => {
  it('matches /\\s/u, trim() and TextDecoder', () => {
    const space: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      if (/\s/u.test(String.fromCodePoint(cp))) space.push(cp);
    }
    const probes = [
      ...space, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x41, 0x85, 0x9f, 0xa1, 0x180e, 0x1fff, 0x200b,
      0x200c, 0x200d, 0x2060, 0x2065, 0x2027, 0x202a, 0x202e, 0x2030, 0x205e, 0x2061, 0x2fff, 0x3001,
      0xfefe, 0xff00, 0xfffe, 0x1f30a, 0xe0020,
    ];
    const cases = [...new Set(probes)].sort((a, b) => a - b).map((cp) => {
      const ch = String.fromCodePoint(cp);
      return { cp, space: /\s/u.test(ch), trims: `${ch}x${ch}`.trim() === 'x' };
    });
    const trimInputs = [
      '', ' ', '  x  ', '\tx\n', '\ufeffx\ufeff', '\u0085x\u0085', '\u180ex\u180e', '\u200bx\u200b',
      '\u00a0 x y \u3000', '\u2028x\u2029', 'x y', '\u{1F30A} wave \u{1F30A}', '\u2000\u2001x\u200a',
      '\u000Bx\u000C', '\r\nx\r\n', '\u202fx\u205f', '\u1680x',
    ];
    const trim = trimInputs.map((input) => ({ input, expected: input.trim() }));
    const raw: number[][] = [
      [], [0x61, 0x62, 0x63], [0xef, 0xbb, 0xbf, 0x61], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x78],
      [0xef, 0xbb, 0xbf], [0x61, 0xef, 0xbb, 0xbf, 0x62], [0xff], [0xc0, 0x80], [0xe2, 0x82],
      [0xe2, 0x82, 0x61], [0xf0, 0x9f, 0x8c], [0xf0, 0x9f, 0x8c, 0x61], [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80], [0x80], [0xf0, 0x9f, 0x8c, 0x8a], [0xc3, 0xa9], [0xe0, 0x80, 0x80],
      [0xe0, 0xa0], [0xf0, 0x80, 0x80, 0x80], [0xc3], [0x61, 0xc3], [0xf8, 0x88, 0x80, 0x80, 0x80],
      [0xfe, 0xff], [0xef, 0xbb], [0xef, 0xbb, 0x61], [0xef, 0xbf, 0xbd],
    ];
    const decoder = raw.map((bytes) => ({
      hex: bytes.map((b) => b.toString(16).padStart(2, '0')).join(''),
      expected: new TextDecoder('utf-8').decode(new Uint8Array(bytes)),
    }));
    check('regex/js-space.json', { nodeUnicode: process.versions.unicode, space, cases, trim, decoder });
  });
});
