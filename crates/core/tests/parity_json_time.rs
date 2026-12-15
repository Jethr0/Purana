// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(clippy::disallowed_methods, clippy::panic)]
//! Parity of the JSON text writer and parser and of the ISO time format with the TypeScript core
//! (D-16 item 8). The fixtures are recorded by `packages/core/test/parity/json-time.test.ts`.

#[path = "support/fixtures.rs"]
mod fixtures;

use core_ports::CoreError;
use purana_core::json_text::{
    self, Object, Value, js_to_string, number_to_string, parse, to_string, to_string_pretty,
};
use purana_core::time::iso_string;

/// Turns the fixtures' `{ "$number": "NaN" }` markers into the numbers they stand for.
fn revive(v: Value) -> Value {
    match v {
        Value::Array(items) => Value::Array(items.into_iter().map(revive).collect()),
        Value::Object(obj) => {
            if let (1, Some(Value::String(s))) = (obj.len(), obj.get("$number")) {
                return Value::Number(match s.as_str() {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    other => panic!("unknown $number marker {other}"),
                });
            }
            let mut out = Object::new();
            for (k, v) in obj.iter() {
                out.insert(k.clone(), revive(v.clone()));
            }
            Value::Object(out)
        }
        other => other,
    }
}

fn read_json(rel: &str) -> Value {
    parse(&fixtures::read_fixture_text(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
    match v {
        Value::Object(o) => o.get(key).unwrap_or_else(|| panic!("missing key {key}")),
        other => panic!("not an object: {other:?}"),
    }
}

fn text(v: &Value) -> &str {
    match v {
        Value::String(s) => s,
        other => panic!("not a string: {other:?}"),
    }
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Array(a) => a,
        other => panic!("not an array: {other:?}"),
    }
}

fn number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        other => panic!("not a number: {other:?}"),
    }
}

struct Case {
    name: String,
    input: Value,
    /// What Rust writes where the two cores are allowed to differ.
    rust_json: Option<String>,
}

fn cases() -> Vec<Case> {
    let doc = read_json("json-text/values.json");
    items(field(&doc, "cases"))
        .iter()
        .map(|c| Case {
            name: text(field(c, "name")).to_string(),
            input: revive(field(c, "input").clone()),
            rust_json: match c {
                Value::Object(o) => o
                    .get("known_difference")
                    .map(|k| text(field(k, "rust")).to_string()),
                _ => None,
            },
        })
        .collect()
}

/// The lines of `expected.jsonl`: (name, JSON.stringify text, String(value)).
fn expected_lines() -> Vec<(String, String, String)> {
    fixtures::read_fixture_text("json-text/expected.jsonl")
        .split('\n')
        .filter(|l| !l.is_empty())
        .map(|l| {
            let v = parse(l).unwrap_or_else(|e| panic!("expected.jsonl: {e}"));
            (
                text(field(&v, "name")).to_string(),
                text(field(&v, "json")).to_string(),
                text(field(&v, "string")).to_string(),
            )
        })
        .collect()
}

// TS: packages/core/test/parity/json-time.test.ts "writes values like JSON.stringify and String"
#[test]
fn writes_values_like_json_stringify() {
    let expected = expected_lines();
    let cases = cases();
    assert_eq!(expected.len(), cases.len());
    for (case, (name, json, string)) in cases.iter().zip(&expected) {
        assert_eq!(&case.name, name);
        let want = case.rust_json.as_deref().unwrap_or(json);
        assert_eq!(to_string(&case.input), want, "to_string for {name}");
        assert_eq!(
            js_to_string(&case.input),
            *string,
            "js_to_string for {name}"
        );
    }
}

// TS: packages/core/test/parity/json-time.test.ts "formats numbers like Number.prototype.toString"
#[test]
fn formats_numbers_like_number_to_string() {
    let doc = read_json("json-text/numbers.json");
    let rows = items(&doc);
    assert_eq!(rows.len(), 2000);
    for row in rows {
        let bits = u64::from_str_radix(text(field(row, "bits")), 16).unwrap();
        let x = f64::from_bits(bits);
        assert_eq!(
            number_to_string(x),
            text(field(row, "text")),
            "number {:#018x}",
            bits
        );
    }
}

// TS: packages/core/test/parity/json-time.test.ts "writes pretty text like JSON.stringify with an indent"
#[test]
fn pretty_matches_json_stringify_indent_2() {
    let cases = cases();
    let doc = read_json("json-text/pretty.json");
    let mut seen_indent_2 = 0;
    for row in items(&doc) {
        let name = text(field(row, "name"));
        let indent = number(field(row, "indent")) as usize;
        let case = cases.iter().find(|c| c.name == name).unwrap();
        let mut want = text(field(row, "text")).to_string();
        if case.rust_json.is_some() {
            want = want.replace("\\ud800", "\u{fffd}");
        }
        assert_eq!(
            to_string_pretty(&case.input, indent),
            want,
            "{name} at indent {indent}"
        );
        if indent == 2 {
            seen_indent_2 += 1;
        }
    }
    assert_eq!(seen_indent_2, cases.len());
}

// TS: packages/core/test/parity/json-time.test.ts "writes values like JSON.stringify and String"
#[test]
fn parse_round_trips_written_text() {
    let cases = cases();
    for (case, (name, json, _)) in cases.iter().zip(expected_lines()) {
        let want = case.rust_json.clone().unwrap_or(json);
        let parsed = parse(&want).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(to_string(&parsed), want, "round trip of {name}");
    }
}

// TS: packages/core/test/parity/json-time.test.ts "lists keys in JavaScript own-property order"
#[test]
fn parse_keeps_javascript_key_order() {
    let doc = read_json("json-text/values.json");
    for c in items(field(&doc, "key_order")) {
        let parsed = parse(text(field(c, "text"))).unwrap();
        let Value::Object(o) = parsed else {
            panic!("not an object")
        };
        let keys: Vec<&str> = o.keys().map(String::as_str).collect();
        let want: Vec<&str> = items(field(c, "keys")).iter().map(text).collect();
        assert_eq!(keys, want, "{}", text(field(c, "text")));
    }
}

#[test]
fn parse_is_strict_json() {
    for bad in [
        "",
        " ",
        "{",
        "}",
        "[",
        "[1,]",
        "[,1]",
        "{\"a\":1,}",
        "{a:1}",
        "{'a':1}",
        "01",
        "+1",
        ".5",
        "1.",
        "1e",
        "-",
        "--1",
        "0x10",
        "NaN",
        "Infinity",
        "nul",
        "tru",
        "'a'",
        "\"a",
        "\"\t\"",
        "\"\n\"",
        "\"\\x\"",
        "\"\\u12\"",
        "\"\\u12g4\"",
        "[1] x",
        "{} {}",
        "\u{feff}1",
        "[1 2]",
        "{\"a\" 1}",
        "{\"a\":}",
        "\"\\ud800\\u0041\"x",
    ] {
        assert!(parse(bad).is_err(), "should refuse {bad:?}");
    }
    assert_eq!(
        parse(" \t\r\n[ 1 , {\"a\" : null} ]\n").unwrap(),
        Value::Array(vec![Value::Number(1.0), {
            let mut o = Object::new();
            o.insert("a".to_string(), Value::Null);
            Value::Object(o)
        }])
    );
    assert_eq!(
        parse("\"\\ud83c\\udf0a \\/ \\u00e9\"").unwrap(),
        Value::String("\u{1f30a} / \u{e9}".to_string())
    );
    assert_eq!(parse("1e999").map(|v| number(&v)).unwrap(), f64::INFINITY);
    assert!(number(&parse("-0").unwrap()).is_sign_negative());
}

#[test]
fn parse_refuses_runaway_nesting() {
    let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    assert!(parse(&deep).is_err());
}

// TS: packages/core/test/parity/json-time.test.ts "writes values like JSON.stringify and String"
#[test]
fn lone_surrogate_case_is_a_recorded_difference() {
    let case = cases()
        .into_iter()
        .find(|c| c.name == "lone_surrogate")
        .unwrap();
    assert_eq!(
        case.input,
        Value::String("a\u{fffd}b".to_string()),
        "the reader turns a lone surrogate into U+FFFD"
    );
    assert_eq!(to_string(&case.input), "\"a\u{fffd}b\"");
    assert_eq!(case.rust_json.as_deref(), Some("\"a\u{fffd}b\""));
    // The TypeScript side of the same row writes the escape.
    let (_, ts_json, _) = expected_lines()
        .into_iter()
        .find(|(n, _, _)| n == "lone_surrogate")
        .unwrap();
    assert_eq!(ts_json, "\"a\\ud800b\"");
    // The escape in JSON text read by Rust gives the same replacement.
    assert_eq!(
        parse(&ts_json).unwrap(),
        Value::String("a\u{fffd}b".to_string())
    );
}

fn time_cases() -> Vec<(i64, String)> {
    let doc = read_json("time/cases.json");
    items(&doc)
        .iter()
        .map(|c| {
            (
                number(field(c, "ms")) as i64,
                text(field(c, "iso")).to_string(),
            )
        })
        .collect()
}

// TS: packages/core/test/parity/json-time.test.ts "formats like toISOString and throws beyond the range"
#[test]
fn iso_string_matches_to_iso_string() {
    let mut checked = 0;
    for (ms, iso) in time_cases() {
        if iso == "throws" {
            continue;
        }
        assert_eq!(iso_string(ms).unwrap(), iso, "ms {ms}");
        checked += 1;
    }
    assert!(checked > 20);
}

// TS: packages/core/test/parity/json-time.test.ts "formats like toISOString and throws beyond the range"
#[test]
fn iso_string_refuses_out_of_range() {
    let mut refused = 0;
    for (ms, iso) in time_cases() {
        if iso == "throws" {
            assert!(
                matches!(iso_string(ms), Err(CoreError::Io { .. })),
                "ms {ms} should be refused"
            );
            refused += 1;
        }
    }
    assert!(refused >= 2);
    for ms in [
        i64::MIN,
        i64::MAX,
        8_640_000_000_000_001,
        -8_640_000_000_000_001,
    ] {
        assert!(
            matches!(iso_string(ms), Err(CoreError::Io { .. })),
            "ms {ms}"
        );
    }
}

#[test]
fn json_text_module_exposes_the_writer_and_reader() {
    // The module path itself is part of the contract (D-16 item 8, the one writer).
    let v = json_text::parse("[1,\"a\"]").unwrap();
    assert_eq!(json_text::to_string(&v), "[1,\"a\"]");
}
