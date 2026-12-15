// SPDX-License-Identifier: AGPL-3.0-or-later
use crate::{CoreError, FsEvent, WatchGuard, Watcher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

type Sink = Box<dyn Fn(FsEvent) + Send>;

struct Sub {
    id: u64,
    root: String,
    sink: Mutex<Sink>,
}

type Subs = Arc<Mutex<Vec<Arc<Sub>>>>;

/// A watcher driven by `emit`. A subscriber gets an event when its root is `""`, the event's path
/// itself, or a folder that is a prefix of it.
///
/// A sink must not call `emit` on the same watcher: the sink's lock is held while it runs, so that
/// deadlocks.
#[derive(Default)]
pub struct MemoryWatcher {
    subs: Subs,
    next: AtomicU64,
}

struct Unsubscribe {
    subs: Subs,
    id: u64,
}

impl Drop for Unsubscribe {
    fn drop(&mut self) {
        self.subs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|s| s.id != self.id);
    }
}

impl MemoryWatcher {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn emit(&self, event: FsEvent) {
        let path = event.path();
        let targets: Vec<Arc<Sub>> = self
            .subs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .filter(|s| {
                s.root.is_empty()
                    || path == s.root
                    || path
                        .strip_prefix(s.root.as_str())
                        .is_some_and(|rest| rest.starts_with('/'))
            })
            .cloned()
            .collect();
        for sub in targets {
            (sub.sink.lock().unwrap_or_else(PoisonError::into_inner))(event.clone());
        }
    }
}

impl Watcher for MemoryWatcher {
    fn watch(&self, root: &str, sink: Sink) -> Result<WatchGuard, CoreError> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let sub = Arc::new(Sub {
            id,
            root: root.to_string(),
            sink: Mutex::new(sink),
        });
        self.subs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(sub);
        Ok(WatchGuard::new(Box::new(Unsubscribe {
            subs: self.subs.clone(),
            id,
        })))
    }
}
