// SPDX-License-Identifier: AGPL-3.0-or-later
//! Recursive file watcher on the world root. Mirrors adapter-node's watcher: world-relative POSIX
//! paths, dot-segments (`.purana/`, `.obsidian/`, atomic-write temp files) dropped, add/change/unlink.

use std::path::{Component, Path};
use std::sync::{Arc, Mutex};

use notify::event::{EventKind, ModifyKind, RenameMode};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter as _, State};

use crate::AppState;
use crate::world::ShellError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FsKind {
    Add,
    Change,
    Unlink,
}

/// Payload of the `purana://fs` Tauri event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FsEvent {
    #[serde(rename = "type")]
    pub kind: FsKind,
    pub path: String,
}

/// Drops a Windows verbatim prefix (`\\?\`) so a root and an event path can be compared either way.
fn plain(p: &Path) -> &Path {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) => Path::new(rest),
        None => p,
    }
}

/// The world-relative POSIX path of `abs`, or `None` when it is outside the world, is the root
/// itself, is not UTF-8, or has any dot-segment.
fn relative(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).or_else(|_| plain(abs).strip_prefix(plain(root))).ok()?;
    let mut parts = Vec::new();
    for seg in rel.components() {
        match seg {
            Component::Normal(name) => {
                let name = name.to_str()?;
                if name.starts_with('.') {
                    return None;
                }
                parts.push(name);
            }
            _ => return None,
        }
    }
    if parts.is_empty() { None } else { Some(parts.join("/")) }
}

/// Translates one notify event into zero or more world-relative events. `root` must be canonical.
/// Directories are not reported (like chokidar's `add`/`change`/`unlink`); renames become an
/// `unlink` of the old path and an `add` of the new one.
pub fn map_event(root: &Path, ev: &Event) -> Vec<FsEvent> {
    let mut out = Vec::new();
    let mut push = |kind: FsKind, abs: &Path| {
        if let Some(path) = relative(root, abs) {
            out.push(FsEvent { kind, path });
        }
    };
    let is_dir = |p: &Path| p.is_dir();
    match ev.kind {
        EventKind::Create(_) => {
            for p in ev.paths.iter().filter(|p| !is_dir(p)) {
                push(FsKind::Add, p);
            }
        }
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => {
            for p in &ev.paths {
                push(FsKind::Unlink, p);
            }
        }
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => {
            for p in ev.paths.iter().filter(|p| !is_dir(p)) {
                push(FsKind::Add, p);
            }
        }
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
            if let [from, to] = ev.paths.as_slice() {
                push(FsKind::Unlink, from);
                if !is_dir(to) {
                    push(FsKind::Add, to);
                }
            }
        }
        // Some back ends (FSEvents) do not say which side of a rename an event is: check the disk.
        EventKind::Modify(ModifyKind::Name(_)) => {
            for p in &ev.paths {
                if p.symlink_metadata().is_err() {
                    push(FsKind::Unlink, p);
                } else if !is_dir(p) {
                    push(FsKind::Add, p);
                }
            }
        }
        EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_)) => {
            for p in ev.paths.iter().filter(|p| !is_dir(p)) {
                push(FsKind::Change, p);
            }
        }
        EventKind::Modify(_) | EventKind::Any | EventKind::Other => {
            for p in ev.paths.iter().filter(|p| !is_dir(p)) {
                if p.symlink_metadata().is_err() {
                    push(FsKind::Unlink, p);
                } else {
                    push(FsKind::Change, p);
                }
            }
        }
        EventKind::Remove(_) => {
            for p in &ev.paths {
                push(FsKind::Unlink, p);
            }
        }
        EventKind::Access(_) => {}
    }
    out
}

/// Starts watching `root` (canonical) recursively, calling `emit` for every mapped event.
pub fn start(root: &Path, emit: impl Fn(FsEvent) + Send + 'static) -> notify::Result<RecommendedWatcher> {
    let base = root.to_path_buf();
    let mut w = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(ev) = res {
            for e in map_event(&base, &ev) {
                emit(e);
            }
        }
    })?;
    w.watch(root, RecursiveMode::Recursive)?;
    Ok(w)
}

/// The running watcher, if any. `emit` is remembered so a world switch can restart it.
#[derive(Default)]
pub struct Watch {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    emit: Option<Emitter>,
    active: Option<RecommendedWatcher>,
}

type Emitter = Arc<dyn Fn(FsEvent) + Send + Sync>;

impl Watch {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts (or restarts) watching `root`, delivering events to `emit`.
    pub fn start(&self, root: &Path, emit: Emitter) -> Result<(), ShellError> {
        let mut g = self.lock();
        g.active = None;
        g.emit = Some(emit.clone());
        let w = start(root, move |e| emit(e)).map_err(|e| ShellError::Io { message: e.to_string() })?;
        g.active = Some(w);
        Ok(())
    }

    pub fn stop(&self) {
        let mut g = self.lock();
        g.active = None;
        g.emit = None;
    }

    /// Called when the open world changes: if the watcher was started, move it to `root`.
    pub fn retarget(&self, root: &Path) -> Result<(), ShellError> {
        let emit = {
            let mut g = self.lock();
            g.active = None;
            g.emit.clone()
        };
        match emit {
            Some(emit) => self.start(root, emit),
            None => Ok(()),
        }
    }
}

#[tauri::command]
pub async fn watch_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), ShellError> {
    let scope = state.scope()?;
    let root = scope.resolve_dir("")?;
    let emit: Emitter = Arc::new(move |e: FsEvent| {
        let _ = app.emit("purana://fs", e);
    });
    state.watch.start(&root, emit)
}

#[tauri::command]
pub async fn watch_stop(state: State<'_, AppState>) -> Result<(), ShellError> {
    state.watch.stop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, EventKind, ModifyKind, RemoveKind, RenameMode};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn ev(kind: EventKind, paths: &[&str]) -> Event {
        let mut e = Event::new(kind);
        for p in paths {
            e = e.add_path(PathBuf::from(p));
        }
        e
    }

    fn one(kind: FsKind, path: &str) -> Vec<FsEvent> {
        vec![FsEvent { kind, path: path.into() }]
    }

    #[test]
    fn maps_kinds_and_relativises() {
        let root = Path::new("/w");
        let m = |k, p: &[&str]| map_event(root, &ev(k, p));
        assert_eq!(m(EventKind::Create(CreateKind::File), &["/w/People/a.md"]), one(FsKind::Add, "People/a.md"));
        assert_eq!(m(EventKind::Modify(ModifyKind::Data(notify::event::DataChange::Any)), &["/w/a.md"]), one(FsKind::Change, "a.md"));
        assert_eq!(m(EventKind::Remove(RemoveKind::File), &["/w/a.md"]), one(FsKind::Unlink, "a.md"));
        assert_eq!(m(EventKind::Modify(ModifyKind::Name(RenameMode::From)), &["/w/a.md"]), one(FsKind::Unlink, "a.md"));
        assert_eq!(m(EventKind::Modify(ModifyKind::Name(RenameMode::To)), &["/w/b.md"]), one(FsKind::Add, "b.md"));
        assert_eq!(
            m(EventKind::Modify(ModifyKind::Name(RenameMode::Both)), &["/w/a.md", "/w/b.md"]),
            vec![FsEvent { kind: FsKind::Unlink, path: "a.md".into() }, FsEvent { kind: FsKind::Add, path: "b.md".into() }]
        );
        assert!(m(EventKind::Access(notify::event::AccessKind::Any), &["/w/a.md"]).is_empty());
    }

    #[test]
    fn drops_dot_segments_and_outside_paths() {
        let root = Path::new("/w");
        for p in ["/w/.purana/x", "/w/a/.obsidian/y.md", "/w/.a.md.purana-tmp-ab12", "/other/a.md", "/w", "/wx/a.md"] {
            assert!(map_event(root, &ev(EventKind::Create(CreateKind::File), &[p])).is_empty(), "{p}");
        }
    }

    type Seen = Arc<Mutex<Vec<FsEvent>>>;

    fn watch(root: &Path) -> (RecommendedWatcher, Seen) {
        let seen: Seen = Arc::default();
        let sink = seen.clone();
        let w = start(root, move |e| sink.lock().unwrap().push(e)).unwrap();
        (w, seen)
    }

    fn saw(seen: &Seen, path: &str) -> bool {
        seen.lock().unwrap().iter().any(|e| e.path == path)
    }

    fn wait_for(deadline: Duration, mut f: impl FnMut() -> bool) -> bool {
        let end = Instant::now() + deadline;
        while Instant::now() < end {
            if f() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        f()
    }

    /// Writes sentinel files until one is reported, so later writes cannot be missed for lack of readiness.
    fn ready(root: &Path, seen: &Seen) {
        let mut n = 0;
        assert!(
            wait_for(Duration::from_secs(10), || {
                n += 1;
                fs::write(root.join(format!("sentinel-{n}.md")), "x").unwrap();
                std::thread::sleep(Duration::from_millis(50));
                seen.lock().unwrap().iter().any(|e| e.path.starts_with("sentinel-"))
            }),
            "watcher never became ready"
        );
    }

    fn canonical_tmp() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().canonicalize().unwrap();
        (t, root)
    }

    #[test]
    fn watcher_reports_burst() {
        let (_t, root) = canonical_tmp();
        let (_w, seen) = watch(&root);
        ready(&root, &seen);
        let names: Vec<String> = (0..200).map(|i| format!("burst-{i:03}.md")).collect();
        let t0 = Instant::now();
        for n in &names {
            fs::write(root.join(n), "burst").unwrap();
        }
        assert!(t0.elapsed() < Duration::from_secs(1), "burst write took {:?}", t0.elapsed());
        let all = wait_for(Duration::from_secs(3), || names.iter().all(|n| saw(&seen, n)));
        let missing: Vec<_> = names.iter().filter(|n| !saw(&seen, n)).collect();
        assert!(all, "missing {} of 200: {:?}", missing.len(), missing.iter().take(5).collect::<Vec<_>>());
    }

    #[test]
    fn watcher_ignores_dot_segments() {
        let (_t, root) = canonical_tmp();
        let (_w, seen) = watch(&root);
        ready(&root, &seen);
        fs::create_dir(root.join(".purana")).unwrap();
        fs::write(root.join(".purana/x"), "x").unwrap();
        fs::write(root.join(".hidden.md"), "x").unwrap();
        fs::write(root.join("visible.md"), "x").unwrap();
        assert!(wait_for(Duration::from_secs(3), || saw(&seen, "visible.md")));
        std::thread::sleep(Duration::from_millis(300));
        let bad: Vec<_> = seen.lock().unwrap().iter().filter(|e| e.path.split('/').any(|s| s.starts_with('.'))).cloned().collect();
        assert!(bad.is_empty(), "{bad:?}");
    }

    #[test]
    fn retarget_moves_a_running_watcher_and_noop_when_stopped() {
        let (_a, ra) = canonical_tmp();
        let (_b, rb) = canonical_tmp();
        let w = Watch::default();
        w.retarget(&ra).unwrap(); // never started: nothing happens
        let seen: Seen = Arc::default();
        let sink = seen.clone();
        w.start(&ra, Arc::new(move |e| sink.lock().unwrap().push(e))).unwrap();
        w.retarget(&rb).unwrap();
        ready(&rb, &seen);
        fs::write(ra.join("old-world.md"), "x").unwrap();
        fs::write(rb.join("new-world.md"), "x").unwrap();
        assert!(wait_for(Duration::from_secs(3), || saw(&seen, "new-world.md")));
        assert!(!saw(&seen, "old-world.md"));
        w.stop();
    }
}
