// SPDX-License-Identifier: AGPL-3.0-or-later
// Encodes the hand-written rows in fixtures/parity/dump-format/rows.json with the dump format of
// dump.ts and checks them against lines.jsonl, which crates/core/tests/parity_dump_format.rs reads too.
// With PURANA_PARITY_RECORD=1 lines.jsonl is rewritten; otherwise it is compared.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeMasterRow, encodeRow, type Cell, type Class } from './dump.js';

const dir = fileURLToPath(new URL('../../../../fixtures/parity/dump-format/', import.meta.url));
const record = process.env.PURANA_PARITY_RECORD === '1';

type RowSpec =
  | { master: [string, string, string | null] }
  | { table: string; cells: [string, Class, string | number | null][] };

function encodeAll(): string {
  const specs = JSON.parse(readFileSync(`${dir}rows.json`, 'utf8')) as RowSpec[];
  return specs
    .map((s) =>
      'master' in s
        ? encodeMasterRow(s.master[0], s.master[1], s.master[2])
        : encodeRow(s.table, s.cells.map<Cell>(([column, cls, raw]) => ({ column, cls, raw }))),
    )
    .map((l) => l + '\n')
    .join('');
}

describe('dump format', () => {
  it('encodes the hand-written rows as recorded', () => {
    const text = encodeAll();
    if (record) {
      writeFileSync(`${dir}lines.jsonl`, text);
      return;
    }
    expect(text).toBe(readFileSync(`${dir}lines.jsonl`, 'utf8'));
  });

  it('is pure ASCII and leaves the listed columns out', () => {
    const text = encodeAll();
    // eslint-disable-next-line no-control-regex
    expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true);
    expect(text).not.toContain('left out always');
    expect(text).not.toContain('{\\"line\\"');
    expect(text).toContain('["sqlite_master","table","fts_words_data",null]');
    expect(text).toContain('["sqlite_master","table","fts_words","CREATE VIRTUAL TABLE');
  });
});
