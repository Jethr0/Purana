// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(
    clippy::disallowed_methods,
    clippy::print_stderr,
    clippy::panic,
    clippy::expect_used
)]
//! Parity of the link-resolution regexes (the `.md` strip and the two extension tests) with the
//! TypeScript core. The fixture is recorded by `packages/core/test/parity/regex-resolve.test.ts`.

#[path = "support/fixtures.rs"]
mod fixtures;

use purana_core::links::resolve::{
    CatalogEntry, Resolution, build_link_catalog, link_keys, link_target_key, path_suffix_keys,
    resolve_link,
};
use purana_core::markdown::parse::LinkKind;

/// A minimal JSON reader for the fixture file: objects, arrays and strings.
#[derive(Debug, Clone)]
enum J {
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
            _ => J::Str(self.string()),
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

fn expected_resolution(parts: &[String]) -> Resolution {
    match parts.first().map(String::as_str) {
        Some("resolved") => Resolution::Resolved {
            id: parts[1].clone(),
        },
        Some("resolved-asset") => Resolution::ResolvedAsset {
            path: parts[1].clone(),
        },
        Some("unresolved") => Resolution::Unresolved,
        Some("ambiguous") => Resolution::Ambiguous {
            candidates: parts[1..].to_vec(),
        },
        other => panic!("unknown status {other:?}"),
    }
}

// TS: packages/core/test/parity/regex-resolve.test.ts "records and checks resolve.json"
#[test]
fn resolve_regexes_match_typescript() {
    let text = fixtures::read_fixture_text("regex/resolve.json");
    let doc = Reader {
        chars: text.chars().peekable(),
    }
    .value();

    let entries: Vec<CatalogEntry> = doc
        .get("entries")
        .arr()
        .iter()
        .map(|e| CatalogEntry {
            id: e.get("id").str().to_string(),
            path: e.get("path").str().to_string(),
            title: e.get("title").str().to_string(),
            aliases: e.get("aliases").strs(),
        })
        .collect();
    let assets = doc.get("assets").strs();
    let cat = build_link_catalog(&entries, &assets);

    for (i, e) in entries.iter().enumerate() {
        assert_eq!(
            link_keys(e),
            doc.get("link_keys").arr()[i].strs(),
            "link_keys of {}",
            e.path
        );
        assert_eq!(
            path_suffix_keys(&e.path),
            doc.get("suffix_keys").arr()[i].strs(),
            "path_suffix_keys of {}",
            e.path
        );
    }

    let cases = doc.get("cases").arr();
    assert!(cases.len() > 300, "fixture too small: {}", cases.len());
    for case in cases {
        let kind = match case.get("kind").str() {
            "wikilink" => LinkKind::Wikilink,
            "embed" => LinkKind::Embed,
            "mdlink" => LinkKind::Mdlink,
            other => panic!("unknown kind {other}"),
        };
        let target = case.get("target").str();
        let from = case.get("from").str();
        let row = format!("{kind:?} {target:?} from {from:?}");
        assert_eq!(
            link_target_key(kind, target, from),
            case.get("key").str(),
            "key of {row}"
        );
        let result = case.get("result");
        let status = result.get("status").str().to_string();
        let mut parts = vec![status.clone()];
        match status.as_str() {
            "resolved" => parts.push(result.get("id").str().to_string()),
            "resolved-asset" => parts.push(result.get("path").str().to_string()),
            "ambiguous" => parts.extend(result.get("candidates").strs()),
            _ => {}
        }
        assert_eq!(
            resolve_link(kind, target, from, &cat),
            expected_resolution(&parts),
            "resolution of {row}"
        );
    }
}
