// SPDX-License-Identifier: AGPL-3.0-or-later
//! Case modes and seeds of the in-memory file store.
#![cfg(feature = "memory")]

use core_ports::FileStore;
use core_ports::memory::MemoryFileStore;

fn seeded(files: &[(&str, &str)]) -> MemoryFileStore {
    MemoryFileStore::with_files(
        files
            .iter()
            .map(|(p, c)| (p.to_string(), c.as_bytes().to_vec())),
    )
}

fn sorted_paths(s: &MemoryFileStore) -> Vec<String> {
    let mut out: Vec<String> = s
        .list("")
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.path)
        .collect();
    out.sort();
    out
}

// TS: packages/core/test/memory-file-store.test.ts "one file per case-folded name; writing another case replaces it"
#[test]
fn one_file_per_case_folded_name_writing_another_case_replaces_it() {
    let s = seeded(&[("a/Note.md", "one")]).case_insensitive();
    assert!(s.write_atomic("a/NOTE.md", b"two").is_ok());
    assert_eq!(sorted_paths(&s), ["a/NOTE.md"]);
    assert_eq!(s.read("a/NOTE.md").ok(), Some(b"two".to_vec()));
    assert_eq!(s.stat("a/Note.md").ok(), Some(None));
}

// TS: packages/core/test/memory-file-store.test.ts "rename and remove find a file by any case, like the OS"
#[test]
fn rename_and_remove_find_a_file_by_any_case_like_the_os() {
    let s = seeded(&[("x.md", "x"), ("y.md", "y")]).case_insensitive();
    assert!(s.rename("X.md", "z.md").is_ok());
    assert!(s.remove("Y.MD").is_ok());
    assert_eq!(sorted_paths(&s), ["z.md"]);
}

// TS: packages/core/test/memory-file-store.test.ts "the default mode is case-sensitive"
#[test]
fn the_default_mode_is_case_sensitive() {
    let s = seeded(&[("x.md", "x")]);
    assert!(s.write_atomic("X.md", b"X").is_ok());
    assert_eq!(sorted_paths(&s), ["X.md", "x.md"]);
}

#[test]
fn read_and_stat_are_case_exact_in_both_modes() {
    for s in [
        seeded(&[("a.md", "a")]),
        seeded(&[("a.md", "a")]).case_insensitive(),
    ] {
        assert!(s.read("A.md").err().is_some_and(|e| e.is_not_found()));
        assert_eq!(s.stat("A.md").ok(), Some(None));
        assert!(s.stat("a.md").ok().flatten().is_some());
    }
}

// TS: packages/core/test/memory-file-store.test.ts "copies Uint8Array seed values instead of aliasing them"
#[test]
fn copies_uint8array_seed_values_instead_of_aliasing_them() {
    let mut seed = b"abc".to_vec();
    let s = MemoryFileStore::with_files([("a.bin".to_string(), seed.clone())]);
    seed[0] = 0x7a;
    let mut got = s.read("a.bin").unwrap_or_default();
    assert_eq!(got, b"abc");
    got[0] = 0x7a;
    assert_eq!(s.read("a.bin").ok(), Some(b"abc".to_vec()));
}
