// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(clippy::disallowed_methods, clippy::panic, clippy::expect_used)]
//! Translation of `packages/core/test/regions.test.ts`, plus the marker-regex parity check against
//! `fixtures/parity/regex/markers.json` (recorded by `packages/core/test/parity/regex-markers.test.ts`).

#[path = "support/fixtures.rs"]
mod fixtures;

use indexmap::{IndexMap, IndexSet};
use purana_core::problems::{ProblemCode, Severity};
use purana_core::text::Utf16Index;
use purana_core::visibility::audience::{Audience, ViewerRegistry};
use purana_core::visibility::regions::{Region, RegionProblem, parse_visibility_regions};

fn set(xs: &[&str]) -> IndexSet<String> {
    xs.iter().map(|s| (*s).to_string()).collect()
}

fn reg() -> ViewerRegistry {
    let mut groups = IndexMap::new();
    groups.insert("party".to_string(), set(&["ana", "bo"]));
    ViewerRegistry {
        players: set(&["ana", "bo", "cy"]),
        groups,
    }
}

fn aud(xs: &[&str]) -> Audience {
    Audience::from_ids(xs.iter().copied())
}

fn everyone() -> Audience {
    aud(&["ana", "bo", "cy", "public"])
}

const EVERYONE_LIST: [&str; 4] = ["ana", "bo", "cy", "public"];

const SPEC_BODY: &str = "The harbourmaster greets everyone warmly.\n\n%% purana:visible party %%\nShe is secretly paying the smugglers.\n\n%% purana:visible dm %%\nThe smugglers are her brothers.\n%% /purana:visible %%\n\n%% /purana:visible %%\n";

fn parse(body: &str) -> (Vec<Region>, Vec<RegionProblem>) {
    parse_visibility_regions(body, &everyone(), &reg())
}

fn parse_for(body: &str, entry: &Audience) -> (Vec<Region>, Vec<RegionProblem>) {
    parse_visibility_regions(body, entry, &reg())
}

fn aud_at(regions: &[Region], body: &str, needle: &str) -> Vec<String> {
    let i = body.find(needle).unwrap_or_else(|| panic!("no {needle:?}"));
    let r = regions
        .iter()
        .find(|r| r.start <= i && i < r.end)
        .unwrap_or_else(|| panic!("no region at {needle:?}"));
    let mut v: Vec<String> = r.audience.iter().cloned().collect();
    v.sort();
    v
}

fn codes(problems: &[RegionProblem]) -> Vec<ProblemCode> {
    problems.iter().map(|p| p.code).collect()
}

/// Regions are contiguous, ordered and non-empty; returns (first start, last end).
fn coverage(regions: &[Region], body: &str) -> (usize, usize) {
    let index = Utf16Index::new(body);
    let mut pos = 0;
    for (i, r) in regions.iter().enumerate() {
        assert_eq!(r.ord as usize, i);
        assert_eq!(r.start, pos);
        assert!(r.end > r.start);
        assert_eq!(r.start16, index.to_utf16(r.start));
        assert_eq!(r.end16, index.to_utf16(r.end));
        pos = r.end;
    }
    (regions.first().map_or(0, |r| r.start), pos)
}

// TS: regions.test.ts "applies nested markers by intersection"
#[test]
fn applies_nested_markers_by_intersection() {
    let (regions, problems) = parse(SPEC_BODY);
    assert!(problems.is_empty());
    assert_eq!(
        aud_at(&regions, SPEC_BODY, "greets everyone"),
        EVERYONE_LIST
    );
    assert_eq!(
        aud_at(&regions, SPEC_BODY, "secretly paying"),
        ["ana", "bo"]
    );
    assert!(aud_at(&regions, SPEC_BODY, "her brothers").is_empty());
    assert_eq!(regions.iter().filter(|r| r.is_marker).count(), 4);
    assert!(
        regions
            .iter()
            .filter(|r| r.is_marker)
            .all(|r| r.audience.is_empty())
    );
    assert_eq!(coverage(&regions, SPEC_BODY), (0, SPEC_BODY.len()));
}

// TS: regions.test.ts "empty body gives no regions"
#[test]
fn empty_body_gives_no_regions() {
    let (regions, problems) = parse("");
    assert!(regions.is_empty());
    assert!(problems.is_empty());
}

// TS: regions.test.ts "block cannot widen the entry"
#[test]
fn block_cannot_widen_the_entry() {
    let body = "%% purana:visible everyone %%\nx\n%% /purana:visible %%\n";
    let (regions, _) = parse_for(body, &aud(&["ana"]));
    assert_eq!(aud_at(&regions, body, "x"), ["ana"]);
}

// TS: regions.test.ts "malformed marker makes the rest DM-only"
#[test]
fn malformed_marker_makes_the_rest_dm_only() {
    let body = "a\n%% purana:visble party %%\nb\n";
    let (regions, problems) = parse(body);
    assert_eq!(aud_at(&regions, body, "a"), EVERYONE_LIST);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert!(aud_at(&regions, body, "visble").is_empty());
    assert_eq!(coverage(&regions, body), (0, body.len()));
    assert_eq!(problems.len(), 1);
    assert_eq!(problems[0].code, ProblemCode::VisibilityMalformedMarker);
    assert_eq!(problems[0].severity, Severity::Error);
    assert_eq!(problems[0].start, 2);
}

// TS: regions.test.ts "unclosed open makes everything from it DM-only"
#[test]
fn unclosed_open_makes_everything_from_it_dm_only() {
    let body = "a\n%% purana:visible party %%\nb\n";
    let (regions, problems) = parse(body);
    assert_eq!(aud_at(&regions, body, "a"), EVERYONE_LIST);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert_eq!(coverage(&regions, body), (0, body.len()));
    assert_eq!(problems[0].code, ProblemCode::VisibilityUnclosedMarker);
    assert_eq!(problems[0].severity, Severity::Error);
}

// TS: regions.test.ts "unclosed outer block hides from the outermost open, even past closed inner blocks"
#[test]
fn unclosed_outer_block_hides_from_the_outermost_open() {
    let body = "a\n%% purana:visible party %%\nb\n%% purana:visible dm %%\nc\n%% /purana:visible %%\ntail\n";
    let (regions, problems) = parse(body);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert!(aud_at(&regions, body, "tail").is_empty());
    assert_eq!(codes(&problems), [ProblemCode::VisibilityUnclosedMarker]);
    assert_eq!(coverage(&regions, body), (0, body.len()));
}

// TS: regions.test.ts "unmatched close makes the rest DM-only"
#[test]
fn unmatched_close_makes_the_rest_dm_only() {
    let body = "a\n%% /purana:visible %%\nb\n";
    let (regions, problems) = parse(body);
    assert_eq!(aud_at(&regions, body, "a"), EVERYONE_LIST);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert_eq!(problems[0].code, ProblemCode::VisibilityUnmatchedClose);
    assert_eq!(problems[0].severity, Severity::Error);
}

// TS: regions.test.ts "unknown id in marker makes only the block DM-only and parsing continues"
#[test]
fn unknown_id_in_marker_makes_only_the_block_dm_only() {
    let body = "a\n%% purana:visible ana, zed %%\nb\n%% purana:visible everyone %%\nc\n%% /purana:visible %%\n%% /purana:visible %%\ntail\n";
    let (regions, problems) = parse(body);
    assert_eq!(aud_at(&regions, body, "a"), EVERYONE_LIST);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert!(aud_at(&regions, body, "c").is_empty());
    assert_eq!(aud_at(&regions, body, "tail"), EVERYONE_LIST);
    assert_eq!(problems.len(), 1);
    assert_eq!(problems[0].code, ProblemCode::VisibilityUnknownId);
    assert_eq!(problems[0].severity, Severity::Error);
    assert_eq!(coverage(&regions, body), (0, body.len()));
}

// TS: regions.test.ts "accepts groups and id lists as values"
#[test]
fn accepts_groups_and_id_lists_as_values() {
    let body = "%% purana:visible party , cy %%\nx\n%% /purana:visible %%\n";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    assert_eq!(aud_at(&regions, body, "x"), ["ana", "bo", "cy"]);
}

// TS: regions.test.ts "malformed value %j fails closed"
#[test]
fn malformed_value_fails_closed() {
    for value in ["dm, ana", "everyone,ana", "ana,", "ana bo", "", "Ana"] {
        let body = format!("a\n%% purana:visible {value} %%\nb\n%% /purana:visible %%\n");
        let (regions, problems) = parse(&body);
        assert!(aud_at(&regions, &body, "b").is_empty(), "value {value:?}");
        assert!(
            codes(&problems).contains(&ProblemCode::VisibilityMalformedMarker),
            "value {value:?}"
        );
    }
}

// TS: regions.test.ts "is case-sensitive in grammar but case-insensitive in detection (fails closed)"
#[test]
fn is_case_sensitive_in_grammar_but_case_insensitive_in_detection() {
    let body = "a\n%% Purana:visible dm %%\nb\n";
    let (regions, problems) = parse(body);
    assert!(aud_at(&regions, body, "b").is_empty());
    assert_eq!(codes(&problems), [ProblemCode::VisibilityMalformedMarker]);
}

// TS: regions.test.ts "applies markers inside fenced code too"
#[test]
fn applies_markers_inside_fenced_code_too() {
    let body = "```\n%% purana:visible dm %%\nx\n%% /purana:visible %%\n```\n";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    assert!(aud_at(&regions, body, "x").is_empty());
}

// TS: regions.test.ts "fence trick cannot leak: %s"
#[test]
fn fence_trick_cannot_leak() {
    let rows = [
        (
            "backtick in info string",
            "```` ``` `x` ``` is inline code ````\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n",
        ),
        (
            "opener with backtick in info",
            "```a`b\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n",
        ),
        (
            "fence ended by list item",
            "- item\n\n  ```\n  code\n- next\n\n%% purana:visible dm %%\nsecret\n%% /purana:visible %%\n",
        ),
        (
            "lone CR line endings",
            "a\r```\r%% purana:visible dm %%\rsecret\r%% /purana:visible %%\r",
        ),
    ];
    for (name, body) in rows {
        let (regions, _) = parse(body);
        assert!(aud_at(&regions, body, "secret").is_empty(), "{name}");
    }
}

// TS: regions.test.ts "lone CR ends a line and is part of the marker region"
#[test]
fn lone_cr_ends_a_line_and_is_part_of_the_marker_region() {
    let body = "a\r%% purana:visible dm %%\rsecret\r%% /purana:visible %%\rtail\r";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    assert_eq!(aud_at(&regions, body, "a"), EVERYONE_LIST);
    assert!(aud_at(&regions, body, "secret").is_empty());
    assert_eq!(aud_at(&regions, body, "tail"), EVERYONE_LIST);
    assert_eq!(
        &body[regions[1].start..regions[1].end],
        "%% purana:visible dm %%\r"
    );
    assert_eq!(coverage(&regions, body), (0, body.len()));
}

// TS: regions.test.ts "warns on likely typos"
#[test]
fn warns_on_likely_typos() {
    let (regions, problems) = parse("%% visible: party %%\n");
    assert_eq!(codes(&problems), [ProblemCode::VisibilityPossibleTypo]);
    assert_eq!(problems[0].severity, Severity::Warning);
    assert_eq!(regions.len(), 1);
    let mut v: Vec<&str> = regions[0].audience.iter().map(String::as_str).collect();
    v.sort_unstable();
    assert_eq!(v, EVERYONE_LIST);
}

// TS: regions.test.ts "lints typos in either order, even inside fences"
#[test]
fn lints_typos_in_either_order_even_inside_fences() {
    assert_eq!(
        codes(&parse("visible %%\n").1),
        [ProblemCode::VisibilityPossibleTypo]
    );
    assert_eq!(
        codes(&parse("```\n%% visible: party %%\n```\n").1),
        [ProblemCode::VisibilityPossibleTypo]
    );
}

// TS: regions.test.ts "quoted marker fails closed"
#[test]
fn quoted_marker_fails_closed() {
    let body = "a\n> %% purana:visible dm %%\nsecret\n";
    let (regions, problems) = parse(body);
    assert!(aud_at(&regions, body, "secret").is_empty());
    assert!(codes(&problems).contains(&ProblemCode::VisibilityMalformedMarker));
}

// TS: regions.test.ts "indented marker in a list item is valid"
#[test]
fn indented_marker_in_a_list_item_is_valid() {
    let body = "- item\n  %% purana:visible dm %%\n  s\n  %% /purana:visible %%\n";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    assert!(aud_at(&regions, body, "s").is_empty());
    assert_eq!(aud_at(&regions, body, "item"), EVERYONE_LIST);
}

// TS: regions.test.ts "marker with trailing text fails closed"
#[test]
fn marker_with_trailing_text_fails_closed() {
    let body = "a\n%% purana:visible dm %% trailing\nb\n";
    let (regions, _) = parse(body);
    assert!(aud_at(&regions, body, "b").is_empty());
}

// TS: regions.test.ts "marker without a final newline works"
#[test]
fn marker_without_a_final_newline_works() {
    let body = "a\n%% purana:visible dm %%\nb\n%% /purana:visible %%";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    assert!(aud_at(&regions, body, "b").is_empty());
    assert_eq!(coverage(&regions, body), (0, body.len()));
}

// TS: regions.test.ts "CRLF bodies behave like LF"
#[test]
fn crlf_bodies_behave_like_lf() {
    let crlf = SPEC_BODY.replace('\n', "\r\n");
    let (regions, problems) = parse(&crlf);
    assert!(problems.is_empty());
    assert_eq!(aud_at(&regions, &crlf, "greets everyone"), EVERYONE_LIST);
    assert_eq!(aud_at(&regions, &crlf, "secretly paying"), ["ana", "bo"]);
    assert!(aud_at(&regions, &crlf, "her brothers").is_empty());
    assert_eq!(coverage(&regions, &crlf), (0, crlf.len()));
    let lf = parse(SPEC_BODY).0;
    let a: Vec<bool> = regions.iter().map(|r| r.is_marker).collect();
    let b: Vec<bool> = lf.iter().map(|r| r.is_marker).collect();
    assert_eq!(a, b);
    let m = regions.iter().find(|r| r.is_marker).expect("marker");
    assert_eq!(&crlf[m.start..m.end], "%% purana:visible party %%\r\n");
}

#[test]
fn offsets_have_utf16_twins() {
    let body = "caf\u{e9} \u{1F30A}\n%% purana:visible dm %%\nx\n%% /purana:visible %%\n";
    let (regions, problems) = parse(body);
    assert!(problems.is_empty());
    coverage(&regions, body);
    let (_, problems) = parse("\u{1F30A}\n%% visible %%\n");
    assert_eq!(problems[0].start, 5);
    assert_eq!(problems[0].start16, 3);
}

// --- marker regex parity ---

#[derive(Debug)]
enum J {
    Bool(bool),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

struct Reader<'a> {
    s: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn ws(&mut self) {
        while matches!(self.s.get(self.at), Some(b' ' | b'\n' | b'\r' | b'\t')) {
            self.at += 1;
        }
    }
    fn eat(&mut self, b: u8) {
        self.ws();
        assert_eq!(self.s.get(self.at), Some(&b), "expected {}", b as char);
        self.at += 1;
    }
    fn word(&mut self, w: &str, v: bool) -> J {
        assert!(self.s[self.at..].starts_with(w.as_bytes()));
        self.at += w.len();
        J::Bool(v)
    }
    fn hex4(&mut self) -> u32 {
        let h = std::str::from_utf8(&self.s[self.at..self.at + 4]).expect("hex");
        self.at += 4;
        u32::from_str_radix(h, 16).expect("hex")
    }
    fn string(&mut self) -> String {
        self.eat(b'"');
        let mut out: Vec<u16> = Vec::new();
        loop {
            let b = self.s[self.at];
            if b == b'"' {
                self.at += 1;
                return String::from_utf16(&out).expect("well-formed");
            }
            if b == b'\\' {
                let e = self.s[self.at + 1];
                self.at += 2;
                match e {
                    b'u' => out.push(self.hex4() as u16),
                    b'n' => out.push(10),
                    b'r' => out.push(13),
                    b't' => out.push(9),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    other => out.push(u16::from(other)),
                }
            } else {
                let rest = std::str::from_utf8(&self.s[self.at..]).expect("utf8");
                let c = rest.chars().next().expect("char");
                self.at += c.len_utf8();
                let mut buf = [0u16; 2];
                out.extend_from_slice(c.encode_utf16(&mut buf));
            }
        }
    }
    fn value(&mut self) -> J {
        self.ws();
        match self.s[self.at] {
            b'"' => J::Str(self.string()),
            b't' => self.word("true", true),
            b'f' => self.word("false", false),
            b'[' => {
                self.at += 1;
                let mut v = Vec::new();
                loop {
                    self.ws();
                    if self.s[self.at] == b']' {
                        self.at += 1;
                        return J::Arr(v);
                    }
                    if !v.is_empty() {
                        self.eat(b',');
                    }
                    v.push(self.value());
                }
            }
            b'{' => {
                self.at += 1;
                let mut v = Vec::new();
                loop {
                    self.ws();
                    if self.s[self.at] == b'}' {
                        self.at += 1;
                        return J::Obj(v);
                    }
                    if !v.is_empty() {
                        self.eat(b',');
                    }
                    let k = self.string();
                    self.eat(b':');
                    v.push((k, self.value()));
                }
            }
            other => panic!("unexpected {}", other as char),
        }
    }
}

impl J {
    fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(p) => &p.iter().find(|(k, _)| k == key).expect("key").1,
            _ => panic!("not an object"),
        }
    }
    fn str(&self) -> &str {
        match self {
            J::Str(s) => s,
            _ => panic!("not a string"),
        }
    }
    fn bool(&self) -> bool {
        match self {
            J::Bool(b) => *b,
            _ => panic!("not a bool"),
        }
    }
}

// The four regexes are private, so each line is run through the parser: the problem it reports
// identifies which regexes matched (candidate+open, candidate+close, candidate only, typo, none).
#[test]
fn marker_regexes_match_typescript() {
    let text = fixtures::read_fixture_text("regex/markers.json");
    let doc = Reader {
        s: text.as_bytes(),
        at: 0,
    }
    .value();
    let J::Arr(lines) = doc.get("lines") else {
        panic!("lines")
    };
    assert!(lines.len() > 50);
    let reg = ViewerRegistry {
        players: set(&["ana"]),
        groups: IndexMap::new(),
    };
    let entry = aud(&["ana", "public"]);
    for line in lines {
        let t = line.get("text").str();
        let expected = if line.get("candidate").bool() {
            if line.get("open").bool() {
                "open"
            } else if line.get("close").bool() {
                "close"
            } else {
                "malformed"
            }
        } else if t.contains("%%") && line.get("visible").bool() {
            "typo"
        } else {
            "none"
        };
        assert_eq!(line.get("class").str(), expected, "fixture row {t:?}");
        let (_, problems) = parse_visibility_regions(t, &entry, &reg);
        let got = match problems.as_slice() {
            [] => "none",
            [p] => match p.code {
                ProblemCode::VisibilityUnclosedMarker => "open",
                ProblemCode::VisibilityUnmatchedClose => "close",
                ProblemCode::VisibilityMalformedMarker => "malformed",
                ProblemCode::VisibilityPossibleTypo => "typo",
                other => panic!("unexpected {other:?} for {t:?}"),
            },
            many => panic!("{} problems for {t:?}", many.len()),
        };
        assert_eq!(got, expected, "line {t:?}");
    }
}
