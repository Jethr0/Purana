// SPDX-License-Identifier: AGPL-3.0-or-later
//! JSON values with JavaScript property order, the shape of frontmatter and field data, and the one
//! JSON text writer and parser (spec D-16 item 8). The writer produces exactly what
//! `JSON.stringify` produces; `serde_json` is not used for these columns.

use core_ports::CoreError;

use indexmap::IndexMap;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    Object(Object),
}

/// An object that keeps JavaScript own-property order: canonical array-index keys ("0" to
/// "4294967294") first in ascending numeric order, then the other keys in insertion order.
#[derive(Debug, Clone, Default)]
pub struct Object {
    indices: BTreeMap<u32, (String, Value)>,
    entries: IndexMap<String, Value>,
}

/// The array index a key stands for, if it is canonical (no sign, no leading zero, below 2^32 - 1).
fn array_index(key: &str) -> Option<u32> {
    let bytes = key.as_bytes();
    if bytes.is_empty() || bytes.len() > 10 || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if bytes.len() > 1 && bytes[0] == b'0' {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    if n < u64::from(u32::MAX) {
        u32::try_from(n).ok()
    } else {
        None
    }
}

impl Object {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replacing a key keeps its original position, as JavaScript does.
    pub fn insert(&mut self, key: String, value: Value) {
        match array_index(&key) {
            Some(i) => {
                self.indices.insert(i, (key, value));
            }
            None => {
                self.entries.insert(key, value);
            }
        }
    }

    pub fn get(&self, key: &str) -> Option<&Value> {
        match array_index(key) {
            Some(i) => self.indices.get(&i).map(|(_, v)| v),
            None => self.entries.get(key),
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    pub fn remove(&mut self, key: &str) -> Option<Value> {
        match array_index(key) {
            Some(i) => self.indices.remove(&i).map(|(_, v)| v),
            None => self.entries.shift_remove(key),
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &Value)> {
        let indexed = self.indices.values().map(|(k, v)| (k, v));
        indexed.chain(self.entries.iter())
    }

    pub fn keys(&self) -> impl Iterator<Item = &String> {
        self.iter().map(|(k, _)| k)
    }

    pub fn len(&self) -> usize {
        self.indices.len() + self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.indices.is_empty() && self.entries.is_empty()
    }
}

/// Equal when the same keys hold equal values in the same order.
impl PartialEq for Object {
    fn eq(&self, other: &Self) -> bool {
        self.indices == other.indices
            && self.entries.len() == other.entries.len()
            && self
                .entries
                .iter()
                .zip(other.entries.iter())
                .all(|(a, b)| a == b)
    }
}

/// `Number.prototype.toString()`: shortest round-trip digits, `1e+21` form from 1e21 up and below
/// 1e-6, `-0` as `0`, and `NaN`, `Infinity` and `-Infinity` spelled out.
pub fn number_to_string(n: f64) -> String {
    ryu_js::Buffer::new().format(n).to_string()
}

/// `String(v)`: arrays join their items with `,` (a `null` item is empty), objects are
/// `[object Object]`.
pub fn js_to_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(true) => "true".to_string(),
        Value::Bool(false) => "false".to_string(),
        Value::Number(n) => number_to_string(*n),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_to_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// Exactly `JSON.stringify(v)`. Non-finite numbers are `null` and `-0` is `0`.
pub fn to_string(v: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, v, "", 0);
    out
}

/// Exactly `JSON.stringify(v, null, indent)`; JavaScript caps the indent at 10 spaces.
pub fn to_string_pretty(v: &Value, indent: usize) -> String {
    let gap = " ".repeat(indent.min(10));
    let mut out = String::new();
    write_value(&mut out, v, &gap, 0);
    out
}

fn write_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn newline(out: &mut String, gap: &str, depth: usize) {
    if !gap.is_empty() {
        out.push('\n');
        for _ in 0..depth {
            out.push_str(gap);
        }
    }
}

fn write_value(out: &mut String, v: &Value, gap: &str, depth: usize) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(n) if n.is_finite() => out.push_str(&number_to_string(*n)),
        Value::Number(_) => out.push_str("null"),
        Value::String(s) => write_string(out, s),
        Value::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, gap, depth + 1);
                write_value(out, item, gap, depth + 1);
            }
            newline(out, gap, depth);
            out.push(']');
        }
        Value::Object(obj) => {
            if obj.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (i, (key, item)) in obj.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(out, gap, depth + 1);
                write_string(out, key);
                out.push(':');
                if !gap.is_empty() {
                    out.push(' ');
                }
                write_value(out, item, gap, depth + 1);
            }
            newline(out, gap, depth);
            out.push('}');
        }
    }
}

/// Deeper nesting than this is refused instead of overflowing the stack.
const MAX_DEPTH: usize = 512;

/// Strict JSON text (no comments, no trailing commas, no BOM) into a `Value`. Numbers are
/// `f64`, objects keep JavaScript own-property order, a repeated key keeps its first position
/// and its last value, and a lone surrogate escape becomes U+FFFD because a Rust `String`
/// cannot hold one (a recorded difference, D-16 item 8).
pub fn parse(text: &str) -> Result<Value, CoreError> {
    let mut p = Parser {
        src: text.as_bytes(),
        text,
        pos: 0,
    };
    p.skip_ws();
    let v = p.value(0)?;
    p.skip_ws();
    if p.pos < p.src.len() {
        return Err(p.fail("unexpected data after the value"));
    }
    Ok(v)
}

struct Parser<'a> {
    src: &'a [u8],
    text: &'a str,
    pos: usize,
}

impl Parser<'_> {
    fn fail(&self, what: &str) -> CoreError {
        CoreError::Io {
            detail: format!("invalid JSON at byte {}: {what}", self.pos),
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn eat(&mut self, byte: u8) -> bool {
        if self.peek() == Some(byte) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn word(&mut self, word: &str, value: Value) -> Result<Value, CoreError> {
        if self.src[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Ok(value)
        } else {
            Err(self.fail("unknown literal"))
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, CoreError> {
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => Ok(Value::String(self.string()?)),
            Some(b't') => self.word("true", Value::Bool(true)),
            Some(b'f') => self.word("false", Value::Bool(false)),
            Some(b'n') => self.word("null", Value::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => Err(self.fail("unexpected character")),
            None => Err(self.fail("unexpected end of text")),
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, CoreError> {
        if depth >= MAX_DEPTH {
            return Err(self.fail("nesting is too deep"));
        }
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.eat(b']') {
            return Ok(Value::Array(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value(depth + 1)?);
            self.skip_ws();
            if self.eat(b',') {
                continue;
            }
            if self.eat(b']') {
                return Ok(Value::Array(items));
            }
            return Err(self.fail("expected , or ]"));
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, CoreError> {
        if depth >= MAX_DEPTH {
            return Err(self.fail("nesting is too deep"));
        }
        self.pos += 1;
        let mut obj = Object::new();
        self.skip_ws();
        if self.eat(b'}') {
            return Ok(Value::Object(obj));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.fail("expected a string key"));
            }
            let key = self.string()?;
            self.skip_ws();
            if !self.eat(b':') {
                return Err(self.fail("expected :"));
            }
            self.skip_ws();
            let item = self.value(depth + 1)?;
            obj.insert(key, item);
            self.skip_ws();
            if self.eat(b',') {
                continue;
            }
            if self.eat(b'}') {
                return Ok(Value::Object(obj));
            }
            return Err(self.fail("expected , or }"));
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.pos;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        self.pos - start
    }

    fn number(&mut self) -> Result<Value, CoreError> {
        let start = self.pos;
        self.eat(b'-');
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => return Err(self.fail("expected a digit")),
        }
        if self.eat(b'.') && self.digits() == 0 {
            return Err(self.fail("expected a digit after the point"));
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if self.digits() == 0 {
                return Err(self.fail("expected a digit in the exponent"));
            }
        }
        self.text[start..self.pos]
            .parse::<f64>()
            .map(Value::Number)
            .map_err(|_| self.fail("bad number"))
    }

    fn hex4(&mut self) -> Result<u32, CoreError> {
        let digits = self
            .src
            .get(self.pos..self.pos + 4)
            .ok_or_else(|| self.fail("short \\u escape"))?;
        let mut n = 0;
        for &d in digits {
            let v = char::from(d)
                .to_digit(16)
                .ok_or_else(|| self.fail("bad \\u escape"))?;
            n = n * 16 + v;
        }
        self.pos += 4;
        Ok(n)
    }

    fn string(&mut self) -> Result<String, CoreError> {
        self.pos += 1;
        let mut out = String::new();
        loop {
            let run = self.pos;
            while let Some(b) = self.peek() {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.pos += 1;
            }
            out.push_str(&self.text[run..self.pos]);
            match self.peek() {
                None => return Err(self.fail("unterminated string")),
                Some(b'"') => {
                    self.pos += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.pos += 1;
                    let Some(esc) = self.peek() else {
                        return Err(self.fail("unterminated escape"));
                    };
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let unit = self.hex4()?;
                            out.push(self.code_point(unit)?);
                        }
                        _ => return Err(self.fail("bad escape")),
                    }
                }
                Some(_) => return Err(self.fail("control character in string")),
            }
        }
    }

    /// A UTF-16 unit from a `\u` escape. A high surrogate followed by a `\u` low surrogate makes
    /// one character; any other surrogate becomes U+FFFD.
    fn code_point(&mut self, unit: u32) -> Result<char, CoreError> {
        if (0xd800..0xdc00).contains(&unit) && self.src[self.pos..].starts_with(b"\\u") {
            let save = self.pos;
            self.pos += 2;
            let low = self.hex4()?;
            if (0xdc00..0xe000).contains(&low) {
                let c = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                return Ok(char::from_u32(c).unwrap_or('\u{fffd}'));
            }
            self.pos = save;
        }
        Ok(char::from_u32(unit).unwrap_or('\u{fffd}'))
    }
}
