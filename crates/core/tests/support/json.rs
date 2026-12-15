// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(dead_code)]
#![allow(clippy::disallowed_methods, clippy::panic, clippy::expect_used)]
//! A minimal JSON reader for the parity fixture files: objects, arrays and strings.

/// A minimal JSON reader for the fixture file: objects, arrays and strings.
#[derive(Debug, Clone)]
pub enum J {
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    pub fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(pairs) => pairs
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v)
                .unwrap_or_else(|| panic!("missing key {key}")),
            other => panic!("not an object: {other:?}"),
        }
    }
    pub fn arr(&self) -> &[J] {
        match self {
            J::Arr(v) => v,
            other => panic!("not an array: {other:?}"),
        }
    }
    pub fn str(&self) -> &str {
        match self {
            J::Str(s) => s,
            other => panic!("not a string: {other:?}"),
        }
    }
    pub fn strs(&self) -> Vec<String> {
        self.arr().iter().map(|j| j.str().to_string()).collect()
    }
}

pub struct Reader<'a> {
    pub chars: std::iter::Peekable<std::str::Chars<'a>>,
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
    pub fn value(&mut self) -> J {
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
