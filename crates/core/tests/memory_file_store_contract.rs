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
