// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(
    clippy::disallowed_methods,
    clippy::print_stderr,
    clippy::panic,
    clippy::expect_used
)]
//! Parity of the text helpers with the TypeScript core: string order, case folding, ECMAScript
//! white space and decoding. The fixtures are recorded by `packages/core/test/parity/text.test.ts`.

#[path = "support/fixtures.rs"]
mod fixtures;

use purana_core::text::{
    JS_SPACE_CLASS, Utf16Index, Utf16Key, decode_utf8, fold_key, is_js_space, js_trim, utf16_cmp,
    utf16_len,
};
use regex::Regex;
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// A minimal JSON reader for the fixture files (numbers are integers here).
#[derive(Debug, Clone)]
enum J {
    Null,
    Bool(bool),
    Num(i64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(pairs) => pairs
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v)
                .unwrap_or_else(|| panic!("missing key {key}")),
            other => panic!("not an object: {other:?}"),
        }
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
    fn num(&self) -> i64 {
        match self {
            J::Num(n) => *n,
            other => panic!("not a number: {other:?}"),
        }
    }
    fn bool(&self) -> bool {
        match self {
            J::Bool(b) => *b,
            other => panic!("not a bool: {other:?}"),
        }
    }
    fn strs(&self) -> Vec<String> {
        self.arr().iter().map(|j| j.str().to_string()).collect()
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
                while matches!(self.chars.peek(), Some('-' | '0'..='9')) {
                    n.extend(self.chars.next());
                }
                J::Num(n.parse().unwrap_or_else(|_| panic!("bad number {n}")))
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

fn sign(o: Ordering) -> i64 {
    match o {
        Ordering::Less => -1,
        Ordering::Equal => 0,
        Ordering::Greater => 1,
    }
}

// TS: packages/core/test/parity/text.test.ts "string order matches Array.prototype.sort and < on code units"
#[test]
fn string_order_matches_typescript() {
    let doc = load("string-order/cases.json");
    for p in doc.get("pairs").arr() {
        let (a, b) = (p.get("a").str(), p.get("b").str());
        assert_eq!(
            sign(utf16_cmp(a, b)),
            p.get("expected").num(),
            "pair {a:?} vs {b:?}"
        );
    }
    for l in doc.get("lists").arr() {
        let mut input = l.get("input").strs();
        let expected = l.get("expected").strs();
        input.sort_by(|a, b| utf16_cmp(a, b));
        assert_eq!(input, expected, "sort_by utf16_cmp");
        let mut keys: Vec<Utf16Key> = l.get("input").strs().into_iter().map(Utf16Key).collect();
        keys.sort();
        let sorted: Vec<String> = keys.into_iter().map(|k| k.0).collect();
        assert_eq!(sorted, expected, "Utf16Key order");
    }
}

// Rust-only (plan T2b step 2): no TypeScript counterpart; guards against UTF-8 order passing by accident
#[test]
fn utf16_cmp_differs_from_str_cmp_for_non_bmp() {
    let (tilde, wave) = ("\u{ff5e}", "\u{1f30a}");
    assert_eq!(tilde.cmp(wave), Ordering::Less, "UTF-8 order");
    assert_eq!(utf16_cmp(tilde, wave), Ordering::Greater, "UTF-16 order");
    assert_eq!(utf16_cmp("\u{ffff}", "\u{10000}"), Ordering::Greater);
    assert_eq!(utf16_cmp("a", "ab"), Ordering::Less);
    assert_eq!(utf16_cmp("", ""), Ordering::Equal);
}

// TS: packages/core/test/parity/text.test.ts "case folding matches normalize(NFC).toLowerCase()"
#[test]
fn fold_key_matches_typescript() {
    let doc = load("case-folding/cases.json");
    for c in doc.get("cases").arr() {
        let input = c.get("input").str();
        assert_eq!(
            fold_key(input),
            c.get("expected").str(),
            "fold_key({input:?})"
        );
    }
}

// TS: packages/core/test/parity/text.test.ts "case folding matches normalize(NFC).toLowerCase()"
#[test]
fn case_folding_differences_report() {
    let doc = load("case-folding/cases.json");
    let end = u32::try_from(doc.get("rangeEnd").num()).expect("u32");
    let recorded: BTreeMap<u32, String> = doc
        .get("changed")
        .arr()
        .iter()
        .map(|e| {
            let pair = e.arr();
            (
                u32::try_from(pair[0].num()).expect("u32"),
                pair[1].str().to_string(),
            )
        })
        .collect();
    let mut differing = Vec::new();
    for cp in 0..=end {
        let Some(c) = char::from_u32(cp) else {
            continue;
        };
        let own = c.to_string();
        let ours = fold_key(&own);
        let theirs = recorded.get(&cp).unwrap_or(&own);
        if &ours != theirs {
            differing.push(format!("U+{cp:04X} rust={ours:?} node={theirs:?}"));
        }
    }
    eprintln!(
        "case folding: rust Unicode {:?}, recorded Node Unicode {}; {} code point(s) differ in 0..={end:#X}",
        char::UNICODE_VERSION,
        doc.get("nodeUnicode").str(),
        differing.len()
    );
    for line in &differing {
        eprintln!("  {line}");
    }
}

// Rust-only (plan T2b step 2): no TypeScript counterpart
#[test]
fn utf16_index_round_trips() {
    let texts = [
        "",
        "plain ascii",
        "caf\u{e9} \u{e8}",
        "\u{3042}\u{3044}x\u{3046}",
        "wave \u{1f30a} tide \u{1d11e}!",
        "\u{1f30a}",
        "a\u{ff5e}\u{10ffff}z\u{e9}\u{1f30a}\u{3042}",
    ];
    for text in texts {
        let index = Utf16Index::new(text);
        let mut units = 0u32;
        for (byte, c) in text.char_indices() {
            assert_eq!(index.to_utf16(byte), units, "to_utf16({byte}) in {text:?}");
            assert_eq!(index.to_byte(units), byte, "to_byte({units}) in {text:?}");
            // An offset inside a UTF-8 sequence maps to the start of its character.
            for inner in 1..c.len_utf8() {
                assert_eq!(
                    index.to_utf16(byte + inner),
                    units,
                    "inside {c:?} at {byte}+{inner}"
                );
            }
            // An offset between the two halves of a surrogate pair maps to the start of the pair.
            if c.len_utf16() == 2 {
                assert_eq!(index.to_byte(units + 1), byte, "mid pair of {c:?}");
            }
            units += c.len_utf16() as u32;
        }
        assert_eq!(index.to_utf16(text.len()), units, "end of {text:?}");
        assert_eq!(index.to_byte(units), text.len(), "end of {text:?}");
        assert_eq!(utf16_len(text), units, "utf16_len of {text:?}");
        assert_eq!(utf16_len(text) as usize, text.encode_utf16().count());
        // Past the end clamps.
        assert_eq!(index.to_byte(units + 5), text.len());
        assert_eq!(index.to_utf16(text.len() + 5), units);
    }
}

fn unhex(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
        .collect()
}

// TS: packages/core/test/parity/text.test.ts "ECMAScript white space and TextDecoder matches /\\s/u, trim() and TextDecoder"
#[test]
fn decode_utf8_matches_text_decoder() {
    let doc = load("regex/js-space.json");
    for c in doc.get("decoder").arr() {
        let hex = c.get("hex").str();
        assert_eq!(
            decode_utf8(&unhex(hex)),
            c.get("expected").str(),
            "bytes {hex}"
        );
    }
}

// TS: packages/core/test/parity/text.test.ts "ECMAScript white space and TextDecoder matches /\\s/u, trim() and TextDecoder"
#[test]
fn js_space_and_trim_match_typescript() {
    let doc = load("regex/js-space.json");
    let space: Vec<u32> = doc
        .get("space")
        .arr()
        .iter()
        .map(|n| n.num() as u32)
        .collect();
    // Every code point: the helper, and the regex class, agree with the recorded set.
    let class = Regex::new(&format!("^{JS_SPACE_CLASS}$")).expect("class compiles");
    let mut buf = [0u8; 4];
    for cp in 0..=0x10FFFFu32 {
        let Some(c) = char::from_u32(cp) else {
            continue;
        };
        let expected = space.contains(&cp);
        assert_eq!(is_js_space(c), expected, "is_js_space(U+{cp:04X})");
        assert_eq!(
            class.is_match(c.encode_utf8(&mut buf)),
            expected,
            "class on U+{cp:04X}"
        );
    }
    for c in doc.get("cases").arr() {
        let cp = c.get("cp").num() as u32;
        let ch = char::from_u32(cp).expect("scalar");
        assert_eq!(is_js_space(ch), c.get("space").bool(), "case U+{cp:04X}");
        let wrapped = format!("{ch}x{ch}");
        assert_eq!(
            js_trim(&wrapped) == "x",
            c.get("trims").bool(),
            "trim around U+{cp:04X}"
        );
    }
    for t in doc.get("trim").arr() {
        let input = t.get("input").str();
        assert_eq!(
            js_trim(input),
            t.get("expected").str(),
            "js_trim({input:?})"
        );
    }
}
