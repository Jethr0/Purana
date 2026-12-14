// SPDX-License-Identifier: AGPL-3.0-or-later
//! Error codes, the not-found guard, and the interrupt registry.

use core_ports::{
    ConnId, CoreError, DbCode, ExportCode, FsCode, InterruptHandle, InterruptRegistry,
};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn every_variant() -> Vec<(CoreError, &'static str)> {
    vec![
        (CoreError::NotFound { path: "a.md".into() }, "fs.not_found"),
        (
            CoreError::Fs { code: FsCode::OutsideWorld, path: "a".into() },
            "fs.outside_world",
        ),
        (
            CoreError::Fs { code: FsCode::UnportableName, path: "a".into() },
            "fs.unportable_name",
        ),
        (
            CoreError::Fs { code: FsCode::ReservedPath, path: "a".into() },
            "fs.reserved_path",
        ),
        (CoreError::EntryNotFound { id: "X".into() }, "entry.not_found"),
        (CoreError::NoWorld, "world.none_open"),
        (CoreError::NotAWorld, "world.not_a_world"),
        (CoreError::RootRefused, "world.root_refused"),
        (CoreError::Db { code: DbCode::WriterBusy, detail: String::new() }, "db.writer_busy"),
        (CoreError::Db { code: DbCode::Denied, detail: String::new() }, "db.denied"),
        (CoreError::Db { code: DbCode::Sql, detail: String::new() }, "db.sql"),
        (CoreError::Db { code: DbCode::QueryTimeout, detail: String::new() }, "db.query_timeout"),
        (
            CoreError::Db { code: DbCode::IntegerOutOfRange, detail: String::new() },
            "db.integer_out_of_range",
        ),
        (
            CoreError::Db { code: DbCode::UnknownHandle, detail: String::new() },
            "db.unknown_handle",
        ),
        (CoreError::Export { code: ExportCode::NotGranted }, "export.not_granted"),
        (CoreError::Export { code: ExportCode::GrantRefused }, "export.grant_refused"),
        (CoreError::EditInvalid { detail: "overlap".into() }, "edit.invalid"),
        (CoreError::PayloadTooLarge, "ipc.payload_too_large"),
        (CoreError::Io { detail: "x".into() }, "io.other"),
    ]
}

// TS: packages/core/test/file-not-found-guard.test.ts "accepts instances and same-named errors, rejects others"
#[test]
fn is_not_found_is_true_for_not_found_and_false_for_every_other_variant() {
    for (err, code) in every_variant() {
        assert_eq!(err.is_not_found(), code == "fs.not_found", "variant with code {code}");
    }
}

#[test]
fn codes_are_stable() {
    for (err, code) in every_variant() {
        assert_eq!(err.code(), code);
    }
}

#[test]
fn path_is_reported_only_for_path_carrying_variants() {
    assert_eq!(CoreError::NotFound { path: "a.md".into() }.path(), Some("a.md"));
    assert_eq!(
        CoreError::Fs { code: FsCode::ReservedPath, path: ".purana/x".into() }.path(),
        Some(".purana/x")
    );
    assert_eq!(CoreError::NoWorld.path(), None);
    assert_eq!(CoreError::Io { detail: "x".into() }.path(), None);
}

#[test]
fn display_never_shows_an_absolute_path() {
    let unix = CoreError::NotFound { path: "/Users/someone/world/a.md".into() }.to_string();
    assert!(!unix.contains("/Users"), "{unix}");
    let win = CoreError::Fs { code: FsCode::OutsideWorld, path: "C:\\Users\\someone\\a.md".into() }
        .to_string();
    assert!(!win.contains("Users"), "{win}");
    let rel = CoreError::NotFound { path: "People/Maren Vos.md".into() }.to_string();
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

struct Reentrant(Arc<InterruptRegistry>, Arc<AtomicUsize>);
impl InterruptHandle for Reentrant {
    fn interrupt(&self) {
        // Would deadlock if interrupt_all held the lock across the call.
        self.0.register(Box::new(Counter(self.1.clone())));
    }
}

#[test]
fn interrupt_all_does_not_hold_the_lock_across_the_calls() {
    let reg = InterruptRegistry::new();
    let n = Arc::new(AtomicUsize::new(0));
    reg.register(Box::new(Reentrant(reg.clone(), n)));
    reg.interrupt_all();
}
