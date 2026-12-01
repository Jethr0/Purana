// SPDX-License-Identifier: AGPL-3.0-or-later
//! World-confined file commands. Semantics match Plan 1's Node FileStore and its shared contract suite.

use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};

use crate::AppState;
use crate::world::{ShellError, WorldScope};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub path: String,
    pub size: u64,
    pub mtime_ms: f64,
}

fn info(path: String, m: &fs::Metadata) -> FileInfo {
    let mtime_ms = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    FileInfo { path, size: m.len(), mtime_ms }
}

/// Maps "no such file" to `NotFound { path }`; other I/O errors to `Io`.
fn not_found(path: &str) -> impl Fn(io::Error) -> ShellError + '_ {
    move |e| match e.kind() {
        ErrorKind::NotFound => ShellError::NotFound { path: path.to_owned() },
        _ => e.into(),
    }
}

/// True when the last segment of `abs` is a directory entry byte for byte. Case-insensitive file
/// systems (APFS, NTFS) also open a differently cased name; the contract treats that as missing.
fn exact_name(abs: &Path) -> io::Result<bool> {
    let (Some(dir), Some(name)) = (abs.parent(), abs.file_name()) else { return Ok(false) };
    match fs::read_dir(dir) {
        Ok(entries) => {
            for e in entries {
                if e?.file_name() == name {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Every file under `dir` (recursively), sorted by name per directory. Directories and symlinks are
/// not listed and symlinks are never followed, like the Node store. A missing `dir` lists nothing.
pub fn list(w: &WorldScope, dir: &str) -> Result<Vec<FileInfo>, ShellError> {
    let mut out = Vec::new();
    walk(&w.resolve_dir(dir)?, dir, &mut out)?;
    Ok(out)
}

fn walk(abs: &Path, rel: &str, out: &mut Vec<FileInfo>) -> io::Result<()> {
    let mut entries = match fs::read_dir(abs) {
        Ok(rd) => rd.collect::<io::Result<Vec<_>>>()?,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    entries.sort_by_key(|e| e.file_name());
    for ent in entries {
        let name = ent.file_name().to_string_lossy().into_owned();
        let child = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        let kind = ent.file_type()?; // does not follow symlinks
        if kind.is_dir() {
            walk(&ent.path(), &child, out)?;
        } else if kind.is_file() {
            match ent.metadata() {
                Ok(m) => out.push(info(child, &m)),
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
    }
    Ok(())
}

pub fn read(w: &WorldScope, path: &str) -> Result<Vec<u8>, ShellError> {
    let abs = w.resolve(path)?;
    let data = fs::read(&abs).map_err(not_found(path))?;
    if !exact_name(&abs)? {
        return Err(ShellError::NotFound { path: path.to_owned() });
    }
    Ok(data)
}

/// Writes `<dir>/.<name>.purana-tmp-<random>`, fsyncs it, renames it over `path`, then fsyncs the
/// directory. The temp file is removed if anything before the rename fails.
pub fn write_atomic(w: &WorldScope, path: &str, data: &[u8]) -> Result<(), ShellError> {
    let target = w.resolve(path)?;
    let dir = target.parent().expect("a resolved path has a parent");
    let name = path.rsplit('/').next().unwrap_or(path);
    let tmp = dir.join(format!(".{name}.purana-tmp-{}", random_hex()?));
    let written = (|| {
        let mut f = File::create_new(&tmp)?; // O_EXCL: never follows a planted link
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &target)
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    fsync_dir(dir);
    Ok(())
}

fn random_hex() -> Result<String, ShellError> {
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).map_err(|e| ShellError::Io { message: e.to_string() })?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn fsync_dir(dir: &Path) {
    // Best effort, as in the Node store; Windows cannot open a directory for syncing.
    if cfg!(not(windows)) {
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
}

pub fn rename(w: &WorldScope, from: &str, to: &str) -> Result<(), ShellError> {
    let (src, dst) = (w.resolve(from)?, w.resolve(to)?);
    fs::rename(src, dst).map_err(not_found(from))
}

pub fn remove(w: &WorldScope, path: &str) -> Result<(), ShellError> {
    fs::remove_file(w.resolve(path)?).map_err(not_found(path))
}

pub fn mkdirp(w: &WorldScope, path: &str) -> Result<(), ShellError> {
    Ok(fs::create_dir_all(w.resolve(path)?)?)
}

/// File info, or `None` for a missing path, a directory, or a name differing only in case.
pub fn stat(w: &WorldScope, path: &str) -> Result<Option<FileInfo>, ShellError> {
    let abs = w.resolve(path)?;
    match fs::metadata(&abs) {
        Ok(m) if m.is_file() && exact_name(&abs)? => Ok(Some(info(path.to_owned(), &m))),
        Ok(_) => Ok(None),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// The `x-purana-path` header carries the path percent-encoded (JS `encodeURI`), because header
/// values cannot hold arbitrary Unicode.
fn header_path(raw: &[u8]) -> Result<String, ShellError> {
    percent_encoding::percent_decode(raw)
        .decode_utf8()
        .map(|p| p.into_owned())
        .map_err(|_| ShellError::Io { message: "x-purana-path is not percent-encoded UTF-8".into() })
}

// ---- Tauri commands: take a snapshot of the scope, run the blocking work off the async runtime.

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ShellError> + Send + 'static,
) -> Result<T, ShellError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| ShellError::Io { message: e.to_string() })?
}

#[tauri::command]
pub async fn fs_list(state: State<'_, AppState>, dir: String) -> Result<Vec<FileInfo>, ShellError> {
    let w = state.scope()?;
    blocking(move || list(&w, &dir)).await
}

#[tauri::command]
pub async fn fs_read(state: State<'_, AppState>, path: String) -> Result<Response, ShellError> {
    let w = state.scope()?;
    blocking(move || read(&w, &path)).await.map(Response::new)
}

#[tauri::command]
pub async fn fs_write_atomic(state: State<'_, AppState>, request: Request<'_>) -> Result<(), ShellError> {
    let w = state.scope()?;
    let header = request.headers().get("x-purana-path");
    let path = header_path(header.map(|h| h.as_bytes()).unwrap_or_default())?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err(ShellError::Io { message: "fs_write_atomic expects a raw byte body".into() });
    };
    let data = data.clone();
    blocking(move || write_atomic(&w, &path, &data)).await
}

#[tauri::command]
pub async fn fs_rename(state: State<'_, AppState>, from: String, to: String) -> Result<(), ShellError> {
    let w = state.scope()?;
    blocking(move || rename(&w, &from, &to)).await
}

#[tauri::command]
pub async fn fs_remove(state: State<'_, AppState>, path: String) -> Result<(), ShellError> {
    let w = state.scope()?;
    blocking(move || remove(&w, &path)).await
}

#[tauri::command]
pub async fn fs_mkdirp(state: State<'_, AppState>, path: String) -> Result<(), ShellError> {
    let w = state.scope()?;
    blocking(move || mkdirp(&w, &path)).await
}

#[tauri::command]
pub async fn fs_stat(state: State<'_, AppState>, path: String) -> Result<Option<FileInfo>, ShellError> {
    let w = state.scope()?;
    blocking(move || stat(&w, &path)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{ShellError, WorldScope};
    use std::fs;

    fn temp_world() -> (tempfile::TempDir, WorldScope) {
        let t = tempfile::tempdir().unwrap();
        let w = WorldScope::open(t.path().to_path_buf()).unwrap();
        (t, w)
    }

    fn paths(w: &WorldScope, dir: &str) -> Vec<String> {
        list(w, dir).unwrap().into_iter().map(|f| f.path).collect()
    }

    fn is_not_found(r: Result<impl std::fmt::Debug, ShellError>, want: &str) -> bool {
        matches!(r, Err(ShellError::NotFound { ref path }) if path == want)
    }

    #[test]
    fn works_under_unicode_and_space_root() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("My Worlds").join("Côte Brisée");
        fs::create_dir_all(&root).unwrap();
        let w = WorldScope::open(root).unwrap();
        mkdirp(&w, "People").unwrap();
        write_atomic(&w, "People/Maren.md", b"# Maren").unwrap();
        assert_eq!(paths(&w, ""), ["People/Maren.md"]);
        assert_eq!(read(&w, "People/Maren.md").unwrap(), b"# Maren");
        let s = stat(&w, "People/Maren.md").unwrap().unwrap();
        assert_eq!((s.path.as_str(), s.size), ("People/Maren.md", 7));
    }

    #[test]
    fn lists_files_only_sorted_with_posix_paths() {
        let (_t, w) = temp_world();
        for (p, body) in [("a.md", "hello"), ("dir/b.md", "xy"), ("dir/sub/c.md", ""), (".purana/x", "1")] {
            mkdirp(&w, p.rsplit_once('/').map_or("", |(d, _)| d)).ok();
            write_atomic(&w, p, body.as_bytes()).unwrap();
        }
        mkdirp(&w, "empty/nested").unwrap();
        let all = list(&w, "").unwrap();
        let got: Vec<_> = all.iter().map(|f| (f.path.as_str(), f.size)).collect();
        // Dot-prefixed entries are listed like the Node store; core's scan filters them.
        assert_eq!(got, [(".purana/x", 1), ("a.md", 5), ("dir/b.md", 2), ("dir/sub/c.md", 0)]);
        assert!(all.iter().all(|f| f.mtime_ms > 0.0));
        assert_eq!(paths(&w, "dir"), ["dir/b.md", "dir/sub/c.md"]);
        assert!(paths(&w, "missing").is_empty());
    }

    #[test]
    fn file_info_serialises_camel_case() {
        let f = FileInfo { path: "a.md".into(), size: 2, mtime_ms: 1.5 };
        assert_eq!(serde_json::to_string(&f).unwrap(), r#"{"path":"a.md","size":2,"mtimeMs":1.5}"#);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_refuses_symlink_escape() {
        let (t, w) = temp_world();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("f.md"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path(), t.path().join("link")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("f.md"), t.path().join("f-link.md")).unwrap();
        fs::write(t.path().join("ok.md"), "x").unwrap();
        assert!(matches!(read(&w, "link/f.md"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(read(&w, "f-link.md"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(write_atomic(&w, "link/g.md", b"x"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(write_atomic(&w, "f-link.md", b"x"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(mkdirp(&w, "link/d"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(rename(&w, "ok.md", "link/ok.md"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(stat(&w, "link/f.md"), Err(ShellError::OutsideWorld { .. })));
        assert!(matches!(list(&w, "link"), Err(ShellError::OutsideWorld { .. })));
        // Listing the world skips both links and never reaches the outside file.
        assert_eq!(paths(&w, ""), ["ok.md"]);
        assert_eq!(fs::read_to_string(outside.path().join("f.md")).unwrap(), "secret");
        assert!(!outside.path().join("g.md").exists());
    }

    #[cfg(unix)]
    #[test]
    fn list_skips_symlinks_inside_the_world_like_the_node_store() {
        let (t, w) = temp_world();
        fs::create_dir(t.path().join("real")).unwrap();
        fs::write(t.path().join("real/a.md"), "a").unwrap();
        std::os::unix::fs::symlink(t.path().join("real"), t.path().join("alias")).unwrap();
        std::os::unix::fs::symlink(t.path().join("real/a.md"), t.path().join("b.md")).unwrap();
        assert_eq!(paths(&w, ""), ["real/a.md"]);
    }

    #[test]
    fn stat_is_case_exact() {
        let (_t, w) = temp_world();
        mkdirp(&w, "People").unwrap();
        write_atomic(&w, "People/Maren Vos.md", b"m").unwrap();
        assert!(stat(&w, "People/maren vos.md").unwrap().is_none());
        assert!(stat(&w, "People/MAREN VOS.md").unwrap().is_none());
        assert!(is_not_found(read(&w, "People/maren vos.md"), "People/maren vos.md"));
        assert_eq!(stat(&w, "People/Maren Vos.md").unwrap().unwrap().size, 1);
        assert!(stat(&w, "People").unwrap().is_none(), "directories are not files");
        assert!(stat(&w, "missing/x.md").unwrap().is_none());
    }

    #[test]
    fn case_only_rename_leaves_exactly_the_new_name() {
        let (_t, w) = temp_world();
        mkdirp(&w, "People").unwrap();
        write_atomic(&w, "People/maren vos.md", b"m").unwrap();
        rename(&w, "People/maren vos.md", "People/Maren Vos.md").unwrap();
        assert_eq!(paths(&w, ""), ["People/Maren Vos.md"]);
        assert!(stat(&w, "People/maren vos.md").unwrap().is_none());
    }

    #[test]
    fn write_atomic_leaves_no_temp() {
        let (t, w) = temp_world();
        mkdirp(&w, "d").unwrap();
        write_atomic(&w, "d/n.md", b"one").unwrap();
        write_atomic(&w, "d/n.md", b"two!").unwrap();
        assert_eq!(read(&w, "d/n.md").unwrap(), b"two!");
        let names: Vec<_> = fs::read_dir(t.path().join("d"))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["n.md"]);
    }

    #[test]
    fn write_atomic_into_a_missing_dir_fails_and_leaves_nothing() {
        let (t, w) = temp_world();
        assert!(matches!(write_atomic(&w, "nope/n.md", b"x"), Err(ShellError::Io { .. })));
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 0);
    }

    #[test]
    fn missing_paths_are_not_found() {
        let (_t, w) = temp_world();
        assert!(is_not_found(read(&w, "nope.md"), "nope.md"));
        assert!(is_not_found(read(&w, "nope/x.md"), "nope/x.md"));
        assert!(is_not_found(rename(&w, "nope.md", "x.md"), "nope.md"));
        assert!(is_not_found(remove(&w, "nope.md"), "nope.md"));
    }

    #[test]
    fn rename_and_remove_move_and_delete_files() {
        let (_t, w) = temp_world();
        write_atomic(&w, "a.md", b"hi").unwrap();
        mkdirp(&w, "d").unwrap();
        rename(&w, "a.md", "d/b.md").unwrap();
        assert!(stat(&w, "a.md").unwrap().is_none());
        assert_eq!(read(&w, "d/b.md").unwrap(), b"hi");
        remove(&w, "d/b.md").unwrap();
        assert!(paths(&w, "").is_empty());
    }

    #[test]
    fn header_path_is_percent_decoded_utf8() {
        assert_eq!(header_path(b"assets/big.bin").unwrap(), "assets/big.bin");
        assert_eq!(header_path(b"Places/%E6%BD%AE%E8%A6%8B.md").unwrap(), "Places/潮見.md");
        assert_eq!(header_path(b"Caf%C3%A9%20au%20lait.md").unwrap(), "Café au lait.md");
        assert!(matches!(header_path(b"bad%FF.md"), Err(ShellError::Io { .. })));
    }
}
