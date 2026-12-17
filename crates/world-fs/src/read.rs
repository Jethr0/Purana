// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(clippy::disallowed_methods)]
//! Confined read and stat (plan 1 Task 9). Every call resolves through the open root `Dir`, fails
//! closed, and refuses the index files by name and by file identity.
//!
//! Step 1 (identity API): `cap_fs_ext::MetadataExt` gives `dev` and `ino` on Unix and the volume
//! serial and file index on Windows through a safe API, so no extra dependency is needed. On
//! Windows (cap-primitives 4.0.3) `Dir::symlink_metadata` is built from a handle opened with no
//! access rights, so the identity fields are filled in and no data access is needed.
//!
//! Step 1c (`stat` mapping, macOS, `cap-std` 4.0.3): `link/x` where `link` is a symlink to a
//! regular file outside the world is reported as `PermissionDenied` (the escape check), not as
//! `NotADirectory`, so it maps to `fs.outside_world` and only a real regular-file ancestor gives
//! `None`. Test `stat_through_a_symlink_to_an_outside_file_reads_nothing` pins this. Windows
//! expectations for a file used as a directory are decided by the Windows job.

use std::cmp::Ordering;
use std::io::{ErrorKind, Read};
use std::time::{SystemTime, UNIX_EPOCH};

use cap_fs_ext::{DirExt, MetadataExt};
use cap_std::fs::{Dir, File, Metadata};

use crate::{FsError, WorldScope, is_reserved_index_path, validate_rel, validate_rel_allow_empty};

/// Raw read cap (D-8 item 3, Q-2): a file larger than this fails with `FsError::Io`.
pub const MAX_READ_BYTES: u64 = 256 * 1024 * 1024;

/// A file's world-relative path, size and modification time in whole milliseconds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileInfo {
    pub path: String,
    pub size: u64,
    /// Nanoseconds divided by 1 000 000, truncating toward zero, in integer arithmetic. This is
    /// `fs.statSync(p, { bigint: true }).mtimeNs / 1000000n`; core compares it with strict
    /// equality.
    pub mtime_ms: i64,
}

const INDEX_NAMES: [&str; 4] = [
    "index.sqlite",
    "index.sqlite-wal",
    "index.sqlite-shm",
    "index.sqlite-journal",
];

fn mtime_ms(t: SystemTime) -> i64 {
    let ms = |d: std::time::Duration| i64::try_from(d.as_nanos() / 1_000_000).unwrap_or(i64::MAX);
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => ms(d),
        Err(e) => -ms(e.duration()),
    }
}

fn map_err(e: &std::io::Error, rel: &str) -> FsError {
    match e.kind() {
        ErrorKind::NotFound => FsError::NotFound(rel.to_string()),
        _ => FsError::OutsideWorld(rel.to_string()),
    }
}

/// The identity of the regular file at `name`, from a no-follow stat, so a FIFO, a link, a
/// directory or an unreadable file there can neither block nor fail the call. On Windows
/// cap-primitives builds this metadata from a handle opened with no access rights and backup
/// semantics, so a directory or junction at the name is fine. `None` when the entry is missing or
/// is not a regular file (such an entry can never be the index; index-db refuses links at these
/// names, spec D-5 item 1).
pub(crate) fn index_identity(
    purana: &Dir,
    name: &str,
) -> Result<Option<(u64, u64)>, std::io::Error> {
    match purana.symlink_metadata(name) {
        Ok(m) if m.is_file() => Ok(Some((m.dev(), m.ino()))),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The identities (device and inode, or volume serial and file index) of the index files that
/// exist right now. Read on every call: `-wal` and `-shm` appear later and `reset_index` makes a
/// new file, so identities recorded when the scope opened would go stale. A symlinked `.purana`
/// gives no identities; that is safe only because index-db refuses a link at `.purana` (spec D-5
/// items 1 and 7).
pub(crate) fn reserved_ids(scope: &WorldScope, rel: &str) -> Result<Vec<(u64, u64)>, FsError> {
    let outside = || FsError::OutsideWorld(rel.to_string());
    let purana = match scope.root_dir().open_dir_nofollow(".purana") {
        Ok(d) => d,
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(Vec::new());
        }
        Err(_) => return Err(outside()),
    };
    let mut ids = Vec::new();
    for name in INDEX_NAMES {
        match index_identity(&purana, name) {
            Ok(Some(id)) => ids.push(id),
            Ok(None) => {}
            Err(_) => return Err(outside()),
        }
    }
    Ok(ids)
}

/// The directory holding the last segment, reached by opening each ancestor through the root.
fn parent_of(scope: &WorldScope, segs: &[&str]) -> Result<Dir, std::io::Error> {
    let mut cur = scope.root_dir().try_clone()?;
    for seg in &segs[..segs.len() - 1] {
        cur = cur.open_dir(seg)?;
    }
    Ok(cur)
}

/// True when the last segment is an actual directory entry, byte for byte (the file systems of
/// macOS and Windows would otherwise resolve a differently cased or normalised name).
fn exact_name(parent: &Dir, name: &str) -> Result<bool, std::io::Error> {
    for entry in parent.entries()? {
        if entry?.file_name() == name {
            return Ok(true);
        }
    }
    Ok(false)
}

enum Target {
    Missing,
    NotAFile,
    /// The file's metadata, and the open handle when `resolve` was asked to open it.
    File(Metadata, Option<File>),
}

/// Resolves `rel` to an open regular file, or says why not. The reserved checks come first
/// (name), then the open, then the identity of the opened file.
fn resolve(scope: &WorldScope, rel: &str, stat: bool, open: bool) -> Result<Target, FsError> {
    let segs = validate_rel(rel)?;
    if is_reserved_index_path(rel) {
        return Err(FsError::ReservedPath(rel.to_string()));
    }
    let parent = match parent_of(scope, &segs) {
        Ok(p) => p,
        Err(e) if stat && matches!(e.kind(), ErrorKind::NotADirectory | ErrorKind::NotFound) => {
            return Ok(Target::Missing);
        }
        Err(e) => return Err(map_err(&e, rel)),
    };
    let name = segs[segs.len() - 1];
    let meta = match parent.metadata(name) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Target::Missing),
        Err(e) => return Err(map_err(&e, rel)),
    };
    if !meta.is_file() {
        return Ok(Target::NotAFile);
    }
    let file = if open {
        Some(parent.open(name).map_err(|e| map_err(&e, rel))?)
    } else {
        None
    };
    match exact_name(&parent, name) {
        Ok(true) => {}
        Ok(false) => return Ok(Target::Missing),
        Err(e) => return Err(map_err(&e, rel)),
    }
    // With a handle, the identity comes from the opened file; without one (stat, link_count) it
    // comes from the path metadata, which needs no read access to the file.
    let m = match &file {
        Some(f) => f.metadata().map_err(|e| map_err(&e, rel))?,
        None => meta,
    };
    if !m.is_file() {
        // Swapped for something else between the check and the open.
        return Ok(Target::NotAFile);
    }
    // Windows identity is (volume serial, file index); ReFS file ids are 128-bit, so on ReFS the
    // hard-link alias check could in theory miss or collide.
    if reserved_ids(scope, rel)?.contains(&(m.dev(), m.ino())) {
        return Err(FsError::ReservedPath(rel.to_string()));
    }
    Ok(Target::File(m, file))
}

fn read_capped(scope: &WorldScope, rel: &str, cap: u64) -> Result<Vec<u8>, FsError> {
    match resolve(scope, rel, false, true)? {
        Target::Missing => Err(FsError::NotFound(rel.to_string())),
        Target::NotAFile => Err(FsError::Io(ErrorKind::InvalidInput)),
        Target::File(_, None) => Err(FsError::Io(ErrorKind::InvalidInput)),
        Target::File(_, Some(file)) => {
            let mut buf = Vec::new();
            let mut limited = file.take(cap.saturating_add(1));
            limited
                .read_to_end(&mut buf)
                .map_err(|e| map_err(&e, rel))?;
            if buf.len() as u64 > cap {
                return Err(FsError::Io(ErrorKind::FileTooLarge));
            }
            Ok(buf)
        }
    }
}

/// Reads a whole file. Case-exact on the last segment only (like adapter-node's `exactName`, so
/// `people/Maren Vos.md` resolves on a case-folding file system when the folder is `People/`).
/// A missing file is `fs.not_found`. Anything that leaves the world, an unreadable or
/// non-directory ancestor included, is `fs.outside_world`. An unreadable `.purana` folder also
/// gives `fs.outside_world` for every read: that fails closed. `exact_name` lists the parent on
/// every call (parity with adapter-node, O(n) per call); note it for the benchmarks.
pub fn read(scope: &WorldScope, rel: &str) -> Result<Vec<u8>, FsError> {
    read_capped(scope, rel, MAX_READ_BYTES)
}

/// Size and modification time of a regular file. `None` for a missing path, a directory, a
/// differently cased name, or a path through a regular file used as a folder (as `adapter-node`
/// does); every other failure is an error.
pub fn stat(scope: &WorldScope, rel: &str) -> Result<Option<FileInfo>, FsError> {
    match resolve(scope, rel, true, false)? {
        Target::Missing | Target::NotAFile => Ok(None),
        Target::File(m, _) => {
            let t = m.modified().map_err(|e| map_err(&e, rel))?.into_std();
            Ok(Some(FileInfo {
                path: rel.to_string(),
                size: m.len(),
                mtime_ms: mtime_ms(t),
            }))
        }
    }
}

/// The number of hard links to a file (core's `file.hard-linked` warning).
pub fn link_count(scope: &WorldScope, rel: &str) -> Result<u64, FsError> {
    match resolve(scope, rel, false, false)? {
        Target::Missing => Err(FsError::NotFound(rel.to_string())),
        Target::NotAFile => Err(FsError::Io(ErrorKind::InvalidInput)),
        Target::File(m, _) => Ok(m.nlink()),
    }
}

/// Compares two strings by their UTF-16 code units, as JavaScript's `<` does (D-8 item 5). This
/// differs from `str::cmp` (UTF-8 byte order) for characters outside the Basic Multilingual Plane.
pub fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Lists the regular files under `dir` (`""` is the world root), recursively, as world-relative
/// POSIX paths, like `adapter-node`'s `FileStore.list`. Dot entries are included. A symlink entry
/// is never followed and never listed. A missing start folder lists nothing; any other failure
/// reading a folder is `fs.outside_world` (fail closed). Order: depth first, the entries of each
/// folder sorted by name in UTF-16 order, a folder descended into at its place in that order.
/// Entry names that are not valid UTF-8 cannot be a `String` path and are skipped.
pub fn list(scope: &WorldScope, dir: &str) -> Result<Vec<FileInfo>, FsError> {
    let segs = validate_rel_allow_empty(dir)?;
    let outside = || FsError::OutsideWorld(dir.to_string());
    let mut cur = scope.root_dir().try_clone().map_err(|_| outside())?;
    for seg in &segs {
        cur = match cur.open_dir(seg) {
            Ok(d) => d,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(outside()),
        };
    }
    let mut out = Vec::new();
    walk(&cur, &segs.join("/"), &mut out, &outside)?;
    Ok(out)
}

fn walk(
    dir: &Dir,
    prefix: &str,
    out: &mut Vec<FileInfo>,
    outside: &dyn Fn() -> FsError,
) -> Result<(), FsError> {
    let mut names = Vec::new();
    for entry in dir.entries().map_err(|_| outside())? {
        let entry = entry.map_err(|_| outside())?;
        if let Ok(name) = entry.file_name().into_string() {
            names.push(name);
        }
    }
    names.sort_by(|a, b| utf16_cmp(a, b));
    for name in names {
        let meta = match dir.symlink_metadata(&name) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(outside()),
        };
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if meta.is_dir() {
            match dir.open_dir_nofollow(&name) {
                Ok(child) => walk(&child, &rel, out, outside)?,
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(_) => return Err(outside()),
            }
        } else if meta.is_file() {
            let t = meta.modified().map_err(|_| outside())?.into_std();
            out.push(FileInfo {
                path: rel,
                size: meta.len(),
                mtime_ms: mtime_ms(t),
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::print_stderr)]
    use super::*;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    struct World {
        _tmp: tempfile::TempDir,
        root: PathBuf,
        scope: WorldScope,
    }

    fn world() -> World {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::canonical_dir(tmp.path())
            .unwrap()
            .join("The Shattered Coast");
        std::fs::create_dir(&root).unwrap();
        let scope = WorldScope::open(&root, None, &[]).unwrap();
        World {
            _tmp: tmp,
            root,
            scope,
        }
    }

    fn put(w: &World, rel: &str, bytes: &[u8]) {
        let p = w.root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    fn code<T: std::fmt::Debug>(r: Result<T, FsError>) -> &'static str {
        r.unwrap_err().code()
    }

    fn with_index(w: &World) {
        put(w, ".purana/index.sqlite", b"idx");
    }

    #[test]
    fn read_round_trips_bytes() {
        let w = world();
        put(&w, "People/Maren Vos.md", b"# Maren\n\xff\x00");
        assert_eq!(
            read(&w.scope, "People/Maren Vos.md").unwrap(),
            b"# Maren\n\xff\x00"
        );
    }

    #[test]
    fn read_is_case_exact() {
        let w = world();
        put(&w, "People/Maren Vos.md", b"x");
        assert_eq!(code(read(&w.scope, "people/maren vos.md")), "fs.not_found");
        assert_eq!(code(read(&w.scope, "People/maren vos.md")), "fs.not_found");
    }

    #[test]
    fn stat_is_case_exact() {
        let w = world();
        put(&w, "People/Maren Vos.md", b"x");
        assert_eq!(stat(&w.scope, "People/maren vos.md").unwrap(), None);
        assert!(stat(&w.scope, "People/Maren Vos.md").unwrap().is_some());
    }

    #[test]
    fn read_missing_is_not_found() {
        let w = world();
        assert_eq!(
            read(&w.scope, "People/none.md").unwrap_err(),
            FsError::NotFound("People/none.md".to_string())
        );
        assert_eq!(code(read(&w.scope, "Nowhere/none.md")), "fs.not_found");
    }

    #[test]
    fn stat_missing_is_none() {
        let w = world();
        assert_eq!(stat(&w.scope, "People/none.md").unwrap(), None);
        assert_eq!(stat(&w.scope, "Nowhere/none.md").unwrap(), None);
    }

    #[test]
    fn stat_reports_size_and_a_directory_is_none() {
        let w = world();
        put(&w, "a/b.md", b"12345");
        let info = stat(&w.scope, "a/b.md").unwrap().unwrap();
        assert_eq!((info.path.as_str(), info.size), ("a/b.md", 5));
        assert_eq!(stat(&w.scope, "a").unwrap(), None);
    }

    #[test]
    fn mtime_ms_is_integer_ms_truncated() {
        // (mtime_ns, expected_ms) read back from Node: `fs.statSync(p, { bigint: true }).mtimeNs`
        // and `mtimeNs / 1000000n`, after setting the time (2026-12-16, macOS APFS).
        let pairs: [(i128, i64); 24] = [
            (0, 0),
            (1, 0),
            (999999, 0),
            (1000000, 1),
            (1499999, 1),
            (1500000, 1),
            (1234567891, 1234),
            (1700000000123456789, 1700000000123),
            (1700000000999999999, 1700000000999),
            (1609459200000000000, 1609459200000),
            (2147483647000000000, 2147483647000),
            (4102444800123456789, 4102444800123),
            (-1, 0),
            (-999999, 0),
            (-1000000, -1),
            (-1000001, -1),
            (-1500000, -1),
            (-1500001, -1),
            (-86400000000000, -86400000),
            (-123456789012345678, -123456789012),
            (-2208988800123456789, -2208988800123),
            (-1999999999, -1999),
            (1700000000000001007, 1700000000000),
            (-1700000000123456789, -1700000000123),
        ];
        for (ns, want) in pairs {
            let d = Duration::from_nanos(u64::try_from(ns.unsigned_abs()).unwrap());
            let t = if ns >= 0 {
                UNIX_EPOCH + d
            } else {
                UNIX_EPOCH - d
            };
            assert_eq!(mtime_ms(t), want, "ns {ns}");
        }
    }

    #[test]
    fn stat_mtime_ms_comes_from_the_real_file() {
        let w = world();
        put(&w, "a.md", b"x");
        let t = UNIX_EPOCH + Duration::new(1_700_000_000, 123_456_789);
        let f = std::fs::OpenOptions::new()
            .write(true)
            .open(w.root.join("a.md"))
            .unwrap();
        f.set_modified(t).unwrap();
        drop(f);
        let info = stat(&w.scope, "a.md").unwrap().unwrap();
        // File systems that store coarser times give a truncated value; derive the expectation
        // from the same file through std.
        let want = mtime_ms(
            std::fs::metadata(w.root.join("a.md"))
                .unwrap()
                .modified()
                .unwrap(),
        );
        assert_eq!(info.mtime_ms, want);
        assert!((1_700_000_000_000..=1_700_000_000_123).contains(&info.mtime_ms));
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_purana_folder_fails_closed() {
        use std::os::unix::fs::PermissionsExt;
        let w = world();
        put(&w, "a.md", b"hello");
        let purana = w.root.join(".purana");
        std::fs::create_dir_all(&purana).unwrap();
        std::fs::set_permissions(&purana, std::fs::Permissions::from_mode(0o000)).unwrap();
        let privileged = std::fs::read_dir(&purana).is_ok();
        let r = read(&w.scope, "a.md");
        let s = stat(&w.scope, "a.md");
        std::fs::set_permissions(&purana, std::fs::Permissions::from_mode(0o755)).unwrap();
        if privileged {
            eprintln!("skipped: running with privileges that ignore directory modes");
            return;
        }
        assert_eq!(r.unwrap_err().code(), "fs.outside_world");
        assert_eq!(s.unwrap_err().code(), "fs.outside_world");
    }

    #[cfg(unix)]
    #[test]
    fn stat_of_an_unreadable_file_returns_info() {
        use std::os::unix::fs::PermissionsExt;
        let w = world();
        put(&w, "locked.md", b"hello");
        let f = w.root.join("locked.md");
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o000)).unwrap();
        let privileged = std::fs::File::open(&f).is_ok();
        let s = stat(&w.scope, "locked.md");
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
        if privileged {
            eprintln!("skipped: running with privileges that ignore file modes");
            return;
        }
        let info = s.unwrap().unwrap();
        assert_eq!(info.size, 5);
    }

    #[test]
    fn directory_at_an_index_name_does_not_break_reads() {
        let w = world();
        put(&w, "a.md", b"hello");
        let purana = w.root.join(".purana");
        std::fs::create_dir_all(purana.join("index.sqlite-journal")).unwrap();
        std::fs::create_dir_all(purana.join("index.sqlite-wal")).unwrap();
        assert_eq!(read(&w.scope, "a.md").unwrap(), b"hello");
        assert_eq!(stat(&w.scope, "a.md").unwrap().unwrap().size, 5);
    }

    #[cfg(unix)]
    #[test]
    fn odd_entries_at_index_names_do_not_break_reads() {
        use std::os::unix::fs::PermissionsExt;
        let w = world();
        put(&w, "a.md", b"hello");
        let outside = w.root.parent().unwrap().join("outside.txt");
        std::fs::write(&outside, b"secret").unwrap();
        let purana = w.root.join(".purana");
        std::fs::create_dir_all(&purana).unwrap();
        let made = std::process::Command::new("mkfifo")
            .arg(purana.join("index.sqlite-journal"))
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(made, "mkfifo is needed for this test");
        std::os::unix::fs::symlink(&outside, purana.join("index.sqlite-shm")).unwrap();
        std::fs::write(purana.join("index.sqlite-wal"), b"w").unwrap();
        std::fs::set_permissions(
            purana.join("index.sqlite-wal"),
            std::fs::Permissions::from_mode(0o200),
        )
        .unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let root = w.root.clone();
        std::thread::spawn(move || {
            let scope = WorldScope::open(&root, None, &[]).unwrap();
            let r = (read(&scope, "a.md"), stat(&scope, "a.md"));
            let _ = tx.send(r);
        });
        let (r, s) = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("read hung on an odd entry at an index name");
        assert_eq!(r.unwrap(), b"hello");
        assert_eq!(s.unwrap().unwrap().size, 5);
    }

    #[test]
    fn ancestor_not_a_directory_fails_closed() {
        let w = world();
        put(&w, "People", b"a file");
        // On Windows the OS may report not found for a file used as a directory; the Windows job
        // decides that expectation.
        assert_eq!(code(read(&w.scope, "People/x.md")), "fs.outside_world");
    }

    #[test]
    fn stat_through_a_non_directory_ancestor_is_none() {
        let w = world();
        put(&w, "People", b"a file");
        assert_eq!(stat(&w.scope, "People/x.md").unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn stat_through_a_symlink_to_an_outside_file_reads_nothing() {
        let w = world();
        let outside = w.root.parent().unwrap().join("outside.txt");
        std::fs::write(&outside, b"secret").unwrap();
        std::os::unix::fs::symlink(&outside, w.root.join("link")).unwrap();
        let r = stat(&w.scope, "link/x");
        assert_eq!(r.unwrap_err().code(), "fs.outside_world");
        assert_eq!(code(read(&w.scope, "link/x")), "fs.outside_world");
        assert_eq!(std::fs::read(&outside).unwrap(), b"secret");
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_ancestor_fails_closed() {
        use std::os::unix::fs::PermissionsExt;
        let w = world();
        put(&w, "Locked/x.md", b"x");
        let dir = w.root.join("Locked");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        let privileged = std::fs::read_dir(&dir).is_ok();
        let r = read(&w.scope, "Locked/x.md");
        let s = stat(&w.scope, "Locked/x.md");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        if privileged {
            eprintln!("skipped: running with privileges that ignore directory modes");
            return;
        }
        assert_eq!(r.unwrap_err().code(), "fs.outside_world");
        assert_eq!(s.unwrap_err().code(), "fs.outside_world");
    }

    #[cfg(unix)]
    #[test]
    fn symlink_leaving_world_is_refused_for_read_and_stat() {
        let w = world();
        let outside = w.root.parent().unwrap().join("Outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("o.md"), b"secret").unwrap();
        std::os::unix::fs::symlink(&outside, w.root.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.join("o.md"), w.root.join("file-link")).unwrap();
        for rel in ["link/o.md", "file-link"] {
            assert_eq!(code(read(&w.scope, rel)), "fs.outside_world", "{rel}");
            assert_eq!(
                stat(&w.scope, rel).unwrap_err().code(),
                "fs.outside_world",
                "{rel}"
            );
        }
    }

    #[cfg(windows)]
    fn outside_with_file(w: &World) -> PathBuf {
        let outside = w.root.parent().unwrap().join("Outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("o.md"), b"secret").unwrap();
        outside
    }

    #[cfg(windows)]
    #[test]
    fn windows_directory_symlink_leaving_world_is_refused_for_read_and_stat() {
        let w = world();
        let outside = outside_with_file(&w);
        if std::os::windows::fs::symlink_dir(&outside, w.root.join("link")).is_err() {
            eprintln!("skipped (gap): directory symlinks need a privilege this runner lacks");
            return;
        }
        assert_eq!(code(read(&w.scope, "link/o.md")), "fs.outside_world");
        assert_eq!(
            stat(&w.scope, "link/o.md").unwrap_err().code(),
            "fs.outside_world"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_junction_leaving_world_is_refused_for_read_and_stat() {
        let w = world();
        let outside = outside_with_file(&w);
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(w.root.join("link"))
            .arg(&outside)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(made, "mklink /J must work without privileges");
        assert_eq!(code(read(&w.scope, "link/o.md")), "fs.outside_world");
        assert_eq!(
            stat(&w.scope, "link/o.md").unwrap_err().code(),
            "fs.outside_world"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_staying_inside_is_allowed() {
        let w = world();
        put(&w, "Real/a.md", b"inside");
        std::os::unix::fs::symlink("Real", w.root.join("Alias")).unwrap();
        assert_eq!(read(&w.scope, "Alias/a.md").unwrap(), b"inside");
        assert!(stat(&w.scope, "Alias/a.md").unwrap().is_some());
    }

    /// 8.3 names, only where the real `dir /x` listings show them; otherwise a gap.
    #[cfg(windows)]
    fn short_names_are_refused(w: &World) {
        let listing_of = |p: std::path::PathBuf| {
            std::process::Command::new("cmd")
                .arg("/c")
                .arg("dir")
                .arg("/x")
                .arg(p)
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).to_uppercase())
                .unwrap_or_default()
        };
        if !listing_of(w.root.clone()).contains("PURANA~1") {
            eprintln!("skipped (gap): 8.3 short names are not enabled on this volume");
            return;
        }
        if !listing_of(w.root.join(".purana")).contains("INDEX~1.SQL") {
            eprintln!("skipped (gap): the index has no 8.3 short name here");
            return;
        }
        assert_eq!(
            code(read(&w.scope, "PURANA~1/INDEX~1.SQL")),
            "fs.reserved_path"
        );
        assert_eq!(
            stat(&w.scope, "PURANA~1/INDEX~1.SQL").unwrap_err().code(),
            "fs.reserved_path"
        );
    }

    #[test]
    fn reserved_paths_are_refused() {
        let w = world();
        with_index(&w);
        let names = [
            ".purana/index.sqlite",
            ".purana/index.sqlite-wal",
            ".purana/index.sqlite-shm",
            ".purana/index.sqlite-journal",
            ".PURANA/INDEX.SQLITE",
            ".purana/index.sqlite::$DATA",
        ];
        for rel in names {
            assert_eq!(code(read(&w.scope, rel)), "fs.reserved_path", "{rel}");
            assert_eq!(
                stat(&w.scope, rel).unwrap_err().code(),
                "fs.reserved_path",
                "{rel}"
            );
        }
        #[cfg(windows)]
        short_names_are_refused(&w);
        // A case-folding file system (APFS) opens the long-s form as the index itself.
        let long_s = Path::new(&w.root)
            .join(".purana")
            .join("index.\u{17f}qlite");
        if std::fs::metadata(&long_s).is_ok() {
            assert_eq!(
                code(read(&w.scope, ".purana/index.\u{17f}qlite")),
                "fs.reserved_path"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_alias_to_the_index_is_refused() {
        let w = world();
        with_index(&w);
        std::os::unix::fs::symlink(".purana/index.sqlite", w.root.join("idx")).unwrap();
        assert_eq!(code(read(&w.scope, "idx")), "fs.reserved_path");
        assert_eq!(
            stat(&w.scope, "idx").unwrap_err().code(),
            "fs.reserved_path"
        );
    }

    #[test]
    fn hard_link_alias_to_the_index_is_refused() {
        let w = world();
        with_index(&w);
        if std::fs::hard_link(w.root.join(".purana/index.sqlite"), w.root.join("alias")).is_err() {
            eprintln!("skipped: hard links are not available");
            return;
        }
        assert_eq!(code(read(&w.scope, "alias")), "fs.reserved_path");
        assert_eq!(
            stat(&w.scope, "alias").unwrap_err().code(),
            "fs.reserved_path"
        );
        assert_eq!(code(link_count(&w.scope, "alias")), "fs.reserved_path");
    }

    #[test]
    fn index_created_after_the_scope_opens_is_still_protected() {
        let w = world();
        assert_eq!(
            read(&w.scope, "plain.md").unwrap_err().code(),
            "fs.not_found"
        );
        for name in ["index.sqlite", "index.sqlite-wal"] {
            put(&w, &format!(".purana/{name}"), b"x");
            let alias = format!("alias-{name}");
            if std::fs::hard_link(w.root.join(".purana").join(name), w.root.join(&alias)).is_err() {
                eprintln!("skipped: hard links are not available");
                return;
            }
            assert_eq!(code(read(&w.scope, &alias)), "fs.reserved_path", "{name}");
        }
    }

    #[test]
    fn reset_then_alias_is_refused() {
        let w = world();
        with_index(&w);
        let index = w.root.join(".purana/index.sqlite");
        if std::fs::hard_link(&index, w.root.join("one")).is_err() {
            eprintln!("skipped: hard links are not available");
            return;
        }
        assert_eq!(code(read(&w.scope, "one")), "fs.reserved_path");
        std::fs::remove_file(&index).unwrap();
        std::fs::write(&index, b"new").unwrap();
        std::fs::hard_link(&index, w.root.join("two")).unwrap();
        assert_eq!(code(read(&w.scope, "two")), "fs.reserved_path");
        // The old alias now points at an ordinary file again.
        assert_eq!(read(&w.scope, "one").unwrap(), b"idx");
    }

    #[test]
    fn link_count_reports_two_for_a_hard_link() {
        let w = world();
        put(&w, "a.md", b"x");
        assert_eq!(link_count(&w.scope, "a.md").unwrap(), 1);
        if std::fs::hard_link(w.root.join("a.md"), w.root.join("b.md")).is_err() {
            eprintln!("skipped: hard links are not available");
            return;
        }
        assert_eq!(link_count(&w.scope, "a.md").unwrap(), 2);
        assert_eq!(code(link_count(&w.scope, "gone.md")), "fs.not_found");
    }

    #[test]
    fn read_over_cap_fails() {
        let w = world();
        put(&w, "big.md", &[7u8; 10]);
        assert_eq!(read_capped(&w.scope, "big.md", 10).unwrap().len(), 10);
        assert_eq!(
            read_capped(&w.scope, "big.md", 9).unwrap_err(),
            FsError::Io(ErrorKind::FileTooLarge)
        );
    }

    #[test]
    fn bad_paths_are_outside_the_world() {
        let w = world();
        for rel in ["", "/abs", "../x", "a//b", "a/../b"] {
            assert_eq!(code(read(&w.scope, rel)), "fs.outside_world", "{rel:?}");
        }
    }

    fn paths(v: Vec<FileInfo>) -> Vec<String> {
        v.into_iter().map(|f| f.path).collect()
    }

    #[test]
    fn list_includes_dot_entries_and_temp_files() {
        let w = world();
        put(&w, ".purana/x", b"1");
        put(&w, ".obsidian/y", b"2");
        put(&w, "People/.hidden.md", b"3");
        put(&w, ".a.md.purana-tmp-1", b"4");
        assert_eq!(
            paths(list(&w.scope, "").unwrap()),
            [
                ".a.md.purana-tmp-1",
                ".obsidian/y",
                ".purana/x",
                "People/.hidden.md"
            ]
        );
    }

    #[test]
    fn list_order_is_per_directory_depth_first() {
        let w = world();
        put(&w, "a/b.md", b"1");
        put(&w, "a.md", b"2");
        assert_eq!(paths(list(&w.scope, "").unwrap()), ["a/b.md", "a.md"]);
    }

    #[cfg(unix)]
    #[test]
    fn list_skips_all_symlinks() {
        let w = world();
        put(&w, "Real/r.md", b"1");
        let outside = w._tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("o.md"), b"o").unwrap();
        std::os::unix::fs::symlink(&outside, w.root.join("out-dir")).unwrap();
        std::os::unix::fs::symlink(outside.join("o.md"), w.root.join("out-file")).unwrap();
        std::os::unix::fs::symlink("Real", w.root.join("in-dir")).unwrap();
        std::os::unix::fs::symlink("Real/r.md", w.root.join("in-file")).unwrap();
        assert_eq!(paths(list(&w.scope, "").unwrap()), ["Real/r.md"]);
    }

    #[test]
    fn list_is_recursive_posix_relative() {
        let w = world();
        put(&w, "A/B/c.md", b"123");
        put(&w, "A/d.md", b"1");
        let all = list(&w.scope, "").unwrap();
        assert_eq!(paths(all.clone()), ["A/B/c.md", "A/d.md"]);
        assert_eq!(all[0].size, 3);
        assert_eq!(paths(list(&w.scope, "A").unwrap()), ["A/B/c.md", "A/d.md"]);
        assert_eq!(paths(list(&w.scope, "A/B").unwrap()), ["A/B/c.md"]);
    }

    #[test]
    fn list_order_is_utf16_not_utf8() {
        let w = world();
        let tilde = "\u{ff5e}.md";
        let wave = "\u{1f30a}.md";
        put(&w, tilde, b"1");
        put(&w, wave, b"2");
        assert_eq!(wave.encode_utf16().next(), Some(0xd83c));
        assert_eq!(tilde.cmp(wave), Ordering::Less);
        assert_eq!(utf16_cmp(tilde, wave), Ordering::Greater);
        assert_eq!(paths(list(&w.scope, "").unwrap()), [wave, tilde]);
    }

    #[test]
    fn list_works_under_unicode_and_space_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = crate::canonical_dir(tmp.path())
            .unwrap()
            .join("Th\u{e9} Shattered Coast");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a.md"), b"x").unwrap();
        let scope = WorldScope::open(&root, None, &[]).unwrap();
        assert_eq!(paths(list(&scope, "").unwrap()), ["a.md"]);
    }

    #[test]
    fn list_of_missing_dir_is_empty() {
        let w = world();
        assert!(list(&w.scope, "Nowhere").unwrap().is_empty());
        assert!(list(&w.scope, "Nowhere/Deeper").unwrap().is_empty());
    }

    #[test]
    fn list_of_a_file_or_escaping_path_fails_closed() {
        let w = world();
        put(&w, "a.md", b"x");
        assert_eq!(code(list(&w.scope, "a.md")), "fs.outside_world");
        assert_eq!(code(list(&w.scope, "../x")), "fs.outside_world");
    }

    #[cfg(unix)]
    #[test]
    fn list_includes_files_with_unportable_existing_names() {
        let w = world();
        put(&w, "a:b.md", b"x");
        assert_eq!(paths(list(&w.scope, "").unwrap()), ["a:b.md"]);
    }

    #[cfg(windows)]
    #[test]
    fn windows_reparse_points_are_skipped_by_list() {
        let w = world();
        put(&w, "Real/r.md", b"1");
        let outside = w._tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("o.md"), b"o").unwrap();
        if std::os::windows::fs::symlink_dir(&outside, w.root.join("link")).is_err() {
            eprintln!("skipped (gap): directory symlinks need a privilege this runner lacks");
        }
        let junction = w.root.join("junction");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .output();
        if !matches!(&made, Ok(o) if o.status.success()) {
            eprintln!("skipped (gap): could not create a junction");
        }
        assert_eq!(paths(list(&w.scope, "").unwrap()), ["Real/r.md"]);
    }
}
