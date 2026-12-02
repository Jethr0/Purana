// SPDX-License-Identifier: AGPL-3.0-or-later
//! Confines every path the web view sends to the open world folder, or to a granted export folder.

use std::io;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

/// The error every shell command returns. Serialised as `{ "kind": "not_found", "path": ... }` etc.
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ShellError {
    NotFound { path: String },
    OutsideWorld { path: String },
    NoWorld,
    Io { message: String },
    QueryTimeout,
    Sql { message: String },
    /// A `db_*` command named a handle that was never opened or is already closed.
    UnknownHandle { handle: u32 },
}

impl From<io::Error> for ShellError {
    fn from(e: io::Error) -> Self {
        ShellError::Io { message: e.to_string() }
    }
}

/// The open world folder plus the export folders the user has granted.
#[derive(Clone, Debug)]
pub struct WorldScope {
    root: PathBuf,
    exports: Vec<PathBuf>,
}

impl WorldScope {
    /// Opens `root` (which must be an existing directory). Stored canonicalised.
    pub fn open(root: PathBuf) -> io::Result<Self> {
        let root = root.canonicalize()?;
        if !root.is_dir() {
            return Err(io::Error::new(io::ErrorKind::NotADirectory, "world root is not a directory"));
        }
        Ok(Self { root, exports: Vec::new() })
    }

    /// The canonical world root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Maps a world-relative POSIX file path to an absolute path inside the world.
    pub fn resolve(&self, rel: &str) -> Result<PathBuf, ShellError> {
        confine(&self.root, rel, false)
    }

    /// Like `resolve`, but `""` means the world root (for `fs_list` and the watcher).
    pub fn resolve_dir(&self, rel: &str) -> Result<PathBuf, ShellError> {
        confine(&self.root, rel, true)
    }

    /// Records `dir` as a folder export writes may go to.
    pub fn grant_export(&mut self, dir: PathBuf) {
        let dir = dir.canonicalize().unwrap_or(dir);
        if !self.exports.contains(&dir) {
            self.exports.push(dir);
        }
    }

    /// Maps `rel` inside the granted export folder `dest`; an ungranted `dest` is refused.
    pub fn resolve_export(&self, dest: &Path, rel: &str) -> Result<PathBuf, ShellError> {
        match dest.canonicalize() {
            Ok(dest) if self.exports.contains(&dest) => confine(&dest, rel, false),
            _ => Err(ShellError::OutsideWorld { path: rel.to_owned() }),
        }
    }
}

/// Joins `rel` onto the canonical `base`, refusing anything that could land outside it:
/// absolute paths, `\`, NUL, empty, `.` or `..` segments, OS prefixes (`C:`), and symlinks
/// (including dangling ones) that lead out of `base`.
fn confine(base: &Path, rel: &str, allow_base: bool) -> Result<PathBuf, ShellError> {
    let outside = || ShellError::OutsideWorld { path: rel.to_owned() };
    if rel.is_empty() {
        return if allow_base { Ok(base.to_path_buf()) } else { Err(outside()) };
    }
    if rel.contains(['\\', '\0']) {
        return Err(outside());
    }
    let mut abs = base.to_path_buf();
    for seg in rel.split('/') {
        // Each segment must be exactly one plain name as the OS parses it.
        let mut parts = Path::new(seg).components();
        match (parts.next(), parts.next()) {
            (Some(Component::Normal(name)), None) if name == seg => abs.push(name),
            _ => return Err(outside()),
        }
    }
    // Canonicalise the deepest entry that exists (symlink_metadata does not follow a final
    // link, so a dangling link is found and then fails to canonicalise) and require it in `base`.
    let mut probe = abs.as_path();
    while probe.symlink_metadata().is_err() {
        probe = probe.parent().ok_or_else(outside)?;
    }
    match probe.canonicalize() {
        Ok(real) if real.starts_with(base) => Ok(abs),
        _ => Err(outside()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_world() -> (tempfile::TempDir, WorldScope) {
        let t = tempfile::tempdir().unwrap();
        let w = WorldScope::open(t.path().to_path_buf()).unwrap();
        (t, w)
    }

    #[test]
    fn resolve_rejects_escapes() {
        let (_t, w) = temp_world();
        for bad in ["../x", "/etc/passwd", "a/../../x", "a\\b", "", "a//b", "./a", "a/.", "a/", "a\0b"] {
            assert!(matches!(w.resolve(bad), Err(ShellError::OutsideWorld { .. })), "{bad}");
        }
    }

    #[test]
    fn resolve_accepts_plain_and_dot_prefixed_names() {
        let (_t, w) = temp_world();
        let p = w.resolve(".purana/index.sqlite").unwrap();
        assert_eq!(p, w.root().join(".purana").join("index.sqlite"));
        assert!(w.resolve("People/Maren Vos.md").is_ok());
    }

    #[test]
    fn resolve_dir_accepts_empty_as_root_only() {
        let (_t, w) = temp_world();
        assert_eq!(w.resolve_dir("").unwrap(), w.root());
        assert!(matches!(w.resolve_dir("../x"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(w.resolve_dir("a//b"), Err(ShellError::OutsideWorld { .. })));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_refuses_symlink_escape() {
        let (t, w) = temp_world();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("f.md"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path(), t.path().join("link")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("f.md"), t.path().join("file-link.md")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("gone.md"), t.path().join("dangling.md")).unwrap();
        for bad in ["link", "link/f.md", "link/new/deeper.md", "file-link.md", "dangling.md"] {
            assert!(matches!(w.resolve(bad), Err(ShellError::OutsideWorld { .. })), "{bad}");
        }
        assert!(matches!(w.resolve_dir("link"), Err(ShellError::OutsideWorld { .. })));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_allows_symlink_that_stays_inside() {
        let (t, w) = temp_world();
        fs::create_dir(t.path().join("real")).unwrap();
        std::os::unix::fs::symlink(t.path().join("real"), t.path().join("alias")).unwrap();
        assert!(w.resolve("alias/x.md").is_ok());
    }

    #[test]
    fn export_writes_need_a_grant() {
        let (_t, mut w) = temp_world();
        let dest = tempfile::tempdir().unwrap();
        assert!(matches!(
            w.resolve_export(dest.path(), "index.html"),
            Err(ShellError::OutsideWorld { .. })
        ));
        w.grant_export(dest.path().to_path_buf());
        let ok = w.resolve_export(dest.path(), "people/maren.html").unwrap();
        assert!(ok.starts_with(dest.path().canonicalize().unwrap()));
        for bad in ["../x", "a/../../x", "", "/etc/passwd"] {
            assert!(
                matches!(w.resolve_export(dest.path(), bad), Err(ShellError::OutsideWorld { .. })),
                "{bad}"
            );
        }
        let other = tempfile::tempdir().unwrap();
        assert!(matches!(
            w.resolve_export(other.path(), "index.html"),
            Err(ShellError::OutsideWorld { .. })
        ));
    }

    #[test]
    fn errors_serialise_with_a_kind_tag() {
        let s = |e: &ShellError| serde_json::to_string(e).unwrap();
        assert_eq!(s(&ShellError::NotFound { path: "a.md".into() }), r#"{"kind":"not_found","path":"a.md"}"#);
        assert_eq!(s(&ShellError::OutsideWorld { path: "../x".into() }), r#"{"kind":"outside_world","path":"../x"}"#);
        assert_eq!(s(&ShellError::NoWorld), r#"{"kind":"no_world"}"#);
        assert_eq!(s(&ShellError::QueryTimeout), r#"{"kind":"query_timeout"}"#);
    }
}
