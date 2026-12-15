// SPDX-License-Identifier: AGPL-3.0-or-later
//! The index dump format shared with `packages/core/test/parity/dump.ts` (spec D-16 item 9).
//!
//! JSON Lines. Every line is a JSON array, written with a dump-only escaper: ASCII 0x20 to 0x7E as
//! is (except the quote and the backslash, written as `\"` and `\\`) and every other UTF-16 code unit
//! as `\uXXXX` with lowercase hex. The output is pure ASCII, so the two sides cannot differ in
//! escaping.
//!
//! First, one line per `sqlite_master` row, `["sqlite_master", type, name, sql]`, sorted by name in
//! byte order. For FTS5 shadow tables (names starting `fts_words_` or `fts_trigram_`) `sql` is
//! written as `null`: the name and type rows stay, only the text SQLite's FTS5 module generates is
//! left out, because it may differ between SQLite versions.
//!
//! Then, per table, in the order of [`TABLES`]: each row is `[table, [column, class, value], ...]`
//! with the columns in declaration order. `class` is SQL `typeof(column)` (`null`, `integer`,
//! `real`, `text`, `blob`). `value` is `null`, the decimal text of an integer, the text itself,
//! lowercase hex of a blob or, for `real`, the 16 lowercase hex digits of the IEEE-754 bits (so no
//! float formatting is involved).
//!
//! Left out before sorting: `problems.message` always; `problems.start_offset` and `problems.data`
//! when `code` is `frontmatter.invalid-yaml`, `settings.invalid` or `template.invalid`.
//!
//! Rows of each table are sorted by their encoded line in byte order, except `aliases` and `tags`,
//! which are grouped by the encoded `entry_id` cell in byte order and keep `rowid` order inside each
//! group.

use core_ports::{CoreError, DbConnection, QueryLimits, Value};
use std::fmt::Write as _;

/// The tables of the index, in dump order.
pub const TABLES: [&str; 14] = [
    "meta",
    "files",
    "entries",
    "aliases",
    "tags",
    "blocks",
    "links",
    "relations",
    "templates",
    "generators",
    "assets",
    "problems",
    "fts_words",
    "fts_trigram",
];

const LEFT_OUT_BY_CODE: [&str; 3] = [
    "frontmatter.invalid-yaml",
    "settings.invalid",
    "template.invalid",
];

/// A JSON string in the dump's escaping (see the module comment).
pub fn encode_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for unit in s.encode_utf16() {
        match unit {
            0x22 => out.push_str("\\\""),
            0x5c => out.push_str("\\\\"),
            0x20..=0x7e => out.push(char::from(unit as u8)),
            _ => {
                let _ = write!(out, "\\u{unit:04x}");
            }
        }
    }
    out.push('"');
    out
}

fn encode_cell(column: &str, value: &Value) -> String {
    let (class, text) = match value {
        Value::Null => ("null", "null".to_string()),
        Value::Integer(n) => ("integer", encode_string(&n.to_string())),
        Value::Real(x) => ("real", encode_string(&format!("{:016x}", x.to_bits()))),
        Value::Text(s) => ("text", encode_string(s)),
        Value::Blob(bytes) => {
            let mut hex = String::with_capacity(bytes.len() * 2);
            for b in bytes {
                let _ = write!(hex, "{b:02x}");
            }
            ("blob", encode_string(&hex))
        }
    };
    format!(
        "[{},{},{}]",
        encode_string(column),
        encode_string(class),
        text
    )
}

/// Whether a cell stays in the line, after the leave-out rules.
fn is_kept(table: &str, code_bound: bool, column: &str) -> bool {
    if table != "problems" {
        return true;
    }
    !(column == "message" || (code_bound && (column == "start_offset" || column == "data")))
}

/// One data row as a dump line (no line break), with the leave-out rules applied.
pub fn encode_row(table: &str, cells: &[(String, Value)]) -> String {
    let code_bound = cells.iter().any(|(column, value)| {
        column == "code"
            && matches!(value, Value::Text(code) if LEFT_OUT_BY_CODE.contains(&code.as_str()))
    });
    let mut parts = vec![encode_string(table)];
    for (column, value) in cells {
        if is_kept(table, code_bound, column) {
            parts.push(encode_cell(column, value));
        }
    }
    format!("[{}]", parts.join(","))
}

/// One `sqlite_master` row as a dump line (no line break).
pub fn encode_master_row(kind: &str, name: &str, sql: Option<&str>) -> String {
    let shadow = name.starts_with("fts_words_") || name.starts_with("fts_trigram_");
    let sql_text = match sql {
        Some(text) if !shadow => encode_string(text),
        _ => "null".to_string(),
    };
    format!(
        "[\"sqlite_master\",{},{},{}]",
        encode_string(kind),
        encode_string(name),
        sql_text
    )
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn text_of(value: Option<&Value>) -> Option<&str> {
    match value {
        Some(Value::Text(s)) => Some(s),
        _ => None,
    }
}

/// The whole index as dump text: one line (with a trailing line break) per row, in the format above.
pub fn dump_index(c: &impl DbConnection) -> Result<String, CoreError> {
    let mut out = String::new();
    let master = c.all(
        "SELECT type, name, sql FROM sqlite_master",
        &[],
        QueryLimits::NONE,
    )?;
    let mut rows: Vec<(String, String)> = Vec::with_capacity(master.rows.len());
    for i in 0..master.rows.len() {
        let kind = text_of(master.get(i, "type")).unwrap_or_default();
        let name = text_of(master.get(i, "name")).unwrap_or_default();
        let sql = text_of(master.get(i, "sql"));
        rows.push((name.to_string(), encode_master_row(kind, name, sql)));
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    for (_, line) in rows {
        out.push_str(&line);
        out.push('\n');
    }

    for table in TABLES {
        let result = c.all(
            &format!("SELECT * FROM {} ORDER BY rowid", quote(table)),
            &[],
            QueryLimits::NONE,
        )?;
        // (sort key, line): the key is the encoded first cell for the grouped tables, else the line.
        let mut lines: Vec<(String, String)> = Vec::with_capacity(result.rows.len());
        for row in &result.rows {
            let cells: Vec<(String, Value)> = result
                .columns
                .iter()
                .cloned()
                .zip(row.iter().cloned())
                .collect();
            let line = encode_row(table, &cells);
            let key = match (table, cells.first()) {
                ("aliases" | "tags", Some((column, value))) => encode_cell(column, value),
                _ => line.clone(),
            };
            lines.push((key, line));
        }
        // A stable sort keeps rowid order inside each group of the grouped tables.
        lines.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, line) in lines {
            out.push_str(&line);
            out.push('\n');
        }
    }
    Ok(out)
}
