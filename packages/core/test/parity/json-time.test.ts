// SPDX-License-Identifier: AGPL-3.0-or-later
// Records and checks the JSON text and time fixtures that crates/core/tests/parity_json_time.rs
// reads (D-16 item 8): JSON.stringify with and without indent, String(x) for numbers and values,
// key order, and Date.prototype.toISOString. Inputs are in values.json (written by hand) or here;
// expected values come from this Node runtime. With PURANA_PARITY_RECORD=1 the recorded fixtures
// are rewritten; otherwise they are compared.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../fixtures/parity/', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';

function check(rel: string, text: string): void {
  const file = `${root}${rel}`;
  if (record) {
    mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
    writeFileSync(file, text);
    return;
  }
  expect(readFileSync(file, 'utf8')).toBe(text);
}

/** One array item per line so diffs stay readable. */
const renderList = (items: unknown[]): string =>
  `[\n${items.map((i) => `  ${JSON.stringify(i)}`).join(',\n')}\n]\n`;

/** Non-finite numbers cannot be written in JSON, so a fixture spells them `{ "$number": "NaN" }`. */
function revive(_key: string, v: unknown): unknown {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$number') return Number((v as { $number: string }).$number);
  }
  return v;
}

interface ValueCase {
  name: string;
  input: unknown;
  known_difference?: { reason: string; rust: string };
}
interface KeyOrderCase {
  text: string;
  keys: string[];
}

const valuesText = readFileSync(`${root}json-text/values.json`, 'utf8');
const values = JSON.parse(valuesText, revive) as { cases: ValueCase[]; key_order: KeyOrderCase[] };

describe('JSON text', () => {
  it('writes values like JSON.stringify and String', () => {
    const lines = values.cases.map((c) => ({
      name: c.name,
      json: JSON.stringify(c.input),
      string: String(c.input),
    }));
    check('json-text/expected.jsonl', lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    // The lone surrogate is written as an escape here; Rust cannot hold one (known_difference).
    const lone = lines.find((l) => l.name === 'lone_surrogate');
    expect(lone?.json).toBe('"a\\ud800b"');
    expect(values.cases.find((c) => c.name === 'lone_surrogate')?.known_difference).toBeDefined();
    // The recorded text is what a Rust round trip must reproduce.
    expect(lines.find((l) => l.name === 'negative_zero')?.json).toBe('0');
    expect(lines.find((l) => l.name === 'nan')?.json).toBe('null');
  });

  it('writes pretty text like JSON.stringify with an indent', () => {
    const indents = [2];
    const extra = ['nested', 'integer_like_keys_first', 'empty_containers'];
    const items: { name: string; indent: number; text: string }[] = [];
    for (const c of values.cases) {
      for (const indent of indents) {
        items.push({ name: c.name, indent, text: JSON.stringify(c.input, null, indent) });
      }
      if (extra.includes(c.name)) {
        for (const indent of [0, 1, 4, 10, 11]) {
          items.push({ name: c.name, indent, text: JSON.stringify(c.input, null, indent) });
        }
      }
    }
    check('json-text/pretty.json', renderList(items));
  });

  it('lists keys in JavaScript own-property order', () => {
    for (const c of values.key_order) {
      expect(Object.keys(JSON.parse(c.text) as object)).toEqual(c.keys);
    }
  });

  it('formats numbers like Number.prototype.toString', () => {
    // mulberry32: a small fixed-seed generator, so the list is the same on every run.
    let state = 0x5eed1234;
    const next = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const view = new DataView(new ArrayBuffer(8));
    const fromBits = (hi: number, lo: number): number => {
      view.setUint32(0, hi);
      view.setUint32(4, lo);
      return view.getFloat64(0);
    };
    const edges = [
      0, -0, 1, -1, 0.1, 0.5, 1e21, 1e20, 1e-7, 1e-6, 1.5e-7, 0.000001234, 123456789012345680000,
      999999999999999900000, 2 ** 53, 2 ** 53 + 2, -(2 ** 53), 5e-324, 2.2250738585072014e-308,
      1.7976931348623157e308, 4294967295, 4294967296, 1.5e300, 0.1 + 0.2, 100, 1e5, 1e22, 1e23,
      NaN, Infinity, -Infinity,
    ];
    const numbers: number[] = [...edges];
    while (numbers.length < 2000) {
      const kind = numbers.length % 4;
      let x: number;
      if (kind === 0) {
        // random bit patterns (any finite double)
        x = fromBits((next() * 4294967296) >>> 0, (next() * 4294967296) >>> 0);
      } else if (kind === 1) {
        // integers up to 2^64
        x = Math.floor(next() * 2 ** Math.floor(next() * 64));
      } else if (kind === 2) {
        // short decimals
        x = Math.round(next() * 1e6) / 10 ** Math.floor(next() * 12);
      } else {
        // wide exponent range with few digits
        x = (Math.floor(next() * 1000) + 1) * 10 ** (Math.floor(next() * 80) - 40);
      }
      if (next() < 0.3) x = -x;
      if (Number.isNaN(x)) continue;
      numbers.push(x);
    }
    const items = numbers.map((x) => {
      view.setFloat64(0, x);
      const bits = view.getUint32(0).toString(16).padStart(8, '0') + view.getUint32(4).toString(16).padStart(8, '0');
      return { bits, text: String(x) };
    });
    check('json-text/numbers.json', renderList(items));
    expect(items).toHaveLength(2000);
  });
});

describe('time', () => {
  it('formats like toISOString and throws beyond the range', () => {
    const inputs = [
      0, -1, 1e12, 253402300799999, 253402300800000, -62198755200000, 8.64e15, -8.64e15, 8.64e15 + 1,
      -8.64e15 - 1, 1, 999, 1000, 951782400000, 951868800000, 4102444800000, -62167219200000,
      -62167219200001, -62135596800000, -62135596800001, 1700000000123, -86400000, -86400001,
      -2208988800000, 32503680000000, 1.2e15, -1.2e15, 253402300800001, 951782399999,
    ];
    const items = inputs.map((ms) => {
      let iso: string;
      try {
        iso = new Date(ms).toISOString();
      } catch {
        iso = 'throws';
      }
      return { ms, iso };
    });
    check('time/cases.json', renderList(items));
    expect(items.find((i) => i.ms === 8.64e15 + 1)?.iso).toBe('throws');
    expect(items.find((i) => i.ms === 8.64e15)?.iso).toBe('+275760-09-13T00:00:00.000Z');
  });
});
