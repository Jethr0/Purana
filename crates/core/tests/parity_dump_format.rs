// SPDX-License-Identifier: AGPL-3.0-or-later
#![cfg(feature = "testing")]
#![allow(
    clippy::disallowed_methods,
    clippy::print_stderr,
    clippy::panic,
    clippy::expect_used
)]
//! The index dump format: the Rust encoder against `dump-format/lines.jsonl`, which
//! `packages/core/test/parity/dump-format.test.ts` records from the same `rows.json`, and the
//! ordering rules of `dump_index` against a canned connection.

#[path = "support/fixtures.rs"]
mod fixtures;

use core_ports::{CoreError, DbConnection, InterruptHandle, QueryLimits, Rows, Value};
use purana_core::testing::dump::{dump_index, encode_master_row, encode_row, encode_string};

/// A minimal JSON reader for the fixture files. Numbers keep their source text.
#[derive(Debug, Clone)]
#[allow(dead_code)]
enum J {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    fn find(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            other => panic!("not an object: {other:?}"),
        }
    }
    fn get(&self, key: &str) -> &J {
        self.find(key)
            .unwrap_or_else(|| panic!("missing key {key}"))
    }
    fn arr(&self) -> &[J] {
        match self {
            J::Arr(v) => v,
            other => panic!("not an array: {other:?}"),
        }
    }
    fn str(&self) -> &str {
        match self {
            J::Str(s) => s,
            other => panic!("not a string: {other:?}"),
        }
    }
    fn num(&self) -> &str {
        match self {
            J::Num(n) => n,
            other => panic!("not a number: {other:?}"),
        }
    }
}

struct Reader<'a> {
    chars: std::iter::Peekable<std::str::Chars<'a>>,
}

impl Reader<'_> {
    fn ws(&mut self) {
        while matches!(self.chars.peek(), Some(' ' | '\n' | '\r' | '\t')) {
            self.chars.next();
        }
    }
    fn expect(&mut self, c: char) {
        assert_eq!(self.chars.next(), Some(c));
    }
    fn word(&mut self, w: &str) {
        for c in w.chars() {
            self.expect(c);
        }
    }
    fn value(&mut self) -> J {
        self.ws();
        match self.chars.peek().copied() {
            Some('{') => {
                self.chars.next();
                let mut pairs = Vec::new();
                loop {
                    self.ws();
                    if self.chars.peek() == Some(&'}') {
                        self.chars.next();
                        break;
                    }
                    let key = self.string();
                    self.ws();
                    self.expect(':');
                    pairs.push((key, self.value()));
                    self.ws();
                    if self.chars.peek() == Some(&',') {
                        self.chars.next();
                    }
                }
                J::Obj(pairs)
            }
            Some('[') => {
                self.chars.next();
                let mut items = Vec::new();
                loop {
                    self.ws();
                    if self.chars.peek() == Some(&']') {
                        self.chars.next();
                        break;
                    }
                    items.push(self.value());
                    self.ws();
                    if self.chars.peek() == Some(&',') {
                        self.chars.next();
                    }
                }
                J::Arr(items)
            }
            Some('"') => J::Str(self.string()),
            Some('t') => {
                self.word("true");
                J::Bool(true)
            }
            Some('f') => {
                self.word("false");
                J::Bool(false)
            }
            Some('n') => {
                self.word("null");
                J::Null
            }
            _ => {
                let mut n = String::new();
                while matches!(
                    self.chars.peek(),
                    Some('-' | '+' | '.' | 'e' | 'E' | '0'..='9')
                ) {
                    n.extend(self.chars.next());
                }
                J::Num(n)
            }
        }
    }
    fn hex4(&mut self) -> u32 {
        let mut v = 0;
        for _ in 0..4 {
            v = v * 16
                + self
                    .chars
                    .next()
                    .and_then(|c| c.to_digit(16))
                    .expect("hex digit");
        }
        v
    }
    fn string(&mut self) -> String {
        self.expect('"');
        let mut out = String::new();
        loop {
            match self.chars.next().expect("unterminated string") {
                '"' => return out,
                '\\' => match self.chars.next().expect("escape") {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'b' => out.push('\u{8}'),
                    'f' => out.push('\u{c}'),
                    'u' => {
                        let hi = self.hex4();
                        if (0xD800..0xDC00).contains(&hi) {
                            self.expect('\\');
                            self.expect('u');
                            let lo = self.hex4();
                            let cp = 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00);
                            out.push(char::from_u32(cp).expect("pair"));
                        } else {
                            out.push(char::from_u32(hi).expect("scalar"));
                        }
                    }
                    c => out.push(c),
                },
                c => out.push(c),
            }
        }
    }
}

fn load(rel: &str) -> J {
    let text = fixtures::read_fixture_text(rel);
    let mut reader = Reader {
        chars: text.chars().peekable(),
    };
    let value = reader.value();
    reader.ws();
    assert!(reader.chars.peek().is_none(), "trailing input in {rel}");
    value
}

/// One cell as `rows.json` writes it: `[column, class, raw]`.
fn cell(c: &J) -> (String, Value) {
    let [column, class, raw] = c.arr() else {
        panic!("a cell has three parts")
    };
    let value = match (class.str(), raw) {
        ("null", J::Null) => Value::Null,
        ("integer", r) => Value::Integer(r.str().parse().expect("i64")),
        ("real", r) => Value::Real(r.num().parse().expect("f64")),
        ("text", r) => Value::Text(r.str().to_string()),
        ("blob", r) => {
            let hex = r.str();
            Value::Blob(
                (0..hex.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
                    .collect(),
            )
        }
        (class, raw) => panic!("bad cell {class} {raw:?}"),
    };
    (column.str().to_string(), value)
}

fn encode_spec(spec: &J) -> String {
    if let Some(m) = spec.find("master") {
        let [kind, name, sql] = m.arr() else {
            panic!("a master row has three parts")
        };
        let sql = match sql {
            J::Null => None,
            other => Some(other.str()),
        };
        return encode_master_row(kind.str(), name.str(), sql);
    }
    let cells: Vec<(String, Value)> = spec.get("cells").arr().iter().map(cell).collect();
    encode_row(spec.get("table").str(), &cells)
}

// TS: packages/core/test/parity/dump-format.test.ts "encodes the hand-written rows as recorded"
#[test]
fn dump_lines_encode_like_typescript() {
    let specs = load("dump-format/rows.json");
    let recorded = fixtures::read_fixture_text("dump-format/lines.jsonl");
    let want: Vec<&str> = recorded.lines().collect();
    let got: Vec<String> = specs.arr().iter().map(encode_spec).collect();
    assert_eq!(got.len(), want.len(), "line count");
    for (i, (g, w)) in got.iter().zip(&want).enumerate() {
        assert_eq!(g, w, "line {} of lines.jsonl", i + 1);
    }
}

// TS: packages/core/test/parity/dump-format.test.ts "is pure ASCII and leaves the listed columns out"
#[test]
fn dump_leaves_out_the_listed_columns() {
    let problem = |code: &str| -> Vec<(String, Value)> {
        let text = |s: &str| Value::Text(s.to_string());
        vec![
            ("path".into(), text("a.md")),
            ("code".into(), text(code)),
            ("severity".into(), text("error")),
            ("message".into(), text("m")),
            ("start_offset".into(), Value::Integer(3)),
            ("data".into(), text("{}")),
        ]
    };
    let names = |line: &str| -> Vec<String> {
        [
            "path",
            "code",
            "severity",
            "message",
            "start_offset",
            "data",
        ]
        .iter()
        .filter(|c| line.contains(&format!("[\"{c}\",")))
        .map(|c| (*c).to_string())
        .collect()
    };
    let kept = ["path", "code", "severity", "start_offset", "data"];
    assert_eq!(
        names(&encode_row("problems", &problem("link.unresolved"))),
        kept
    );
    for code in [
        "frontmatter.invalid-yaml",
        "settings.invalid",
        "template.invalid",
    ] {
        assert_eq!(
            names(&encode_row("problems", &problem(code))),
            ["path", "code", "severity"],
            "{code}"
        );
    }
    // Only the problems table is touched.
    let other = vec![("message".to_string(), Value::Text("m".into()))];
    assert!(encode_row("meta", &other).contains("\"message\""));
    // FTS5 shadow tables lose their sql; the virtual table itself keeps it.
    assert_eq!(
        encode_master_row("table", "fts_words_data", Some("CREATE")),
        "[\"sqlite_master\",\"table\",\"fts_words_data\",null]"
    );
    assert!(encode_master_row("table", "fts_words", Some("CREATE")).ends_with("\"CREATE\"]"));
    // Non-ASCII is escaped per UTF-16 code unit.
    assert_eq!(
        encode_string("\u{1f30a}\"\\\n"),
        "\"\\ud83c\\udf0a\\\"\\\\\\u000a\""
    );
}

struct Canned {
    tables: Vec<(&'static str, Rows)>,
}

struct NoInterrupt;
impl InterruptHandle for NoInterrupt {
    fn interrupt(&self) {}
}

impl DbConnection for Canned {
    fn exec(&self, _sql: &str) -> Result<(), CoreError> {
        panic!("exec")
    }
    fn run(&self, _sql: &str, _params: &[Value]) -> Result<u64, CoreError> {
        panic!("run")
    }
    fn run_many(&self, _sql: &str, _rows: &[Vec<Value>]) -> Result<u64, CoreError> {
        panic!("run_many")
    }
    fn all(&self, sql: &str, _params: &[Value], _limits: QueryLimits) -> Result<Rows, CoreError> {
        self.tables
            .iter()
            .find(|(key, _)| sql.contains(key))
            .map(|(_, rows)| rows.clone())
            .ok_or_else(|| CoreError::Io {
                detail: format!("unexpected sql {sql}"),
            })
    }
    fn interrupt_handle(&self) -> Box<dyn InterruptHandle> {
        Box::new(NoInterrupt)
    }
    fn transaction<T>(
        &self,
        f: impl FnOnce(&Self) -> Result<T, CoreError>,
    ) -> Result<T, CoreError> {
        f(self)
    }
    fn close(self) -> Result<(), CoreError> {
        Ok(())
    }
}

fn text(s: &str) -> Value {
    Value::Text(s.to_string())
}

fn rows(columns: &[&str], data: Vec<Vec<Value>>) -> Rows {
    Rows {
        columns: columns.iter().map(|c| (*c).to_string()).collect(),
        rows: data,
    }
}

// Rust-only: the ordering rules of the dump (master by name, rows by line, aliases and tags grouped)
#[test]
fn dump_index_orders_rows_by_the_format_rules() {
    let empty = |columns: &[&str]| rows(columns, vec![]);
    let conn = Canned {
        tables: vec![
            (
                "sqlite_master",
                rows(
                    &["type", "name", "sql"],
                    vec![
                        vec![text("table"), text("meta"), text("CREATE TABLE meta")],
                        vec![
                            text("table"),
                            text("fts_words_idx"),
                            text("CREATE TABLE idx"),
                        ],
                        vec![text("index"), text("aliases_alias"), text("CREATE INDEX a")],
                        vec![text("table"), text("assets"), Value::Null],
                    ],
                ),
            ),
            (
                "\"meta\"",
                rows(
                    &["key", "value"],
                    vec![
                        vec![text("schema_version"), text("2")],
                        vec![text("built_at"), text("1970-01-01T00:00:00.000Z")],
                    ],
                ),
            ),
            (
                "\"aliases\"",
                rows(
                    &["entry_id", "alias"],
                    vec![
                        vec![text("b"), text("zeta")],
                        vec![text("a"), text("yankee")],
                        vec![text("b"), text("alpha")],
                        vec![text("a"), text("xray")],
                    ],
                ),
            ),
            ("\"files\"", empty(&["path"])),
            ("\"entries\"", empty(&["id"])),
            ("\"tags\"", empty(&["entry_id", "tag"])),
            ("\"blocks\"", empty(&["entry_id"])),
            ("\"links\"", empty(&["src_id"])),
            ("\"relations\"", empty(&["src_id"])),
            ("\"templates\"", empty(&["id"])),
            ("\"generators\"", empty(&["id"])),
            ("\"assets\"", empty(&["path"])),
            ("\"problems\"", empty(&["path"])),
            ("\"fts_words\"", empty(&["title"])),
            ("\"fts_trigram\"", empty(&["title"])),
        ],
    };
    let dump = dump_index(&conn).expect("dump");
    let lines: Vec<&str> = dump.lines().collect();
    let expected = [
        r#"["sqlite_master","index","aliases_alias","CREATE INDEX a"]"#,
        r#"["sqlite_master","table","assets",null]"#,
        r#"["sqlite_master","table","fts_words_idx",null]"#,
        r#"["sqlite_master","table","meta","CREATE TABLE meta"]"#,
        r#"["meta",["key","text","built_at"],["value","text","1970-01-01T00:00:00.000Z"]]"#,
        r#"["meta",["key","text","schema_version"],["value","text","2"]]"#,
        r#"["aliases",["entry_id","text","a"],["alias","text","yankee"]]"#,
        r#"["aliases",["entry_id","text","a"],["alias","text","xray"]]"#,
        r#"["aliases",["entry_id","text","b"],["alias","text","zeta"]]"#,
        r#"["aliases",["entry_id","text","b"],["alias","text","alpha"]]"#,
    ];
    assert_eq!(lines, expected);
    assert!(dump.ends_with('\n'));
}
