// SPDX-License-Identifier: AGPL-3.0-or-later
//! UTF-16 order, offsets, case folding and decoding helpers.
//!
//! JavaScript strings are UTF-16: they sort, measure and trim by code unit. Core works on UTF-8
//! `str`, so every place where the two differ goes through this module (spec D-16 item 8).

use std::cmp::Ordering;
use unicode_normalization::UnicodeNormalization;

/// A `regex` character class that matches exactly one ECMAScript `WhiteSpace` or `LineTerminator`
/// character (what `\s` and `String.prototype.trim` use): TAB, LF, VT, FF, CR, SPACE, NBSP,
/// U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. U+0085, U+180E and
/// U+200B are not included. It uses `\x20` rather than a literal space so it stays correct under
/// the `x` flag, and it must sit outside any `(?-u:...)` or `(?i-u:...)` group (it needs Unicode).
pub const JS_SPACE_CLASS: &str =
    r"[\x09-\x0D\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

/// The first UTF-16 code unit of `c`.
fn first_unit(c: char) -> u32 {
    let cp = c as u32;
    if cp >= 0x1_0000 {
        0xD800 + ((cp - 0x1_0000) >> 10)
    } else {
        cp
    }
}

/// Compares two strings by UTF-16 code unit, the order of JavaScript's `<` and default `sort()`.
/// It differs from `str` order only for characters outside the Basic Multilingual Plane.
pub fn utf16_cmp(a: &str, b: &str) -> Ordering {
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            // Same first unit means two astral characters with the same high surrogate; their
            // low surrogates then order like the code points.
            return first_unit(x).cmp(&first_unit(y)).then(x.cmp(&y));
        }
    }
    // One string is a prefix of the other, so byte length orders them.
    a.len().cmp(&b.len())
}

/// A string that orders by [`utf16_cmp`], for collections that must iterate in JavaScript order.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Utf16Key(pub String);

impl Ord for Utf16Key {
    fn cmp(&self, other: &Self) -> Ordering {
        utf16_cmp(&self.0, &other.0)
    }
}

impl PartialOrd for Utf16Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// JavaScript's `s.length`.
pub fn utf16_len(s: &str) -> u32 {
    s.chars().map(|c| c.len_utf16() as u32).sum()
}

/// A non-ASCII character: where it starts in bytes and in UTF-16 units, and its UTF-8 length.
#[derive(Debug, Clone, Copy)]
struct Wide {
    byte: usize,
    unit: u32,
    len8: u8,
}

impl Wide {
    fn len16(self) -> u32 {
        if self.len8 == 4 { 2 } else { 1 }
    }
}

/// Converts between UTF-8 byte offsets and UTF-16 code-unit offsets of one text. Only non-ASCII
/// characters are recorded, so an ASCII-heavy text costs little. An offset inside a UTF-8 sequence
/// or between the halves of a surrogate pair maps to the start of that character, so a result is
/// always a character boundary. Offsets past the end clamp to the end.
#[derive(Debug, Clone)]
pub struct Utf16Index {
    wide: Vec<Wide>,
    bytes: usize,
    units: u32,
}

impl Utf16Index {
    pub fn new(text: &str) -> Self {
        let mut wide = Vec::new();
        let mut units = 0u32;
        for (byte, c) in text.char_indices() {
            if !c.is_ascii() {
                wide.push(Wide {
                    byte,
                    unit: units,
                    len8: c.len_utf8() as u8,
                });
            }
            units += c.len_utf16() as u32;
        }
        Utf16Index {
            wide,
            bytes: text.len(),
            units,
        }
    }

    /// The UTF-16 offset of a byte offset.
    pub fn to_utf16(&self, byte: usize) -> u32 {
        if byte >= self.bytes {
            return self.units;
        }
        let at = self.wide.partition_point(|w| w.byte <= byte);
        let Some(w) = at.checked_sub(1).and_then(|i| self.wide.get(i)) else {
            return byte as u32;
        };
        let end = w.byte + usize::from(w.len8);
        if byte < end {
            w.unit
        } else {
            w.unit + w.len16() + (byte - end) as u32
        }
    }

    /// The byte offset of a UTF-16 offset.
    pub fn to_byte(&self, utf16: u32) -> usize {
        if utf16 >= self.units {
            return self.bytes;
        }
        let at = self.wide.partition_point(|w| w.unit <= utf16);
        let Some(w) = at.checked_sub(1).and_then(|i| self.wide.get(i)) else {
            return utf16 as usize;
        };
        let rest = utf16 - w.unit;
        if rest < w.len16() {
            w.byte
        } else {
            w.byte + usize::from(w.len8) + (rest - w.len16()) as usize
        }
    }
}

/// The key under which names and titles are compared: NFC, then Unicode lowercase. The lowercase
/// mapping is locale-independent and applies the final-sigma rule, as `toLowerCase` does.
pub fn fold_key(s: &str) -> String {
    s.nfc().collect::<String>().to_lowercase()
}

/// Decodes file bytes like `new TextDecoder('utf-8').decode(bytes)`: each maximal invalid subpart
/// becomes U+FFFD and one leading U+FEFF is dropped.
pub fn decode_utf8(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.strip_prefix('\u{feff}').unwrap_or(&text).to_string()
}

/// True for an ECMAScript `WhiteSpace` or `LineTerminator` character. Unlike `char::is_whitespace`
/// it includes U+FEFF and excludes U+0085.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// `String.prototype.trim`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}
