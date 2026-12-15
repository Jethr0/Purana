// SPDX-License-Identifier: AGPL-3.0-or-later
//! The FileStore contract suite. The 14 checks of `file-store.contract.ts` carry over with
//! recognisable names, plus list order with a non-BMP name (MUST 14) and `stat` through a
//! non-directory ancestor (D-3). Every check builds its own fresh store.
#![allow(clippy::panic)]

use super::Guard;
use core_ports::{CoreError, FileInfo, FileStore};
use std::panic::{AssertUnwindSafe, catch_unwind};

/// What the store under test can do that the checks depend on.
#[derive(Debug, Clone, Copy)]
pub struct FileStoreCaps {
    /// The store behaves like a case-insensitive, case-preserving file system. Reserved for the
    /// real world-fs store: no check reads it yet.
    pub case_insensitive_fs: bool,
    /// The store keeps real directories, so a path can run through a file.
    pub has_real_dirs: bool,
}

/// The check names, in the order `run_all` runs them.
pub const CHECKS: &[&str] = &[
    "lists_files_recursively_with_posix_paths_and_sizes",
    "does_not_list_directories",
    "reads_file_content",
    "read_of_a_missing_path_is_not_found",
    "write_atomic_creates_a_new_file_in_an_existing_directory_and_replaces_content",
    "leaves_no_temp_files_after_write_atomic",
    "rename_moves_a_file",
    "rename_of_a_missing_path_is_not_found",
    "remove_deletes_a_file",
    "remove_of_a_missing_path_is_not_found",
    "stat_returns_info_for_files_and_none_for_missing_paths",
    "stat_and_read_are_case_exact",
    "a_case_only_rename_leaves_exactly_the_new_name",
    "round_trips_non_ascii_names",
    "list_order_is_utf16_with_a_non_bmp_name",
    "stat_through_a_non_directory_ancestor_is_none",
];

type Seeds = Vec<(String, Vec<u8>)>;
type Make<'a, S> = &'a dyn Fn(Seeds) -> (S, Guard);
/// The store and the guard. Fields drop in order, so the store goes first and the guard (a temp
/// dir for a real world) outlives it.
struct Fixture<S> {
    store: S,
    _guard: Guard,
}

fn fresh<S: FileStore>(make: Make<'_, S>, s: Seeds) -> Fixture<S> {
    let (store, _guard) = make(s);
    Fixture { store, _guard }
}

type Check<S> = fn(Make<'_, S>, FileStoreCaps);

fn seeds(files: &[(&str, &str)]) -> Seeds {
    files
        .iter()
        .map(|(p, c)| ((*p).to_string(), c.as_bytes().to_vec()))
        .collect()
}

fn must<T>(r: Result<T, CoreError>, what: &str) -> T {
    match r {
        Ok(v) => v,
        Err(e) => panic!("{what}: {e}"),
    }
}

fn listed(store: &impl FileStore, dir: &str) -> Vec<FileInfo> {
    must(store.list(dir), "list")
}

fn paths(store: &impl FileStore, dir: &str) -> Vec<String> {
    listed(store, dir).into_iter().map(|f| f.path).collect()
}

fn text(store: &impl FileStore, path: &str) -> String {
    String::from_utf8_lossy(&must(store.read(path), "read")).into_owned()
}

fn assert_not_found<T>(r: Result<T, CoreError>, path: &str) {
    match r {
        Err(CoreError::NotFound { path: p }) => assert_eq!(p, path, "not-found path"),
        Err(e) => panic!("expected NotFound for {path}, got {e}"),
        Ok(_) => panic!("expected NotFound for {path}, got Ok"),
    }
}

/// Runs every check, each against a fresh store from `make`. A failing check panics with its name.
pub fn run_all<S: FileStore>(make: &dyn Fn(Seeds) -> (S, Guard), caps: FileStoreCaps) {
    let table: [(&str, Check<S>); 16] = [
        (
            CHECKS[0],
            lists_files_recursively_with_posix_paths_and_sizes,
        ),
        (CHECKS[1], does_not_list_directories),
        (CHECKS[2], reads_file_content),
        (CHECKS[3], read_of_a_missing_path_is_not_found),
        (
            CHECKS[4],
            write_atomic_creates_a_new_file_in_an_existing_directory_and_replaces_content,
        ),
        (CHECKS[5], leaves_no_temp_files_after_write_atomic),
        (CHECKS[6], rename_moves_a_file),
        (CHECKS[7], rename_of_a_missing_path_is_not_found),
        (CHECKS[8], remove_deletes_a_file),
        (CHECKS[9], remove_of_a_missing_path_is_not_found),
        (
            CHECKS[10],
            stat_returns_info_for_files_and_none_for_missing_paths,
        ),
        (CHECKS[11], stat_and_read_are_case_exact),
        (CHECKS[12], a_case_only_rename_leaves_exactly_the_new_name),
        (CHECKS[13], round_trips_non_ascii_names),
        (CHECKS[14], list_order_is_utf16_with_a_non_bmp_name),
        (CHECKS[15], stat_through_a_non_directory_ancestor_is_none),
    ];
    for (name, check) in table {
        if name == CHECKS[15] && !caps.has_real_dirs {
            continue;
        }
        if let Err(cause) = catch_unwind(AssertUnwindSafe(|| check(make, caps))) {
            let why = cause
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| cause.downcast_ref::<&str>().map(|s| (*s).to_string()))
                .unwrap_or_default();
            panic!("FileStore contract check `{name}` failed: {why}");
        }
    }
}

fn lists_files_recursively_with_posix_paths_and_sizes<S: FileStore>(
    make: Make<'_, S>,
    _caps: FileStoreCaps,
) {
    let fx = fresh(
        make,
        seeds(&[("a.md", "hello"), ("dir/b.md", "xy"), ("dir/sub/c.md", "")]),
    );
    let store = &fx.store;
    let all = listed(store, "");
    let got: Vec<(&str, u64)> = all.iter().map(|f| (f.path.as_str(), f.size)).collect();
    assert_eq!(got, [("a.md", 5), ("dir/b.md", 2), ("dir/sub/c.md", 0)]);
    assert_eq!(paths(store, "dir"), ["dir/b.md", "dir/sub/c.md"]);
}

fn does_not_list_directories<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, seeds(&[("dir/sub/c.md", "x")]));
    let store = &fx.store;
    must(store.mkdirp("empty/nested"), "mkdirp");
    assert_eq!(paths(store, ""), ["dir/sub/c.md"]);
}

fn reads_file_content<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, seeds(&[("a.md", "hello")]));
    let store = &fx.store;
    assert_eq!(text(store, "a.md"), "hello");
}

fn read_of_a_missing_path_is_not_found<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, Vec::new());
    let store = &fx.store;
    assert_not_found(store.read("nope/x.md"), "nope/x.md");
}

fn write_atomic_creates_a_new_file_in_an_existing_directory_and_replaces_content<S: FileStore>(
    make: Make<'_, S>,
    _caps: FileStoreCaps,
) {
    let fx = fresh(make, Vec::new());
    let store = &fx.store;
    must(store.mkdirp("d"), "mkdirp");
    must(store.write_atomic("d/n.md", b"one"), "write");
    assert_eq!(text(store, "d/n.md"), "one");
    must(store.write_atomic("d/n.md", b"two!"), "write");
    assert_eq!(text(store, "d/n.md"), "two!");
    assert_eq!(must(store.stat("d/n.md"), "stat").map(|f| f.size), Some(4));
}

fn leaves_no_temp_files_after_write_atomic<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, Vec::new());
    let store = &fx.store;
    must(store.mkdirp("d"), "mkdirp");
    must(store.write_atomic("d/n.md", b"one"), "write");
    must(store.write_atomic("d/n.md", b"two"), "write");
    let all = paths(store, "");
    assert_eq!(all, ["d/n.md"]);
    assert!(!all.iter().any(|p| p.contains(".purana-tmp-")));
}

fn rename_moves_a_file<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, seeds(&[("a.md", "hi")]));
    let store = &fx.store;
    must(store.mkdirp("d"), "mkdirp");
    must(store.rename("a.md", "d/b.md"), "rename");
    assert_eq!(must(store.stat("a.md"), "stat"), None);
    assert_eq!(text(store, "d/b.md"), "hi");
}

fn rename_of_a_missing_path_is_not_found<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, Vec::new());
    let store = &fx.store;
    assert_not_found(store.rename("gone.md", "x.md"), "gone.md");
}

fn remove_deletes_a_file<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, seeds(&[("a.md", "hi")]));
    let store = &fx.store;
    must(store.remove("a.md"), "remove");
    assert_eq!(must(store.stat("a.md"), "stat"), None);
    assert!(listed(store, "").is_empty());
}

fn remove_of_a_missing_path_is_not_found<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, Vec::new());
    let store = &fx.store;
    assert_not_found(store.remove("gone.md"), "gone.md");
}

fn stat_returns_info_for_files_and_none_for_missing_paths<S: FileStore>(
    make: Make<'_, S>,
    _caps: FileStoreCaps,
) {
    let fx = fresh(make, seeds(&[("a/b.md", "abc")]));
    let store = &fx.store;
    let info = must(store.stat("a/b.md"), "stat");
    assert_eq!(info.as_ref().map(|f| f.path.as_str()), Some("a/b.md"));
    assert_eq!(info.as_ref().map(|f| f.size), Some(3));
    assert_eq!(must(store.stat("a/missing.md"), "stat"), None);
}

fn stat_and_read_are_case_exact<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(make, seeds(&[("People/Maren Vos.md", "m")]));
    let store = &fx.store;
    assert_eq!(must(store.stat("People/maren vos.md"), "stat"), None);
    assert_eq!(must(store.stat("People/MAREN VOS.md"), "stat"), None);
    assert_not_found(store.read("People/maren vos.md"), "People/maren vos.md");
    let info = must(store.stat("People/Maren Vos.md"), "stat");
    assert_eq!(
        info.as_ref().map(|f| f.path.as_str()),
        Some("People/Maren Vos.md")
    );
    assert_eq!(info.as_ref().map(|f| f.size), Some(1));
    assert_eq!(text(store, "People/Maren Vos.md"), "m");
}

fn a_case_only_rename_leaves_exactly_the_new_name<S: FileStore>(
    make: Make<'_, S>,
    _caps: FileStoreCaps,
) {
    let fx = fresh(make, seeds(&[("People/maren vos.md", "m")]));
    let store = &fx.store;
    must(
        store.rename("People/maren vos.md", "People/Maren Vos.md"),
        "rename",
    );
    assert_eq!(paths(store, ""), ["People/Maren Vos.md"]);
    assert_eq!(must(store.stat("People/maren vos.md"), "stat"), None);
    assert_eq!(
        must(store.stat("People/Maren Vos.md"), "stat").map(|f| f.path),
        Some("People/Maren Vos.md".to_string())
    );
    assert_not_found(store.read("People/maren vos.md"), "People/maren vos.md");
}

fn round_trips_non_ascii_names<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(
        make,
        seeds(&[
            ("Places/\u{6f6e}\u{898b}.md", "umi"),
            ("Caf\u{e9}.md", "au lait"),
        ]),
    );
    let store = &fx.store;
    // Both names are in the BMP, so the documented order is the code-point order here.
    assert_eq!(
        paths(store, ""),
        ["Caf\u{e9}.md", "Places/\u{6f6e}\u{898b}.md"]
    );
    assert_eq!(text(store, "Places/\u{6f6e}\u{898b}.md"), "umi");
    assert_eq!(text(store, "Caf\u{e9}.md"), "au lait");
}

/// U+1F30A is two UTF-16 units starting at 0xD83C, so it sorts before U+FF5E; `str` order puts it after.
fn list_order_is_utf16_with_a_non_bmp_name<S: FileStore>(make: Make<'_, S>, _caps: FileStoreCaps) {
    let fx = fresh(
        make,
        seeds(&[
            ("\u{ff5e}.md", "a"),
            ("a.md", "b"),
            ("\u{1f30a}.md", "c"),
            ("d/\u{ff5e}.md", "d"),
            ("d/\u{1f30a}.md", "e"),
            // Depth-first per folder, not whole-path order: '-' (0x2D) sorts before '/' (0x2F).
            ("a-b.md", "f"),
            ("a/x.md", "g"),
        ]),
    );
    let store = &fx.store;
    assert_eq!(
        paths(store, ""),
        [
            "a/x.md",
            "a-b.md",
            "a.md",
            "d/\u{1f30a}.md",
            "d/\u{ff5e}.md",
            "\u{1f30a}.md",
            "\u{ff5e}.md",
        ]
    );
}

fn stat_through_a_non_directory_ancestor_is_none<S: FileStore>(
    make: Make<'_, S>,
    _caps: FileStoreCaps,
) {
    let fx = fresh(make, seeds(&[("a.md", "x")]));
    let store = &fx.store;
    assert_eq!(must(store.stat("a.md/b.md"), "stat"), None);
}
