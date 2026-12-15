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
/// `\\h\s`) so that every path is compared in the same form. No-op elsewhere.
fn normalise(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = p.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{rest}"));
            }
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
        }
    }
    p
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

/// Opens a directory by ambient path. The only ambient open in the crate.
#[allow(
    clippy::disallowed_methods,
    reason = "the one ambient open of a directory handle; everything after it is confined"
)]
pub fn open_ambient_dir(path: &Path) -> Result<Dir, FsError> {
    Dir::open_ambient_dir(path, cap_std::ambient_authority()).map_err(|e| io_err(&e))
}

/// Canonicalises a path that may not exist yet: the longest existing ancestor is resolved and
/// the missing tail is appended as written.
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
        let root_path = canonical_dir(root)?;
        let home = home.map(canonical_lenient).transpose()?;
        let refused = refused
            .iter()
            .map(|p| canonical_lenient(p))
            .collect::<Result<Vec<_>, _>>()?;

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

        let root = open_ambient_dir(&root_path)?;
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
    use std::io::ErrorKind;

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
        assert!(WorldScope::open(&f, None, &[]).is_err());
    }

    #[test]
    fn refusal_inputs_hold_the_canonical_paths() {
        let (_t, b) = base();
        let home = dir(&b.join("home"));
        let cfg = dir(&b.join("config"));
        let world = dir(&b.join("world"));
        let scope = WorldScope::open(&world, Some(&home), std::slice::from_ref(&cfg)).unwrap();
        let (h, r) = scope.refusal_inputs();
        assert_eq!(h, Some(fs::canonicalize(&home).unwrap().as_path()));
        assert_eq!(r, [fs::canonicalize(&cfg).unwrap()]);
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
