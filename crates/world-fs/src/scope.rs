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
//! Known gaps (later task): a refused folder given through a real UNC alias such as
//! `\\localhost\C$\...` is not detected (it needs a file-id comparison), and a refused entry
//! under a dangling symlink is not resolved through the link.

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

/// Removes the Windows verbatim prefix (`\\?\C:\x` becomes `C:\x`, `\\?\UNC\h\s` becomes
/// `\\h\s`) so that every path is compared in the same form. Works on the wide units, so a
/// name that is not valid Unicode is handled too. No-op elsewhere. Prefix kinds it does not
/// strip (`\\?\GLOBALROOT`, `\\?\Volume{...}`) stay verbatim, and `has_verbatim_prefix` is the
/// fail-closed backstop that refuses them.
fn normalise(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let w: Vec<u16> = p.as_os_str().encode_wide().collect();
        let unc: Vec<u16> = r"\\?\UNC\".encode_utf16().collect();
        let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
        if let Some(rest) = w.strip_prefix(unc.as_slice()) {
            let mut out = vec![u16::from(b'\\'); 2];
            out.extend_from_slice(rest);
            return PathBuf::from(OsString::from_wide(&out));
        }
        if let Some(rest) = w.strip_prefix(verbatim.as_slice()) {
            return PathBuf::from(OsString::from_wide(rest));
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
/// the missing tail is appended. A missing tail containing `..` or `.` cannot be resolved
/// lexically with certainty, so it is refused.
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
                (Some(_), None) => return Err(refuse()),
                _ => return Err(FsError::NotFound(String::new())),
            },
            Err(e) => return Err(e),
        }
    }
}

fn refuse() -> FsError {
    FsError::OutsideWorld(String::new())
}

impl WorldScope {
    /// Opens `root` as a world. Refuses (as `fs.outside_world`) a file-system root, the home
    /// folder itself, any path in `refused`, a root inside one of them and a root that contains
    /// one. Nothing here reads the environment.
    pub fn open(
        root: &Path,
        home: Option<&Path>,
        refused: &[PathBuf],
    ) -> Result<WorldScope, FsError> {
        // A relative root is resolved against the working directory by `canonical_dir`.
        if home.is_some_and(|h| !h.is_absolute()) || refused.iter().any(|r| !r.is_absolute()) {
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
        if root_path.parent().is_none() {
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
    #![allow(clippy::disallowed_methods)]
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
    fn open_canonicalises_a_relative_root() {
        // `src` exists under cargo's test working directory (the crate folder).
        let scope = WorldScope::open(Path::new("src"), None, &[]).unwrap();
        assert!(scope.root_path.is_absolute());
        assert_eq!(scope.root_path, canonical_dir(Path::new("src")).unwrap());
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
