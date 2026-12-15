// SPDX-License-Identifier: AGPL-3.0-or-later
// The index dump format shared with crates/core/src/testing/dump.rs (spec D-16 item 9).
//
// JSON Lines. Every line is a JSON array, written with a dump-only escaper: ASCII 0x20 to 0x7E as is
// (except the quote and the backslash, written as \" and \\) and every other UTF-16 code unit as \uXXXX
// with lowercase hex. The output is pure ASCII, so the two sides cannot differ in escaping.
//
// First, one line per sqlite_master row, ["sqlite_master", type, name, sql], sorted by name in byte
// order. For FTS5 shadow tables (names starting fts_words_ or fts_trigram_) sql is written as null:
// the name and type rows stay, only the text SQLite's FTS5 module generates is left out, because it
// may differ between SQLite versions.
//
// Then, per table, in the order of TABLES: each row is [table, [column, class, value], ...] with the
// columns in declaration order. class is SQL typeof(column) (null, integer, real, text, blob). value is
// null, the decimal text of an integer, the text itself, lowercase hex of a blob or, for real, the 16
// lowercase hex digits of the IEEE-754 bits (so no float formatting is involved).
//
// Left out before sorting: problems.message always; problems.start_offset and problems.data when code
// is frontmatter.invalid-yaml, settings.invalid or template.invalid.
//
// Rows of each table are sorted by their encoded line in byte order, except aliases and tags, which
// are grouped by the encoded entry_id cell in byte order and keep rowid order inside each group.
import type { DbConnection } from '../../src/index.js';

export type Class = 'null' | 'integer' | 'real' | 'text' | 'blob';

/** `raw` is null, the decimal text of an integer, text, lowercase hex of a blob, or a number for a real. */
export interface Cell {
  column: string;
  cls: Class;
  raw: string | number | null;
}

export const TABLES = [
  'meta', 'files', 'entries', 'aliases', 'tags', 'blocks', 'links', 'relations', 'templates',
  'generators', 'assets', 'problems', 'fts_words', 'fts_trigram',
] as const;

const LEFT_OUT_BY_CODE = ['frontmatter.invalid-yaml', 'settings.invalid', 'template.invalid'];

export function encodeString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const u = s.charCodeAt(i);
    if (u === 0x22) out += '\\"';
    else if (u === 0x5c) out += '\\\\';
    else if (u >= 0x20 && u <= 0x7e) out += s.charAt(i);
    else out += '\\u' + u.toString(16).padStart(4, '0');
  }
  return out + '"';
}

function realBits(n: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, n);
  return view.getBigUint64(0).toString(16).padStart(16, '0');
}

export function encodeCell(cell: Cell): string {
  let value: string;
  if (cell.cls === 'null') value = 'null';
  else if (cell.cls === 'real') value = encodeString(realBits(cell.raw as number));
  else value = encodeString(cell.raw as string);
  return `[${encodeString(cell.column)},${encodeString(cell.cls)},${value}]`;
}

/** The cells that stay in the line, after the leave-out rules. */
export function keptCells(table: string, cells: Cell[]): Cell[] {
  if (table !== 'problems') return cells;
  const code = cells.find((c) => c.column === 'code')?.raw;
  const dropCodeBound = typeof code === 'string' && LEFT_OUT_BY_CODE.includes(code);
  return cells.filter((c) => {
    if (c.column === 'message') return false;
    if (dropCodeBound && (c.column === 'start_offset' || c.column === 'data')) return false;
    return true;
  });
}

export function encodeRow(table: string, cells: Cell[]): string {
  return `[${[encodeString(table), ...keptCells(table, cells).map(encodeCell)].join(',')}]`;
}

export function encodeMasterRow(type: string, name: string, sql: string | null): string {
  const shadow = name.startsWith('fts_words_') || name.startsWith('fts_trigram_');
  const sqlText = sql === null || shadow ? 'null' : encodeString(sql);
  return `["sqlite_master",${encodeString(type)},${encodeString(name)},${sqlText}]`;
}

const byteOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const q = (name: string): string => '"' + name.replace(/"/g, '""') + '"';

export async function dumpIndex(c: DbConnection): Promise<string> {
  const lines: string[] = [];
  const master = await c.all<{ type: string; name: string; sql: string | null }>(
    'SELECT type, name, sql FROM sqlite_master',
  );
  master.sort((a, b) => byteOrder(a.name, b.name));
  for (const m of master) lines.push(encodeMasterRow(m.type, m.name, m.sql));

  for (const table of TABLES) {
    const info = await c.all<{ name: string }>(`PRAGMA table_info(${q(table)})`);
    const columns = info.map((i) => i.name);
    const select = columns
      .map(
        (col, i) =>
          `typeof(${q(col)}) AS t${i}, CASE typeof(${q(col)}) WHEN 'integer' THEN CAST(${q(col)} AS TEXT) ` +
          `WHEN 'blob' THEN lower(hex(${q(col)})) ELSE ${q(col)} END AS v${i}`,
      )
      .join(', ');
    const rows = await c.all<Record<string, string | number | null>>(
      `SELECT ${select} FROM ${q(table)} ORDER BY rowid`,
    );
    const encoded = rows.map((row) => {
      const cells = columns.map<Cell>((column, i) => ({
        column,
        cls: row[`t${i}`] as Class,
        raw: row[`v${i}`] ?? null,
      }));
      return { line: encodeRow(table, cells), key: cells[0] ? encodeCell(cells[0]) : '' };
    });
    if (table === 'aliases' || table === 'tags') {
      encoded.sort((a, b) => byteOrder(a.key, b.key));
    } else {
      encoded.sort((a, b) => byteOrder(a.line, b.line));
    }
    for (const e of encoded) lines.push(e.line);
  }
  return lines.map((l) => l + '\n').join('');
}
