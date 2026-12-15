// SPDX-License-Identifier: AGPL-3.0-or-later
//! The FileStore contract suite against the in-memory store, case-sensitive and case-insensitive.
//! Run twice, like `memory-file-store.test.ts`.

use core_ports::memory::MemoryFileStore;
use purana_core::testing::contracts::Guard;
use purana_core::testing::contracts::file_store::{CHECKS, FileStoreCaps, run_all};

fn make(case_insensitive: bool) -> impl Fn(Vec<(String, Vec<u8>)>) -> (MemoryFileStore, Guard) {
    move |files| {
        let store = MemoryFileStore::with_files(files);
        let store = if case_insensitive {
            store.case_insensitive()
        } else {
            store
        };
        (store, Box::new(()))
    }
}

#[test]
fn the_suite_names_all_sixteen_checks() {
    assert_eq!(CHECKS.len(), 16);
    assert!(CHECKS.contains(&"list_order_is_utf16_with_a_non_bmp_name"));
    assert!(CHECKS.contains(&"stat_through_a_non_directory_ancestor_is_none"));
    let mut unique = CHECKS.to_vec();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), CHECKS.len());
}

// TS: packages/core/test/memory-file-store.test.ts "FileStore contract: memoryFileStore"
#[test]
fn memory_file_store_passes_the_contract() {
    let caps = FileStoreCaps {
        case_insensitive_fs: false,
        has_real_dirs: false,
    };
    run_all(&make(false), caps);
}

// TS: packages/core/test/memory-file-store.test.ts "FileStore contract: memoryFileStore (case-insensitive)"
#[test]
fn memory_file_store_case_insensitive_passes_the_contract() {
    let caps = FileStoreCaps {
        case_insensitive_fs: true,
        has_real_dirs: false,
    };
    run_all(&make(true), caps);
}

struct Logged<T>(
    T,
    &'static str,
    std::sync::Arc<std::sync::Mutex<Vec<&'static str>>>,
);

impl<T> Drop for Logged<T> {
    fn drop(&mut self) {
        if let Ok(mut log) = self.2.lock() {
            log.push(self.1);
        }
    }
}

impl core_ports::FileStore for Logged<MemoryFileStore> {
    fn list(&self, dir: &str) -> Result<Vec<core_ports::FileInfo>, core_ports::CoreError> {
        self.0.list(dir)
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, core_ports::CoreError> {
        self.0.read(path)
    }
    fn write_atomic(&self, path: &str, data: &[u8]) -> Result<(), core_ports::CoreError> {
        self.0.write_atomic(path, data)
    }
    fn rename(&self, from: &str, to: &str) -> Result<(), core_ports::CoreError> {
        self.0.rename(from, to)
    }
    fn remove(&self, path: &str) -> Result<(), core_ports::CoreError> {
        self.0.remove(path)
    }
    fn mkdirp(&self, path: &str) -> Result<(), core_ports::CoreError> {
        self.0.mkdirp(path)
    }
    fn stat(&self, path: &str) -> Result<Option<core_ports::FileInfo>, core_ports::CoreError> {
        self.0.stat(path)
    }
}

// The guard owns what must outlive the store (a temp dir), so the store drops first.
#[test]
fn the_store_is_dropped_before_the_guard() {
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let l = log.clone();
    let make = move |files: Vec<(String, Vec<u8>)>| {
        let store = Logged(MemoryFileStore::with_files(files), "store", l.clone());
        let guard: Guard = Box::new(Logged((), "guard", l.clone()));
        (store, guard)
    };
    let caps = FileStoreCaps {
        case_insensitive_fs: false,
        has_real_dirs: false,
    };
    run_all(&make, caps);
    let log = log.lock().map(|l| l.clone()).unwrap_or_default();
    // One check needs real directories, so 15 of the 16 run.
    assert_eq!(log.len(), 2 * (CHECKS.len() - 1));
    for pair in log.chunks(2) {
        assert_eq!(pair, ["store", "guard"]);
    }
}
