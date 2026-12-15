// SPDX-License-Identifier: AGPL-3.0-or-later
//! JSON values with JavaScript property order, the shape of frontmatter and field data.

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
