// SPDX-License-Identifier: AGPL-3.0-or-later
//! Error codes, the not-found guard, and the interrupt registry.

use core_ports::{
    ConnId, CoreError, DbCode, ExportCode, FsCode, InterruptHandle, InterruptRegistry, OsPlatform,
    Platform,
};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Wildcard-free: a new `CoreError` variant or code fails to compile here until it is covered below.
fn code_of(e: &CoreError) -> &'static str {
    match e {
        CoreError::NotFound { .. } => "fs.not_found",
        CoreError::Fs { code, .. } => match code {
            FsCode::OutsideWorld => "fs.outside_world",
            FsCode::UnportableName => "fs.unportable_name",
            FsCode::ReservedPath => "fs.reserved_path",
        },
        CoreError::EntryNotFound { .. } => "entry.not_found",
        CoreError::NoWorld => "world.none_open",
        CoreError::NotAWorld => "world.not_a_world",
        CoreError::RootRefused => "world.root_refused",
        CoreError::Db { code, .. } => match code {
            DbCode::WriterBusy => "db.writer_busy",
            DbCode::Denied => "db.denied",
            DbCode::Sql => "db.sql",
            DbCode::QueryTimeout => "db.query_timeout",
            DbCode::IntegerOutOfRange => "db.integer_out_of_range",
            DbCode::UnknownHandle => "db.unknown_handle",
        },
        CoreError::Export { code } => match code {
            ExportCode::NotGranted => "export.not_granted",
            ExportCode::GrantRefused => "export.grant_refused",
        },
        CoreError::EditInvalid { .. } => "edit.invalid",
        CoreError::PayloadTooLarge => "ipc.payload_too_large",
        CoreError::Io { .. } => "io.other",
    }
}

fn every_variant() -> Vec<(CoreError, &'static str)> {
    vec![
        (
            CoreError::NotFound {
                path: "a.md".into(),
            },
            "fs.not_found",
        ),
        (
            CoreError::Fs {
                code: FsCode::OutsideWorld,
                path: "a".into(),
            },
            "fs.outside_world",
        ),
        (
            CoreError::Fs {
                code: FsCode::UnportableName,
                path: "a".into(),
            },
            "fs.unportable_name",
        ),
        (
            CoreError::Fs {
                code: FsCode::ReservedPath,
                path: "a".into(),
            },
            "fs.reserved_path",
        ),
        (
            CoreError::EntryNotFound { id: "X".into() },
            "entry.not_found",
        ),
        (CoreError::NoWorld, "world.none_open"),
        (CoreError::NotAWorld, "world.not_a_world"),
        (CoreError::RootRefused, "world.root_refused"),
        (
            CoreError::Db {
                code: DbCode::WriterBusy,
                detail: String::new(),
            },
            "db.writer_busy",
        ),
        (
            CoreError::Db {
                code: DbCode::Denied,
                detail: String::new(),
            },
            "db.denied",
        ),
        (
            CoreError::Db {
                code: DbCode::Sql,
                detail: String::new(),
            },
            "db.sql",
        ),
        (
            CoreError::Db {
                code: DbCode::QueryTimeout,
                detail: String::new(),
            },
            "db.query_timeout",
        ),
        (
            CoreError::Db {
                code: DbCode::IntegerOutOfRange,
                detail: String::new(),
            },
            "db.integer_out_of_range",
        ),
        (
            CoreError::Db {
                code: DbCode::UnknownHandle,
                detail: String::new(),
            },
            "db.unknown_handle",
        ),
        (
            CoreError::Export {
                code: ExportCode::NotGranted,
            },
            "export.not_granted",
        ),
        (
            CoreError::Export {
                code: ExportCode::GrantRefused,
            },
            "export.grant_refused",
        ),
        (
            CoreError::EditInvalid {
                detail: "overlap".into(),
            },
            "edit.invalid",
        ),
        (CoreError::PayloadTooLarge, "ipc.payload_too_large"),
        (CoreError::Io { detail: "x".into() }, "io.other"),
    ]
}

// TS: packages/core/test/file-not-found-guard.test.ts "accepts instances and same-named errors, rejects others"
#[test]
fn is_not_found_is_true_for_not_found_and_false_for_every_other_variant() {
    for (err, code) in every_variant() {
        assert_eq!(
            err.is_not_found(),
            code == "fs.not_found",
            "variant with code {code}"
        );
    }
}

#[test]
fn codes_are_stable() {
    for (err, code) in every_variant() {
        assert_eq!(err.code(), code);
        assert_eq!(code_of(&err), code);
    }
}

#[test]
fn path_is_reported_only_for_path_carrying_variants() {
    assert_eq!(
        CoreError::NotFound {
            path: "a.md".into()
        }
        .path(),
        Some("a.md")
    );
    assert_eq!(
        CoreError::Fs {
            code: FsCode::ReservedPath,
            path: ".purana/x".into()
        }
        .path(),
        Some(".purana/x")
    );
    assert_eq!(CoreError::NoWorld.path(), None);
    assert_eq!(CoreError::Io { detail: "x".into() }.path(), None);
}

#[test]
fn display_never_shows_an_absolute_path() {
    let unix = CoreError::NotFound {
        path: "/Users/someone/world/a.md".into(),
    }
    .to_string();
    assert!(!unix.contains("/Users"), "{unix}");
    let win = CoreError::Fs {
        code: FsCode::OutsideWorld,
        path: "C:\\Users\\someone\\a.md".into(),
    }
    .to_string();
    assert!(!win.contains("Users"), "{win}");
    let rel = CoreError::NotFound {
        path: "People/Maren Vos.md".into(),
    }
    .to_string();
    assert!(rel.contains("People/Maren Vos.md"), "{rel}");
}

struct Counter(Arc<AtomicUsize>);
impl InterruptHandle for Counter {
    fn interrupt(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

#[test]
fn interrupt_all_reaches_every_registered_handle_and_not_removed_ones() {
    let reg = InterruptRegistry::new();
    let (a, b, c) = (
        Arc::new(AtomicUsize::new(0)),
        Arc::new(AtomicUsize::new(0)),
        Arc::new(AtomicUsize::new(0)),
    );
    let ida: ConnId = reg.register(Box::new(Counter(a.clone())));
    let idb = reg.register(Box::new(Counter(b.clone())));
    let _idc = reg.register(Box::new(Counter(c.clone())));
    assert_ne!(ida, idb);
    reg.remove(idb);
    reg.interrupt_all();
    assert_eq!(a.load(Ordering::SeqCst), 1);
    assert_eq!(b.load(Ordering::SeqCst), 0);
    assert_eq!(c.load(Ordering::SeqCst), 1);
    reg.remove(ida);
    reg.interrupt_all();
    assert_eq!(a.load(Ordering::SeqCst), 1);
    assert_eq!(c.load(Ordering::SeqCst), 2);
}

struct Reentrant(std::sync::Weak<InterruptRegistry>, Arc<AtomicUsize>);
impl InterruptHandle for Reentrant {
    fn interrupt(&self) {
        // Would deadlock if interrupt_all held the lock across the call.
        if let Some(reg) = self.0.upgrade() {
            reg.register(Box::new(Counter(self.1.clone())));
            self.1.fetch_add(1, Ordering::SeqCst);
        }
    }
}

#[test]
fn interrupt_all_does_not_hold_the_lock_across_the_calls() {
    let (tx, rx) = std::sync::mpsc::channel();
    // The thread is left running if the registry deadlocks; the test then fails on the timeout.
    std::thread::spawn(move || {
        let reg = InterruptRegistry::new();
        let n = Arc::new(AtomicUsize::new(0));
        reg.register(Box::new(Reentrant(Arc::downgrade(&reg), n.clone())));
        reg.interrupt_all();
        let _ = tx.send(n.load(Ordering::SeqCst));
    });
    assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(5)), Ok(1));
}

// TS: packages/core/test/memory-adapters.test.ts "sha256 matches the known vector" (OsPlatform)
#[test]
fn os_platform_sha256_and_hmac_match_the_known_vectors() {
    assert_eq!(
        OsPlatform.sha256(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        OsPlatform.sha256(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    assert_eq!(
        OsPlatform.hmac_sha256(b"Jefe", b"what do ya want for nothing?"),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
}

#[test]
fn os_platform_random_bytes_200000_succeeds() {
    let bytes = OsPlatform.random_bytes(200_000);
    assert_eq!(bytes.map(|b| b.len()).ok(), Some(200_000));
    assert!(OsPlatform.now_ms() > 1_700_000_000_000);
}
