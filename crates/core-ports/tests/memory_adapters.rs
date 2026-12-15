// SPDX-License-Identifier: AGPL-3.0-or-later
//! The in-memory store, watcher and platform, and the real platform.
#![cfg(feature = "memory")]

use core_ports::memory::{MemoryFileStore, MemoryWatcher, TestPlatform};
use core_ports::{CoreError, FileStore, FsEvent, OsPlatform, Platform, Watcher};
use std::sync::{Arc, Mutex};

fn both() -> Vec<(&'static str, Box<dyn Platform>)> {
    vec![
        ("TestPlatform", Box::new(TestPlatform::new(1, 0))),
        ("OsPlatform", Box::new(OsPlatform)),
    ]
}

// TS: packages/core/test/memory-adapters.test.ts "sha256 matches the known vector"
#[test]
fn sha256_matches_the_known_vector() {
    for (name, p) in both() {
        assert_eq!(
            p.sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            "{name}"
        );
    }
}

// TS: packages/core/test/memory-adapters.test.ts "sha256 handles multi-block input"
#[test]
fn sha256_handles_multi_block_input() {
    for (name, p) in both() {
        assert_eq!(
            p.sha256(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
            "{name}"
        );
    }
}

// TS: packages/core/test/memory-adapters.test.ts "hmacSha256 matches RFC 4231 case 2"
#[test]
fn hmac_sha256_matches_rfc_4231_case_2() {
    for (name, p) in both() {
        assert_eq!(
            p.hmac_sha256(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
            "{name}"
        );
    }
}

// TS: packages/core/test/memory-adapters.test.ts "is deterministic per seed and advances time"
#[test]
fn is_deterministic_per_seed_and_advances_time() {
    let a = TestPlatform::new(3, 10);
    let b = TestPlatform::new(3, 10);
    let (ra, rb) = (a.random_bytes(8).ok(), b.random_bytes(8).ok());
    assert_eq!(ra.as_ref().map(Vec::len), Some(8));
    assert_eq!(ra, rb);
    a.advance(5);
    assert_eq!(a.now_ms(), 15);
    assert_eq!(b.now_ms(), 10);
}

#[test]
fn random_bytes_matches_the_typescript_sequence() {
    // First 16 bytes of testPlatform({ seed: 1 }).randomBytes(16), taken from Node.
    let want: Vec<u8> = vec![
        243, 201, 235, 253, 43, 48, 240, 92, 112, 113, 10, 46, 189, 34, 224, 178,
    ];
    assert_eq!(TestPlatform::new(1, 0).random_bytes(16).ok(), Some(want));
}

// TS: packages/core/test/memory-adapters.test.ts "read of a missing file rejects with FileNotFoundError"
#[test]
fn read_of_a_missing_file_rejects_with_file_not_found_error() {
    let err = MemoryFileStore::new().read("x.md").err();
    assert!(
        matches!(&err, Some(e) if e.is_not_found() && e.path() == Some("x.md")),
        "{err:?}"
    );
}

fn paths(infos: Result<Vec<core_ports::FileInfo>, CoreError>) -> Vec<String> {
    infos
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.path)
        .collect()
}

// TS: packages/core/test/memory-adapters.test.ts "list is recursive and returns POSIX paths"
#[test]
fn list_is_recursive_and_returns_posix_paths() {
    let fs = MemoryFileStore::with_files([
        ("a/b/c.md".to_string(), b"x".to_vec()),
        ("d.md".to_string(), b"y".to_vec()),
    ]);
    assert_eq!(paths(fs.list("")), ["a/b/c.md", "d.md"]);
    assert_eq!(paths(fs.list("a")), ["a/b/c.md"]);
    assert_eq!(paths(fs.list("a/")), ["a/b/c.md"]);
}

#[test]
fn list_order_is_utf16_per_folder() {
    // U+FF5E sorts after U+1F30A in UTF-16 (0xFF5E > 0xD83C) but before it in UTF-8/code point order.
    let wave = "\u{1F30A}.md";
    let tilde = "\u{FF5E}.md";
    let fs = MemoryFileStore::with_files([
        (tilde.to_string(), vec![]),
        (wave.to_string(), vec![]),
        ("a.md".to_string(), vec![]),
        ("a/b.md".to_string(), vec![]),
    ]);
    assert_eq!(
        paths(fs.list("")),
        vec![
            "a/b.md".to_string(),
            "a.md".into(),
            wave.into(),
            tilde.into()
        ]
    );
}

// TS: packages/core/test/memory-adapters.test.ts "writes, renames, removes and snapshots"
#[test]
fn writes_renames_removes_and_snapshots() {
    let fs = MemoryFileStore::with_files([("a.md".to_string(), b"one".to_vec())]);
    assert!(fs.write_atomic("b.md", b"two").is_ok());
    assert!(fs.rename("a.md", "c.md").is_ok());
    assert!(fs.remove("b.md").is_ok());
    assert_eq!(fs.snapshot(), vec![("c.md".to_string(), b"one".to_vec())]);
    assert_eq!(fs.stat("a.md").ok(), Some(None));
    assert!(fs.remove("b.md").err().is_some_and(|e| e.is_not_found()));
    assert!(
        fs.rename("zzz.md", "q.md")
            .err()
            .is_some_and(|e| e.is_not_found())
    );
}

// TS: packages/core/test/memory-adapters.test.ts "mtime strictly increases on write and rename; setMtime overrides"
#[test]
fn mtime_strictly_increases_on_write_and_rename_set_mtime_overrides() {
    let fs = MemoryFileStore::with_files([("a.md".to_string(), b"x".to_vec())]);
    let m0 = fs.stat("a.md").ok().flatten().map(|i| i.mtime_ms);
    assert_eq!(m0, Some(1), "the first seeded file starts at 1");
    assert!(fs.write_atomic("a.md", b"y").is_ok());
    let m1 = fs.stat("a.md").ok().flatten().map(|i| i.mtime_ms);
    assert!(fs.rename("a.md", "b.md").is_ok());
    let m2 = fs.stat("b.md").ok().flatten().map(|i| i.mtime_ms);
    assert!(m1 > m0 && m2 > m1, "{m0:?} {m1:?} {m2:?}");
    assert!(fs.set_mtime("b.md", 5).is_ok());
    let info = fs.stat("b.md").ok().flatten();
    assert_eq!(info.as_ref().map(|i| i.mtime_ms), Some(5));
    assert_eq!(info.as_ref().map(|i| i.size), Some(1));
    assert!(
        fs.set_mtime("nope.md", 1)
            .err()
            .is_some_and(|e| e.is_not_found())
    );
}

#[test]
fn seeds_get_increasing_mtimes_in_the_order_given() {
    let fs =
        MemoryFileStore::with_files([("z.md".to_string(), vec![]), ("a.md".to_string(), vec![])]);
    let m = |p: &str| fs.stat(p).ok().flatten().map(|i| i.mtime_ms);
    assert_eq!(m("z.md"), Some(1));
    assert_eq!(m("a.md"), Some(2));
}

// TS: packages/core/test/memory-adapters.test.ts "delivers emitted events until disposed"
#[test]
fn delivers_emitted_events_until_disposed() {
    let w = MemoryWatcher::new();
    let got: Arc<Mutex<Vec<FsEvent>>> = Arc::default();
    let sink = got.clone();
    let guard = w.watch("", Box::new(move |e| sink.lock().unwrap().push(e)));
    assert!(guard.is_ok());
    w.emit(FsEvent::Add("a.md".into()));
    drop(guard);
    w.emit(FsEvent::Change("a.md".into()));
    assert_eq!(*got.lock().unwrap(), vec![FsEvent::Add("a.md".into())]);
}

#[test]
fn watch_roots_match_the_path_itself_or_a_prefix_folder() {
    let w = MemoryWatcher::new();
    let got: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = got.clone();
    let _g = w.watch(
        "People",
        Box::new(move |e| sink.lock().unwrap().push(e.path().to_string())),
    );
    w.emit(FsEvent::Add("People".into()));
    w.emit(FsEvent::Add("People/Maren Vos.md".into()));
    w.emit(FsEvent::Unlink("Peoples/x.md".into()));
    w.emit(FsEvent::Rescan("Places".into()));
    assert_eq!(
        *got.lock().unwrap(),
        vec!["People".to_string(), "People/Maren Vos.md".into()]
    );
}
