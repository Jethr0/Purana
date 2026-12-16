// SPDX-License-Identifier: AGPL-3.0-or-later
//! The open world root: one `cap_std` directory handle plus the canonical paths used to refuse
//! unsafe roots. The two functions that open or resolve paths ambiently live here, by name.
//!
//! Findings for the pinned `cap-std` / `cap-fs-ext` 4.0.3 (plan 1 Task 8 Steps 1 and 2):
//! - Licences: `cargo deny check licenses` passes for cap-std, cap-fs-ext and their dependencies
//!   with the existing allowlist (no change).
//! - (a) A symlink inside the directory that points outside it is refused by `Dir::open` and
//!   `Dir::open_dir` (test `dir_refuses_a_symlink_leaving_the_root`, Unix).
//! - (b) `..` is refused (test `dir_refuses_dot_dot`).
//! - (c) On Linux cap-primitives calls `openat2` with `RESOLVE_BENEATH` and falls back to a
//!   per-segment walk only when the kernel answers `ENOSYS`
//!   (`cap-primitives/src/rustix/linux/fs/open_impl.rs`); macOS and the BSDs use the
//!   per-segment walk.
//! - (d) Windows: a directory symlink and a junction that point outside the root are refused, and
//!   so is `..`. Proven by the Task 6 probe: all seven checks passed on windows-latest, run
//!   <https://github.com/Jethr0/Purana/actions/runs/49448415181>, runner image 20261207.335.1,
//!   cap-std 4.0.3, cap-fs-ext 4.0.3. The contract suite on Windows (plan 3) runs later.
//!
//! Aliases: on Unix the home and refused rules also compare file identities (device and inode)
//! after canonicalising, so a macOS firmlink form (`/System/Volumes/Data/Users/...`) or a Linux
//! bind mount of the same folder is refused too. A mount point (device differs from its parent's,
//! such as `/System/Volumes/Data`) is a file-system root and is refused. Only the macOS firmlink
//! form is exercised by tests; a Linux bind mount needs privileges a test cannot assume.
//! On Windows the verbatim half of the symlink-or-UNC test has not run anywhere yet (gap until
//! the Windows job runs it); on Unix that test passes through the identity check as well.
//!
//! Known gaps: a Linux bind mount inside a non-aliased ancestor has the same shape as the macOS
//! data-volume ancestor case (root contains a bind mount of a refused folder) and is not
//! detected; a Windows volume mounted on a folder is not refused. Later task: on Windows there
//! is no file-identity comparison yet, so a refused folder given through a real UNC alias such
//! as `\\localhost\C$\...` is not detected (the same comparison, using the volume serial and
//! file index, will close it), and a refused entry under a dangling symlink is not resolved
//! through the link.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use cap_std::fs::Dir;

use crate::FsError;

/// An open world: the root directory handle and the canonical paths kept for refusal checks only.
/// They are never returned in errors. It holds no file identities: reads take them on every call.
pub struct WorldScope {
    root: Dir,
    #[allow(
        dead_code,
        reason = "kept for later tasks that need the canonical root"
    )]
    root_path: PathBuf,
    home: Option<PathBuf>,
    refused: Vec<PathBuf>,
}

fn io_err(e: &std::io::Error) -> FsError {
    match e.kind() {
        ErrorKind::NotFound => FsError::NotFound(String::new()),
        kind => FsError::Io(kind),
    }
}

/// Removes the Windows verbatim prefix only for the disk and UNC kinds (`\\?\C:\x` becomes
/// `C:\x`, `\\?\UNC\h\s` becomes `\\h\s`) so that every path is compared in the same form.
/// Works on the wide units, so a name that is not valid Unicode is handled too. No-op elsewhere.
/// Every other verbatim kind (`\\?\GLOBALROOT`, `\\?\Volume{...}`) is left untouched, and
/// `has_verbatim_prefix` is the fail-closed backstop that refuses it.
fn normalise(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        use std::path::{Component, Prefix};
        let kind = match p.components().next() {
            Some(Component::Prefix(pc)) => pc.kind(),
            _ => return p,
        };
        let w: Vec<u16> = p.as_os_str().encode_wide().collect();
        match kind {
            Prefix::VerbatimUNC(..) => {
                let unc: Vec<u16> = r"\\?\UNC\".encode_utf16().collect();
                if let Some(rest) = w.strip_prefix(unc.as_slice()) {
                    let mut out = vec![u16::from(b'\\'); 2];
                    out.extend_from_slice(rest);
                    return PathBuf::from(OsString::from_wide(&out));
                }
            }
            Prefix::VerbatimDisk(_) => {
                let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
                if let Some(rest) = w.strip_prefix(verbatim.as_slice()) {
                    return PathBuf::from(OsString::from_wide(rest));
                }
            }
            _ => {}
        }
    }
    p
}

/// True when the path still carries a Windows verbatim prefix after `normalise`.
fn has_verbatim_prefix(p: &Path) -> bool {
    matches!(
        p.components().next(),
        Some(std::path::Component::Prefix(pc)) if pc.kind().is_verbatim()
    )
}

/// Resolves a path to its canonical form. A missing path is `fs.not_found` with an empty path.
#[allow(
    clippy::disallowed_methods,
    reason = "one of the two ambient path resolutions of the crate; the result is a canonical path"
)]
pub fn canonical_dir(path: &Path) -> Result<PathBuf, FsError> {
    std::fs::canonicalize(path)
        .map(normalise)
        .map_err(|e| io_err(&e))
}

/// The form used to open a canonical path: the verbatim prefix put back on Windows, so Win32
/// name rewriting (a trailing dot or space) cannot select another folder. Unchanged elsewhere.
fn openable(p: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let w: Vec<u16> = p.as_os_str().encode_wide().collect();
        let head: Vec<u16> = if w.starts_with(&[u16::from(b'\\'); 2]) {
            r"\\?\UNC".encode_utf16().collect()
        } else {
            r"\\?\".encode_utf16().collect()
        };
        let skip = if w.starts_with(&[u16::from(b'\\'); 2]) {
            1
        } else {
            0
        };
        let mut out = head;
        out.extend_from_slice(&w[skip..]);
        PathBuf::from(OsString::from_wide(&out))
    }
    #[cfg(not(windows))]
    {
        p.to_path_buf()
    }
}

/// Opens a directory by ambient path. The only ambient open in the crate.
#[allow(
    clippy::disallowed_methods,
    reason = "the one ambient open of a directory handle; everything after it is confined"
)]
pub fn open_ambient_dir(path: &Path) -> Result<Dir, FsError> {
    Dir::open_ambient_dir(path, cap_std::ambient_authority()).map_err(|e| io_err(&e))
}

/// Canonicalises a path that may not exist yet: the longest existing ancestor is resolved and
/// the missing tail is appended. A missing tail containing `..` cannot be resolved lexically
/// with certainty, so it is refused. Any other error (a path component that is not a folder, or
/// permission denied) is returned as an I/O error, so it blocks opening every world while that
/// config path is unreadable: closed, but the caller sees `io.other`, not `world.root_refused`.
/// A `.` is dropped by `Path::components` and so resolves
/// lexically (correctly).
fn canonical_lenient(path: &Path) -> Result<PathBuf, FsError> {
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    let mut cur = path;
    loop {
        match canonical_dir(cur) {
            Ok(mut resolved) => {
                for part in tail.iter().rev() {
                    resolved.push(part);
                }
                return Ok(resolved);
            }
            Err(FsError::NotFound(_)) => match (cur.parent(), cur.file_name()) {
                (Some(parent), Some(name)) => {
                    tail.push(name);
                    cur = parent;
                }
                // No existing ancestor (for example a drive or mount that does not exist), or
                // a path ending in `..`.
                _ => return Err(refuse()),
            },
            Err(e) => return Err(e),
        }
    }
}

/// The (device, inode) of an existing directory, read through a `cap_std` handle. `None` when
/// the path does not exist or is not a directory, and always `None` off Unix (see the known
/// gaps in the module comment).
fn file_id(p: &Path) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use cap_std::fs::MetadataExt;
        let m = open_ambient_dir(p).ok()?.dir_metadata().ok()?;
        Some((m.dev(), m.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = p;
        None
    }
}

/// The identities of a path and of each of its existing ancestors.
fn id_chain(p: &Path) -> Vec<(u64, u64)> {
    p.ancestors().filter_map(file_id).collect()
}

/// True when the root is the root of a file system: a mount point, whose device differs from
/// its parent's (for example `/System/Volumes/Data` or `/Volumes/X`). Always false off Unix,
/// where the plain `parent().is_none()` check covers drive roots.
fn is_mount_point(root: &Path) -> bool {
    match (file_id(root), root.parent().and_then(file_id)) {
        (Some(r), Some(p)) => r.0 != p.0,
        _ => false,
    }
}

/// The macOS data-volume form of an absolute path (`/Users/x` becomes
/// `/System/Volumes/Data/Users/x`), compared lexically. `None` elsewhere.
fn data_volume_alias(p: &Path) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let rel = p.strip_prefix("/").ok()?;
    Some(Path::new("/System/Volumes/Data").join(rel))
}

/// True when the root is another view of a whole file system that holds the home or a refused
/// folder (macOS `/System/Volumes/Data`, whose device matches its parent's): the same relative
/// path under the root has the identity of the real one. Also true when the root is an ancestor
/// of the data-volume form of the home or of a refused folder (`/System/Volumes`, `/System`),
/// which reaches them through the firmlink. That test compares identities, so the macOS
/// `/.nofollow/` spelling of the same folder is caught too. The alias form is stricter than the
/// canonical form: for home `/Users/u` it refuses `/System/Volumes/Data/Users`, though the plain
/// `/Users` is refused only when a refused entry lies under it. A root inside the alias of a
/// refused folder needs no branch of its own: the identity check in `aliases_refusal` covers it.
fn mirrors_filesystem(
    root: &Path,
    root_id: (u64, u64),
    home: Option<&Path>,
    refused: &[PathBuf],
) -> bool {
    let ancestor_of_alias = home
        .into_iter()
        .chain(refused.iter().map(PathBuf::as_path))
        .filter_map(data_volume_alias)
        .any(|alias| alias.starts_with(root) || id_chain(&alias).contains(&root_id));
    if ancestor_of_alias {
        return true;
    }
    home.into_iter()
        .chain(refused.iter().map(PathBuf::as_path))
        .any(|p| {
            let Some(anchor) = p
                .ancestors()
                .find(|a| a.parent().is_some() && file_id(a).is_some())
            else {
                return false;
            };
            let Ok(rel) = anchor.strip_prefix("/") else {
                return false;
            };
            file_id(&root.join(rel)) == file_id(anchor)
        })
}

/// True when file identities show that the root is the home folder, or is inside or contains a
/// refused folder, though the canonical paths differ (firmlink or bind-mount alias). A refused
/// entry that does not exist yet still counts through its existing ancestors. Where identities
/// exist (Unix) and an existing path cannot be identified (for example an unreadable folder),
/// the answer is refuse.
fn aliases_refusal(root: &Path, home: Option<&Path>, refused: &[PathBuf]) -> bool {
    if !cfg!(unix) {
        return false;
    }
    // A root that cannot be identified is left to the open that follows, which reports why.
    let Some(root_id) = file_id(root) else {
        return false;
    };
    if mirrors_filesystem(root, root_id, home, refused) {
        return true;
    }
    if home.and_then(file_id) == Some(root_id) {
        return true;
    }
    let root_chain = id_chain(root);
    refused.iter().any(|r| match file_id(r) {
        Some(rid) => root_chain.contains(&rid) || id_chain(r).contains(&root_id),
        None => {
            // Missing: judged through its existing ancestors. Existing but unidentifiable:
            // fail closed.
            canonical_dir(r).is_ok() || id_chain(r).contains(&root_id)
        }
    })
}

fn refuse() -> FsError {
    FsError::OutsideWorld(String::new())
}

impl WorldScope {
    /// Opens `root` as a world. Refuses (as `fs.outside_world`) a file-system root, the home
    /// folder itself, any path in `refused` (entries must be folders), a root inside one of them
    /// and a root that contains one. Nothing here reads the environment.
    pub fn open(
        root: &Path,
        home: Option<&Path>,
        refused: &[PathBuf],
    ) -> Result<WorldScope, FsError> {
        // Every path must be absolute. A relative root would be resolved against the process
        // working directory, which nothing here may read; the root comes from a native dialog,
        // so it is always absolute. (An earlier version resolved a relative root; it is refused
        // now to match home and the refused entries.)
        if !root.is_absolute()
            || home.is_some_and(|h| !h.is_absolute())
            || refused.iter().any(|r| !r.is_absolute())
        {
            return Err(refuse());
        }
        let root_path = canonical_dir(root)?;
        let home = home.map(canonical_lenient).transpose()?;
        let refused = refused
            .iter()
            .map(|p| canonical_lenient(p))
            .collect::<Result<Vec<_>, _>>()?;

        if has_verbatim_prefix(&root_path)
            || home.as_deref().is_some_and(has_verbatim_prefix)
            || refused.iter().any(|r| has_verbatim_prefix(r))
        {
            return Err(refuse());
        }
        if root_path.parent().is_none() || is_mount_point(&root_path) {
            return Err(refuse());
        }
        if home.as_deref() == Some(root_path.as_path()) {
            return Err(refuse());
        }
        for r in &refused {
            if root_path.starts_with(r) || r.starts_with(&root_path) {
                return Err(refuse());
            }
        }

        if aliases_refusal(&root_path, home.as_deref(), &refused) {
            return Err(refuse());
        }

        // Known window: a component could be swapped for a symlink between the checks above and
        // this open. The verbatim form is opened on Windows (see `openable`).
        let root = open_ambient_dir(&openable(&root_path))?;
        Ok(WorldScope {
            root,
            root_path,
            home,
            refused,
        })
    }

    /// The home and refused paths, canonical, for the refusal checks of Task 14.
    #[allow(dead_code, reason = "used by Task 14")]
    pub(crate) fn refusal_inputs(&self) -> (Option<&Path>, &[PathBuf]) {
        (self.home.as_deref(), &self.refused)
    }

    /// The open root directory handle.
    #[allow(dead_code, reason = "used by Tasks 9 to 14")]
    pub(crate) fn root_dir(&self) -> &Dir {
        &self.root
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::disallowed_methods, clippy::print_stderr)]
    use super::*;
    use std::fs;

    /// A temp folder with a `My Worlds/C\u{f4}te Bris\u{e9}e` base, as the spec's fixtures use.
    fn base() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("My Worlds").join("C\u{f4}te Bris\u{e9}e");
        fs::create_dir_all(&base).unwrap();
        (tmp, base)
    }

    fn dir(p: &Path) -> PathBuf {
        fs::create_dir_all(p).unwrap();
        p.to_path_buf()
    }

    fn fs_root() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from("C:\\")
        } else {
            PathBuf::from("/")
        }
    }

    #[test]
    fn open_refuses_filesystem_root() {
        let err = WorldScope::open(&fs_root(), None, &[]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_refuses_home_folder_itself() {
        let (_t, b) = base();
        let home = dir(&b.join("home"));
        let err = WorldScope::open(&home, Some(&home), &[]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_accepts_a_subfolder_of_home() {
        let (_t, b) = base();
        let home = dir(&b.join("home"));
        let world = dir(&home.join("Worlds").join("Shattered Coast"));
        assert!(WorldScope::open(&world, Some(&home), &[]).is_ok());
    }

    #[test]
    fn open_refuses_listed_folder() {
        let (_t, b) = base();
        let cfg = dir(&b.join("config"));
        let err = WorldScope::open(&cfg, None, std::slice::from_ref(&cfg))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_refuses_a_root_that_contains_a_listed_folder() {
        let (_t, b) = base();
        let cfg = dir(&b.join("world").join("config"));
        let err = WorldScope::open(&b.join("world"), None, &[cfg])
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_refuses_a_root_that_contains_a_listed_folder_not_yet_created() {
        let (_t, b) = base();
        let world = dir(&b.join("world"));
        let cfg = world.join("config").join("purana");
        let err = WorldScope::open(&world, None, &[cfg]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_refuses_a_root_inside_a_listed_folder() {
        let (_t, b) = base();
        let cfg = dir(&b.join("config"));
        let world = dir(&cfg.join("worlds").join("w"));
        let err = WorldScope::open(&world, None, &[cfg]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn open_refuses_a_listed_folder_given_through_a_symlink_or_unc_form() {
        let (_t, b) = base();
        let cfg = dir(&b.join("config"));
        let world = dir(&cfg.join("w"));
        #[cfg(unix)]
        {
            let alias = b.join("alias");
            std::os::unix::fs::symlink(&cfg, &alias).unwrap();
            let err = WorldScope::open(&world, None, &[alias]).err().unwrap();
            assert_eq!(err.code(), "fs.outside_world");
        }
        #[cfg(windows)]
        {
            let verbatim = PathBuf::from(format!("\\\\?\\{}", cfg.display()));
            let err = WorldScope::open(&world, None, &[verbatim]).err().unwrap();
            assert_eq!(err.code(), "fs.outside_world");
            // A plain sibling root with a verbatim-form entry is accepted: stripping works and
            // the verbatim guard does not refuse everything.
            let sibling = dir(&b.join("sibling"));
            let verbatim = PathBuf::from(format!("\\\\?\\{}", cfg.display()));
            assert!(WorldScope::open(&sibling, None, &[verbatim]).is_ok());
        }
    }

    #[test]
    fn open_works_under_unicode_and_space_root() {
        let (_t, b) = base();
        let world = dir(&b.join("world"));
        let scope = WorldScope::open(&world, None, &[]).unwrap();
        assert!(scope.root_dir().metadata(".").unwrap().is_dir());
    }

    #[test]
    fn open_missing_root_is_not_found() {
        let (_t, b) = base();
        let err = WorldScope::open(&b.join("nope"), None, &[]).err().unwrap();
        assert_eq!(err, FsError::NotFound(String::new()));
        assert!(!format!("{err} {err:?}").contains("nope"));
    }

    #[test]
    fn open_refuses_a_file_as_root() {
        let (_t, b) = base();
        let f = b.join("file.md");
        fs::write(&f, "x").unwrap();
        let err = WorldScope::open(&f, None, &[]).err().unwrap();
        #[cfg(unix)]
        assert_eq!(err, FsError::Io(ErrorKind::NotADirectory));
        #[cfg(not(unix))]
        assert!(matches!(err, FsError::Io(_)), "{err:?}");
    }

    #[test]
    fn open_refuses_a_relative_root() {
        // `src` exists under cargo's test working directory (the crate folder).
        let err = WorldScope::open(Path::new("src"), None, &[]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    /// macOS firmlink: `/System/Volumes/Data/<p>` is the same directory as `<p>` but realpath
    /// does not fold it. The refusal rules compare file identities as well.
    #[cfg(target_os = "macos")]
    fn data_alias(p: &Path) -> Option<PathBuf> {
        let alias = PathBuf::from("/System/Volumes/Data").join(p.strip_prefix("/").unwrap());
        alias.exists().then_some(alias)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn open_refuses_home_given_through_a_firmlink_alias() {
        let (_t, b) = base();
        let home = canonical_dir(&dir(&b.join("home"))).unwrap();
        let Some(alias) = data_alias(&home) else {
            eprintln!("skipped: /System/Volumes/Data is absent on this host");
            return;
        };
        let err = WorldScope::open(&alias, Some(&home), &[]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
        // A real subfolder of home through the alias is still accepted.
        let world = dir(&home.join("Worlds"));
        let alias = data_alias(&world).unwrap();
        assert!(WorldScope::open(&alias, Some(&home), &[]).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn open_refuses_a_root_in_a_refused_folder_given_through_a_firmlink_alias() {
        let (_t, b) = base();
        let cfg = canonical_dir(&dir(&b.join("config"))).unwrap();
        let world = canonical_dir(&dir(&cfg.join("worlds").join("w"))).unwrap();
        let Some(alias) = data_alias(&world) else {
            eprintln!("skipped: /System/Volumes/Data is absent on this host");
            return;
        };
        let err = WorldScope::open(&alias, None, std::slice::from_ref(&cfg))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
        // And a root that contains the refused folder, given through the alias.
        let parent = canonical_dir(&b).unwrap();
        let alias = data_alias(&parent).unwrap();
        let err = WorldScope::open(&alias, None, std::slice::from_ref(&cfg))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn open_refuses_a_root_containing_a_missing_refused_folder_through_a_firmlink_alias() {
        let (_t, b) = base();
        let b = canonical_dir(&b).unwrap();
        let missing = b.join("purana-probe-missing");
        let Some(alias) = data_alias(&b) else {
            eprintln!("skipped: /System/Volumes/Data is absent on this host");
            return;
        };
        let err = WorldScope::open(&alias, None, std::slice::from_ref(&missing))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
        let alias = data_alias(b.parent().unwrap()).unwrap();
        let err = WorldScope::open(&alias, None, std::slice::from_ref(&missing))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn open_refuses_the_data_volume_root() {
        let data = Path::new("/System/Volumes/Data");
        if !data.exists() {
            eprintln!("skipped: /System/Volumes/Data is absent on this host");
            return;
        }
        let (_t, b) = base();
        let cfg = canonical_dir(&b).unwrap().join("config");
        let err = WorldScope::open(data, None, &[cfg]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn open_refuses_an_ancestor_of_the_data_volume() {
        if !Path::new("/System/Volumes/Data").exists() {
            eprintln!("skipped: /System/Volumes/Data is absent on this host");
            return;
        }
        let (_t, b) = base();
        let b = canonical_dir(&b).unwrap();
        let cfg = dir(&b.join("config"));
        let home = dir(&b.join("home"));
        let cases: [(&str, Option<&Path>, &[PathBuf]); 3] = [
            ("home and refused", Some(&home), std::slice::from_ref(&cfg)),
            ("refused", None, std::slice::from_ref(&cfg)),
            ("home", Some(&home), &[]),
        ];
        for root in [
            "/System/Volumes",
            "/System",
            "/.nofollow/System/Volumes",
            "/.nofollow/System",
        ] {
            for (label, h, refused) in cases {
                let Err(err) = WorldScope::open(Path::new(root), h, refused) else {
                    panic!("{root} with {label} must be refused");
                };
                assert_eq!(err.code(), "fs.outside_world", "{root} with {label}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn open_refuses_a_mount_point_root() {
        // /dev is a mount point on Linux and macOS; skip where it is not.
        let dev = Path::new("/dev");
        let (Some(a), Some(b)) = (file_id(dev), file_id(Path::new("/"))) else {
            eprintln!("skipped: /dev cannot be identified on this host");
            return;
        };
        if a.0 == b.0 {
            eprintln!("skipped: /dev is not a mount point on this host");
            return;
        }
        let err = WorldScope::open(dev, None, &[]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[cfg(windows)]
    #[test]
    fn normalise_strips_only_disk_and_unc_verbatim_prefixes() {
        assert!(has_verbatim_prefix(&normalise(PathBuf::from(
            r"\\?\GLOBALROOT\Device\X"
        ))));
        assert!(has_verbatim_prefix(&normalise(PathBuf::from(
            r"\\?\Volume{0}\x"
        ))));
        assert!(!has_verbatim_prefix(&normalise(PathBuf::from(r"\\?\C:\x"))));
        assert_eq!(
            normalise(PathBuf::from(r"\\?\UNC\h\s\x")),
            PathBuf::from(r"\\h\s\x")
        );
    }

    #[test]
    fn open_refuses_relative_paths() {
        let (_t, b) = base();
        let world = dir(&b.join("world"));
        let rel = PathBuf::from("relative");
        for (root, home, refused) in [
            (world.clone(), Some(rel.clone()), vec![]),
            (world.clone(), None, vec![rel.clone()]),
        ] {
            let err = WorldScope::open(&root, home.as_deref(), &refused)
                .err()
                .unwrap();
            assert_eq!(err.code(), "fs.outside_world");
        }
    }

    #[test]
    fn open_refuses_a_listed_path_with_dot_dot_in_its_missing_part() {
        let (_t, b) = base();
        let world = dir(&b.join("world").join("config"));
        let world = world.parent().unwrap().to_path_buf();
        let listed = b.join("missing").join("..").join("world").join("config");
        let err = WorldScope::open(&world, None, &[listed]).err().unwrap();
        assert_eq!(err.code(), "fs.outside_world");
        let ends_with_dots = b.join("missing").join("..");
        let err = WorldScope::open(&world, None, &[ends_with_dots])
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[cfg(windows)]
    #[test]
    fn open_refuses_a_root_with_a_lone_surrogate_under_a_listed_folder() {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;
        let (_t, b) = base();
        let cfg = dir(&b.join("config"));
        let name = OsString::from_wide(&[0x77, 0xD800, 0x78]);
        let world = dir(&cfg.join(name));
        let err = WorldScope::open(&world, None, std::slice::from_ref(&cfg))
            .err()
            .unwrap();
        assert_eq!(err.code(), "fs.outside_world");
    }

    #[test]
    fn refusal_inputs_hold_the_canonical_paths() {
        let (_t, b) = base();
        let home = dir(&b.join("home"));
        let cfg = dir(&b.join("config"));
        let world = dir(&b.join("world"));
        let scope = WorldScope::open(&world, Some(&home), std::slice::from_ref(&cfg)).unwrap();
        let (h, r) = scope.refusal_inputs();
        let want_home = canonical_dir(&home).unwrap();
        let want_cfg = canonical_dir(&cfg).unwrap();
        assert_eq!(h, Some(want_home.as_path()));
        assert_eq!(r, std::slice::from_ref(&want_cfg));
        // Independent of `canonical_dir`: absolute, the right leaf, and no `.` or `..` parts.
        let h_path = h.unwrap();
        assert!(h_path.is_absolute() && h_path.ends_with("home"));
        assert!(r[0].is_absolute() && r[0].ends_with("config"));
        assert!(h_path.components().all(|c| !matches!(
            c,
            std::path::Component::ParentDir | std::path::Component::CurDir
        )));
        assert!(!has_verbatim_prefix(&want_home));
        assert!(!has_verbatim_prefix(h.unwrap()));
        assert!(!has_verbatim_prefix(&r[0]));
    }

    #[test]
    fn canonical_dir_of_missing_path_is_not_found() {
        let (_t, b) = base();
        let err = canonical_dir(&b.join("nope")).unwrap_err();
        assert_eq!(err, FsError::NotFound(String::new()));
    }

    // cap-std behaviour the rest of the crate relies on (plan 1 Task 8 Step 2).
    #[cfg(unix)]
    #[test]
    fn dir_refuses_a_symlink_leaving_the_root() {
        let (_t, b) = base();
        let world = dir(&b.join("world"));
        let outside = dir(&b.join("outside"));
        fs::write(outside.join("secret.md"), "synthetic").unwrap();
        std::os::unix::fs::symlink(&outside, world.join("link")).unwrap();
        let scope = WorldScope::open(&world, None, &[]).unwrap();
        let err = scope.root_dir().open("link/secret.md").unwrap_err();
        assert_ne!(err.kind(), ErrorKind::NotFound, "{err}");
        assert!(scope.root_dir().open_dir("link").is_err());
    }

    #[test]
    fn dir_refuses_dot_dot() {
        let (_t, b) = base();
        let world = dir(&b.join("world"));
        fs::write(b.join("secret.md"), "synthetic").unwrap();
        let scope = WorldScope::open(&world, None, &[]).unwrap();
        assert!(scope.root_dir().open("../secret.md").is_err());
        assert!(scope.root_dir().open_dir("..").is_err());
    }
}
