// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(dead_code)]
//! Paths and readers for the shared parity fixtures under `fixtures/parity/`.
#![allow(clippy::disallowed_methods, clippy::panic)]

use std::path::PathBuf;

/// The absolute path of `rel` under `fixtures/parity/`.
pub fn fixture_path(rel: &str) -> PathBuf {
    let mut path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    path.push("..");
    path.push("..");
    path.push("fixtures");
    path.push("parity");
    path.push(rel);
    path
}

pub fn read_fixture(rel: &str) -> Vec<u8> {
    let path = fixture_path(rel);
    std::fs::read(&path).unwrap_or_else(|e| panic!("cannot read fixture {}: {e}", path.display()))
}

pub fn read_fixture_text(rel: &str) -> String {
    String::from_utf8(read_fixture(rel))
        .unwrap_or_else(|e| panic!("fixture {rel} is not UTF-8: {e}"))
}
