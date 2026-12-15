// SPDX-License-Identifier: AGPL-3.0-or-later
#![cfg(feature = "testing")]
#![allow(
    clippy::disallowed_methods,
    clippy::print_stderr,
    clippy::panic,
    clippy::expect_used
)]
//! The world generator and the sample world: determinism, shape and byte identity with the
//! TypeScript core. The fixture `worlds/generated.json` is recorded by
//! `packages/core/test/parity/generate.test.ts`.

#[path = "support/fixtures.rs"]
mod fixtures;

use core_ports::{OsPlatform, Platform};
use purana_core::testing::generate::{GenerateOptions, generate_world};
use purana_core::testing::sample::sample_world;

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
    fn pairs(&self) -> &[(String, J)] {
        match self {
            J::Obj(v) => v,
            other => panic!("not an object: {other:?}"),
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

fn opts(seed: u32, entries: u32) -> GenerateOptions {
    GenerateOptions {
        seed,
        entries,
        players: None,
        groups: None,
    }
}

/// SHA-256 over every file in generator order: path, NUL, content bytes, NUL.
fn digest<'a>(files: impl Iterator<Item = (&'a str, &'a [u8])>) -> String {
    let mut data = Vec::new();
    for (path, content) in files {
        data.extend_from_slice(path.as_bytes());
        data.push(0);
        data.extend_from_slice(content);
        data.push(0);
    }
    OsPlatform.sha256(&data)
}

fn map(files: &[(String, String)]) -> std::collections::HashMap<&str, &str> {
    files
        .iter()
        .map(|(p, c)| (p.as_str(), c.as_str()))
        .collect()
}

// TS: packages/core/test/generate-world.test.ts "is deterministic"
#[test]
fn is_deterministic() {
    assert_eq!(generate_world(opts(7, 200)), generate_world(opts(7, 200)));
}

// TS: packages/core/test/generate-world.test.ts "differs between seeds"
#[test]
fn differs_between_seeds() {
    assert_ne!(generate_world(opts(7, 50)), generate_world(opts(8, 50)));
}

// TS: packages/core/test/generate-world.test.ts "spreads entries over nested folders"
#[test]
fn spreads_entries_over_nested_folders() {
    let files = generate_world(opts(3, 300));
    let deep: std::collections::HashSet<String> = files
        .iter()
        .map(|(p, _)| p.as_str())
        .filter(|p| p.ends_with(".md") && p.split('/').count() >= 4)
        .map(|p| p.rsplit_once('/').map_or("", |(dir, _)| dir).to_string())
        .collect();
    assert!(deep.len() >= 3, "{} deep folders", deep.len());
}

// TS: packages/core/test/generate-world.test.ts "honours players and groups"
#[test]
fn honours_players_and_groups() {
    let files = generate_world(GenerateOptions {
        seed: 1,
        entries: 20,
        players: Some(5),
        groups: Some(2),
    });
    let settings = map(&files)["purana.yaml"];
    assert!(settings.contains("id: p5"));
    assert!(settings.contains("id: g2"));
    assert!(!settings.contains("- id: bo\n"));
    // The rest of the settings file stays: the text after the viewers block.
    assert!(settings.contains("\nids:\n  auto_assign: ask\n"));
}

// TS: packages/core/test/parity/generate.test.ts "match the recorded files and hashes"
#[test]
fn generated_worlds_are_byte_identical_to_typescript() {
    let doc = load("worlds/generated.json");
    for case in doc.get("cases").arr() {
        let o = case.get("options");
        let number = |key: &str| o.find(key).map(|n| n.num().parse::<u32>().expect("u32"));
        let options = GenerateOptions {
            seed: number("seed").expect("seed"),
            entries: number("entries").expect("entries"),
            players: number("players"),
            groups: number("groups"),
        };
        let files = generate_world(options);
        let label = format!("{options:?}");
        assert_eq!(
            files.len(),
            case.get("fileCount").num().parse::<usize>().expect("count"),
            "{label}: file count"
        );
        if let Some(recorded) = case.find("files") {
            let recorded = recorded.pairs();
            for (i, (path, content)) in recorded.iter().enumerate() {
                let got = files
                    .get(i)
                    .unwrap_or_else(|| panic!("{label}: missing {path}"));
                assert_eq!(&got.0, path, "{label}: path at position {i}");
                assert_eq!(&got.1, content.str(), "{label}: content of {path}");
            }
        }
        let sha = digest(files.iter().map(|(p, c)| (p.as_str(), c.as_bytes())));
        assert_eq!(sha, case.get("sha256").str(), "{label}: hash");
    }
}

// TS: packages/core/test/parity/generate.test.ts and worlds.test.ts (the sample world)
#[test]
fn sample_world_is_byte_identical_to_typescript() {
    let doc = load("worlds/generated.json");
    let recorded = doc.get("sample");
    let files = sample_world();
    let paths: Vec<&str> = files.iter().map(|(p, _)| p.as_str()).collect();
    let want: Vec<&str> = recorded.get("paths").arr().iter().map(J::str).collect();
    assert_eq!(paths, want, "paths and their order");
    let sha = digest(files.iter().map(|(p, c)| (p.as_str(), c.as_slice())));
    assert_eq!(sha, recorded.get("sha256").str(), "hash");
    // The same files are committed as the shattered-coast world.
    for (path, content) in &files {
        assert_eq!(
            &fixtures::read_fixture(&format!("worlds/shattered-coast/{path}")),
            content,
            "{path}"
        );
    }
}
