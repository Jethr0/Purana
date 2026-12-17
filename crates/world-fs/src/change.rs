// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(clippy::disallowed_methods)]
//! Writes of the world happen only in this module (plan 1 Task 11).
//!
//! `write_atomic` resolves the parent directory once into a `Dir` handle and does every later
//! step (create temp, rename, fsync) through that handle, so swapping a folder for a symlink
//! after the resolution cannot move the write outside the world. The temp file is removed only
//! when this call created it.

use std::io::{ErrorKind, Write};

use cap_std::fs::{Dir, OpenOptions};

use crate::read::reserved_ids;
use crate::{
    FsError, WorldScope, check_portable_name, is_reserved_index_path, is_reserved_or_prefix,
    validate_rel,
};

/// The steps of an atomic write at which a test can inject a failure or run a callback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Create,
    Write,
    FsyncFile,
    AfterParentResolved,
    Rename,
    FsyncDir,
}

/// Test seam. The no-op default (`NoFaults`) is the production path: it injects nothing and
/// takes random temp names.
trait Faults {
    /// Called before each step; an error fails that step.
    fn at(&self, _step: Step) -> std::io::Result<()> {
        Ok(())
    }
    /// The random part of the temp file name.
    fn suffix(&self) -> std::io::Result<String> {
        let mut b = [0u8; 6];
        getrandom::fill(&mut b).map_err(|_| std::io::Error::from(ErrorKind::Other))?;
        Ok(b.iter().map(|x| format!("{x:02x}")).collect())
    }
}

struct NoFaults;
impl Faults for NoFaults {}

fn io(e: &std::io::Error) -> FsError {
    FsError::Io(e.kind())
}

/// The directory holding the last segment, reached by opening each ancestor through the root.
fn open_parent(scope: &WorldScope, segs: &[&str], rel: &str) -> Result<Dir, FsError> {
    let map = |e: std::io::Error| match e.kind() {
        ErrorKind::NotFound => FsError::NotFound(rel.to_string()),
        _ => FsError::OutsideWorld(rel.to_string()),
    };
    let mut cur = scope.root_dir().try_clone().map_err(map)?;
    for seg in &segs[..segs.len() - 1] {
        cur = cur.open_dir(seg).map_err(map)?;
    }
    Ok(cur)
}

/// True when `parent` is the `.purana` folder of the world, reached through any alias (a
/// symlink inside the world). Compared by identity with `.purana` opened without following.
fn parent_is_purana(scope: &WorldScope, parent: &Dir, rel: &str) -> Result<bool, FsError> {
    use cap_fs_ext::{DirExt, MetadataExt};
    let outside = || FsError::OutsideWorld(rel.to_string());
    let purana = match scope.root_dir().open_dir_nofollow(".purana") {
        Ok(d) => d,
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(false);
        }
        Err(_) => return Err(outside()),
    };
    let a = purana.dir_metadata().map_err(|_| outside())?;
    let b = parent.dir_metadata().map_err(|_| outside())?;
    Ok((a.dev(), a.ino()) == (b.dev(), b.ino()))
}

/// Writes `bytes` to `rel` atomically: temp file in the same folder, fsync, rename over the
/// target, fsync the folder (not on Windows). The folder must exist (`mkdirp` makes folders).
pub fn write_atomic(scope: &WorldScope, rel: &str, bytes: &[u8]) -> Result<(), FsError> {
    write_atomic_with(scope, rel, bytes, &NoFaults)
}

fn write_atomic_with(
    scope: &WorldScope,
    rel: &str,
    bytes: &[u8],
    faults: &dyn Faults,
) -> Result<(), FsError> {
    let segs = validate_rel(rel)?;
    let name = segs[segs.len() - 1];
    if cfg!(windows) {
        for seg in &segs {
            check_portable_name(seg)?;
        }
    } else {
        check_portable_name(name)?;
    }
    if is_reserved_index_path(rel) || is_reserved_or_prefix(rel) {
        return Err(FsError::ReservedPath(rel.to_string()));
    }
    let parent = open_parent(scope, &segs, rel)?;

    // The target must not be an index file or an alias of one (hard link or symlink inside the
    // world). Identities are read on this call.
    let outside = || FsError::OutsideWorld(rel.to_string());
    let ids = reserved_ids(scope, rel)?;
    if !ids.is_empty() {
        let id_of = |m: cap_std::fs::Metadata| {
            use cap_fs_ext::MetadataExt;
            m.is_file().then(|| (m.dev(), m.ino()))
        };
        // A link that cap-std cannot follow inside the world cannot reach the index, and the
        // rename replaces the link itself, so any error on the followed stat means "no alias".
        let followed = parent.metadata(name).ok().and_then(id_of);
        let direct = match parent.symlink_metadata(name) {
            Ok(m) => id_of(m),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(_) => return Err(outside()),
        };
        if followed.is_some_and(|i| ids.contains(&i)) || direct.is_some_and(|i| ids.contains(&i)) {
            return Err(FsError::ReservedPath(rel.to_string()));
        }
    }
    if is_reserved_index_path(&format!(".purana/{name}")) && parent_is_purana(scope, &parent, rel)?
    {
        return Err(FsError::ReservedPath(rel.to_string()));
    }

    let tmp = format!(
        ".{name}.purana-tmp-{}",
        faults.suffix().map_err(|e| io(&e))?
    );

    // Create: a failure here removes nothing, because this call has created nothing.
    faults.at(Step::Create).map_err(|e| io(&e))?;
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    let mut file = parent.open_with(&tmp, &opts).map_err(|e| io(&e))?;

    let cleanup = |parent: &Dir| {
        let _ = parent.remove_file(&tmp);
    };
    let mut steps = || -> Result<(), FsError> {
        faults.at(Step::Write).map_err(|e| io(&e))?;
        file.write_all(bytes).map_err(|e| io(&e))?;
        faults.at(Step::FsyncFile).map_err(|e| io(&e))?;
        file.sync_all().map_err(|e| io(&e))?;
        Ok(())
    };
    if let Err(e) = steps() {
        drop(file);
        cleanup(&parent);
        return Err(e);
    }
    drop(file);

    let renamed = faults
        .at(Step::AfterParentResolved)
        .and_then(|()| faults.at(Step::Rename))
        .and_then(|()| parent.rename(&tmp, &parent, name));
    if let Err(e) = renamed {
        cleanup(&parent);
        return Err(io(&e));
    }

    // The folder fsync is best effort, as in adapter-node `fsyncDir`: the rename has landed, so
    // every error here is ignored.
    if !cfg!(windows) {
        let _ = faults
            .at(Step::FsyncDir)
            .and_then(|()| parent.open("."))
            .and_then(|d| d.sync_all());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::path::PathBuf;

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

    fn names(dir: &std::path::Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    fn code<T: std::fmt::Debug>(r: Result<T, FsError>) -> &'static str {
        r.unwrap_err().code()
    }

    #[derive(Default)]
    struct Test {
        fail: Option<Step>,
        suffix: Option<String>,
        callback: Option<Box<dyn Fn()>>,
        seen: RefCell<Vec<Step>>,
    }

    impl Faults for Test {
        fn at(&self, step: Step) -> std::io::Result<()> {
            self.seen.borrow_mut().push(step);
            if let (Step::AfterParentResolved, Some(cb)) = (step, &self.callback) {
                cb();
            }
            if self.fail == Some(step) {
                return Err(std::io::Error::other("injected"));
            }
            Ok(())
        }
        fn suffix(&self) -> std::io::Result<String> {
            match &self.suffix {
                Some(s) => Ok(s.clone()),
                None => NoFaults.suffix(),
            }
        }
    }

    #[test]
    fn write_creates_and_replaces() {
        let w = world();
        put(&w, "People/x.md", b"seed");
        write_atomic(&w.scope, "People/Maren Vos.md", b"one").unwrap();
        assert_eq!(
            std::fs::read(w.root.join("People/Maren Vos.md")).unwrap(),
            b"one"
        );
        write_atomic(&w.scope, "People/Maren Vos.md", b"two, longer").unwrap();
        assert_eq!(
            std::fs::read(w.root.join("People/Maren Vos.md")).unwrap(),
            b"two, longer"
        );
    }

    #[test]
    fn no_temp_left_after_success() {
        let w = world();
        put(&w, "People/x.md", b"seed");
        write_atomic(&w.scope, "People/a.md", b"one").unwrap();
        assert_eq!(names(&w.root.join("People")), ["a.md", "x.md"]);
    }

    #[test]
    fn existing_entry_with_temp_name_survives_failed_write() {
        let w = world();
        put(&w, "People/a.md", b"old");
        put(&w, "People/.a.md.purana-tmp-fixed", b"someone else's");
        let faults = Test {
            suffix: Some("fixed".into()),
            ..Test::default()
        };
        let r = write_atomic_with(&w.scope, "People/a.md", b"new", &faults);
        assert_eq!(code(r), "io.other");
        assert_eq!(
            std::fs::read(w.root.join("People/.a.md.purana-tmp-fixed")).unwrap(),
            b"someone else's"
        );
        assert_eq!(std::fs::read(w.root.join("People/a.md")).unwrap(), b"old");
    }

    #[test]
    fn fault_at_each_step_leaves_old_or_new_and_no_foreign_temp() {
        for step in [
            Step::Create,
            Step::Write,
            Step::FsyncFile,
            Step::AfterParentResolved,
            Step::Rename,
            Step::FsyncDir,
        ] {
            let w = world();
            put(&w, "People/a.md", b"old");
            let faults = Test {
                fail: Some(step),
                ..Test::default()
            };
            let r = write_atomic_with(&w.scope, "People/a.md", b"new", &faults);
            let got = std::fs::read(w.root.join("People/a.md")).unwrap();
            if step == Step::FsyncDir {
                r.unwrap();
                assert_eq!(got, b"new");
            } else {
                assert_eq!(code(r), "io.other", "{step:?}");
                assert_eq!(got, b"old", "{step:?}");
            }
            assert_eq!(names(&w.root.join("People")), ["a.md"], "{step:?}");
        }
    }

    #[test]
    fn steps_run_in_order() {
        let w = world();
        let faults = Test::default();
        write_atomic_with(&w.scope, "a.md", b"x", &faults).unwrap();
        let mut want = vec![
            Step::Create,
            Step::Write,
            Step::FsyncFile,
            Step::AfterParentResolved,
            Step::Rename,
        ];
        if !cfg!(windows) {
            want.push(Step::FsyncDir);
        }
        assert_eq!(*faults.seen.borrow(), want);
    }

    #[test]
    fn write_refuses_reserved_and_unportable_names() {
        let w = world();
        put(&w, ".purana/index.sqlite", b"idx");
        for (rel, want) in [
            (".purana/index.sqlite", "fs.reserved_path"),
            (".PURANA/INDEX.SQLITE", "fs.reserved_path"),
            (".purana", "fs.reserved_path"),
            (".PURANA", "fs.reserved_path"),
            ("Chapter 1.", "fs.unportable_name"),
            ("NUL.md", "fs.unportable_name"),
            ("a:b.md", "fs.unportable_name"),
        ] {
            let c = code(write_atomic(&w.scope, rel, b"x"));
            assert_eq!(c, want, "{rel}");
        }
        assert_eq!(
            std::fs::read(w.root.join(".purana/index.sqlite")).unwrap(),
            b"idx"
        );
    }

    #[test]
    fn write_into_missing_parent_is_not_found() {
        let w = world();
        assert_eq!(
            code(write_atomic(&w.scope, "Nowhere/a.md", b"x")),
            "fs.not_found"
        );
        assert!(!w.root.join("Nowhere").exists());
    }

    #[cfg(unix)]
    #[test]
    fn write_through_escaping_symlink_is_refused() {
        let w = world();
        let outside = w._tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, w.root.join("Link")).unwrap();
        assert_eq!(
            code(write_atomic(&w.scope, "Link/a.md", b"x")),
            "fs.outside_world"
        );
        assert!(names(&outside).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn write_does_not_follow_a_symlink_target_entry() {
        let w = world();
        let outside = w._tmp.path().join("outside.md");
        std::fs::write(&outside, b"outside").unwrap();
        put(&w, ".purana/index.sqlite", b"idx");
        put(&w, "People/seed.md", b"seed");
        let links = [
            ("a.md", outside.clone()),
            ("b.md", std::path::PathBuf::from("../../outside.md")),
            ("c.md", std::path::PathBuf::from("c.md")),
        ];
        for (name, target) in links {
            let rel = format!("People/{name}");
            std::os::unix::fs::symlink(&target, w.root.join(&rel)).unwrap();
            write_atomic(&w.scope, &rel, b"new").unwrap();
            assert_eq!(std::fs::read(&outside).unwrap(), b"outside", "{name}");
            assert_eq!(std::fs::read(w.root.join(&rel)).unwrap(), b"new", "{name}");
            assert!(
                !std::fs::symlink_metadata(w.root.join(&rel))
                    .unwrap()
                    .is_symlink(),
                "{name}"
            );
        }
        assert_eq!(
            std::fs::read(w.root.join(".purana/index.sqlite")).unwrap(),
            b"idx"
        );
    }

    #[cfg(unix)]
    #[test]
    fn write_to_a_symlink_alias_of_the_index_is_refused() {
        let w = world();
        put(&w, ".purana/index.sqlite", b"idx");
        std::os::unix::fs::symlink(".purana/index.sqlite", w.root.join("alias.md")).unwrap();
        assert_eq!(
            code(write_atomic(&w.scope, "alias.md", b"x")),
            "fs.reserved_path"
        );
        assert_eq!(
            std::fs::read(w.root.join(".purana/index.sqlite")).unwrap(),
            b"idx"
        );
    }

    #[cfg(unix)]
    #[test]
    fn write_through_a_directory_alias_of_purana_is_refused() {
        for with_index in [true, false] {
            let w = world();
            std::fs::create_dir(w.root.join(".purana")).unwrap();
            if with_index {
                put(&w, ".purana/index.sqlite", b"idx");
            }
            std::os::unix::fs::symlink(".purana", w.root.join("Link")).unwrap();
            let before = names(&w.root.join(".purana"));
            for name in [
                "index.sqlite",
                "index.sqlite-wal",
                "index.sqlite-journal",
                "INDEX.SQLITE-SHM",
            ] {
                let r = write_atomic(&w.scope, &format!("Link/{name}"), b"evil");
                assert_eq!(code(r), "fs.reserved_path", "{name} {with_index}");
            }
            assert_eq!(names(&w.root.join(".purana")), before);
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_write_through_directory_symlink_or_junction_leaving_world_is_refused() {
        let w = world();
        let outside = w._tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(w.root.join("link"))
            .arg(&outside)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(made, "mklink /J must work without privileges");
        assert_eq!(
            code(write_atomic(&w.scope, "link/a.md", b"x")),
            "fs.outside_world"
        );
        assert!(names(&outside).is_empty());

        if std::os::windows::fs::symlink_dir(&outside, w.root.join("slink")).is_err() {
            eprintln!("skipped (gap): directory symlinks need a privilege this runner lacks");
            return;
        }
        assert_eq!(
            code(write_atomic(&w.scope, "slink/a.md", b"x")),
            "fs.outside_world"
        );
        assert!(names(&outside).is_empty());
    }

    #[test]
    fn write_to_a_hard_link_alias_of_the_index_is_refused() {
        let w = world();
        put(&w, ".purana/index.sqlite", b"idx");
        std::fs::hard_link(w.root.join(".purana/index.sqlite"), w.root.join("alias.md")).unwrap();
        assert_eq!(
            code(write_atomic(&w.scope, "alias.md", b"x")),
            "fs.reserved_path"
        );
        assert_eq!(
            std::fs::read(w.root.join(".purana/index.sqlite")).unwrap(),
            b"idx"
        );
    }

    #[test]
    fn write_over_hard_link_leaves_other_link_unchanged() {
        let w = world();
        put(&w, "a.md", b"old");
        std::fs::hard_link(w.root.join("a.md"), w.root.join("b.md")).unwrap();
        write_atomic(&w.scope, "a.md", b"new").unwrap();
        assert_eq!(std::fs::read(w.root.join("a.md")).unwrap(), b"new");
        assert_eq!(std::fs::read(w.root.join("b.md")).unwrap(), b"old");
    }

    #[cfg(unix)]
    #[test]
    fn parent_swapped_for_symlink_after_resolution_does_not_escape() {
        let w = world();
        put(&w, "People/a.md", b"old");
        let outside = w._tmp.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        let (root, out) = (w.root.clone(), outside.clone());
        let faults = Test {
            callback: Some(Box::new(move || {
                std::fs::rename(root.join("People"), root.join("People-moved")).unwrap();
                std::os::unix::fs::symlink(&out, root.join("People")).unwrap();
            })),
            ..Test::default()
        };
        let r = write_atomic_with(&w.scope, "People/a.md", b"new", &faults);
        // Landing in the moved folder or failing are both fine; only the outside matters.
        let _ = r;
        assert!(names(&outside).is_empty());
        assert_eq!(
            std::fs::read(w.root.join("People-moved/a.md")).unwrap(),
            b"new"
        );
        assert_eq!(names(&w.root.join("People-moved")), ["a.md"]);
    }
}
