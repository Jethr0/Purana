// SPDX-License-Identifier: AGPL-3.0-or-later
use crate::{CoreError, FileInfo, FileStore};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

struct Entry {
    /// Insertion number, so re-keying never depends on map order.
    seq: u64,
    path: String,
    data: Vec<u8>,
    mtime_ms: i64,
}

#[derive(Default)]
struct State {
    case_insensitive: bool,
    /// Keyed by the folded path; `Entry::path` keeps the stored (case-preserved) name.
    files: HashMap<String, Entry>,
    clock: i64,
    seq: u64,
}

impl State {
    fn fold(&self, path: &str) -> String {
        if self.case_insensitive {
            path.to_lowercase()
        } else {
            path.to_string()
        }
    }

    /// Replacing a file under another case gives it the new name, as an atomic rename onto it does.
    fn put(&mut self, path: &str, data: Vec<u8>) {
        self.clock += 1;
        self.seq += 1;
        let entry = Entry {
            path: path.to_string(),
            data,
            seq: self.seq,
            mtime_ms: self.clock,
        };
        let key = self.fold(path);
        self.files.insert(key, entry);
    }

    /// Case-exact lookup (stat, read, set_mtime).
    fn exact(&self, path: &str) -> Option<&Entry> {
        self.files.get(&self.fold(path)).filter(|e| e.path == path)
    }
}

fn info(e: &Entry) -> FileInfo {
    FileInfo {
        path: e.path.clone(),
        size: e.data.len() as u64,
        mtime_ms: e.mtime_ms,
    }
}

fn not_found(path: &str) -> CoreError {
    CoreError::NotFound {
        path: path.to_string(),
    }
}

/// An in-memory `FileStore`. `mtime_ms` is a counter that increments on every write and rename.
#[derive(Default)]
pub struct MemoryFileStore {
    state: Mutex<State>,
}

impl MemoryFileStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Seeds get increasing mtimes starting at 1, in the order given.
    pub fn with_files(files: impl IntoIterator<Item = (String, Vec<u8>)>) -> Self {
        let store = Self::new();
        {
            let mut st = store.lock();
            for (path, data) in files {
                st.put(&path, data);
            }
        }
        store
    }

    /// Emulates a case-insensitive, case-preserving file system: one file per case-folded path, and
    /// write, rename and remove find an existing file by any case. `stat` and `read` stay case-exact.
    pub fn case_insensitive(self) -> Self {
        let mut st = self
            .state
            .into_inner()
            .unwrap_or_else(PoisonError::into_inner);
        st.case_insensitive = true;
        let mut seeds: Vec<Entry> = st.files.drain().map(|(_, e)| e).collect();
        seeds.sort_by_key(|e| e.seq);
        for e in seeds {
            let key = st.fold(&e.path);
            st.files.insert(key, e);
        }
        Self {
            state: Mutex::new(st),
        }
    }

    /// Every file, in UTF-16 path order.
    pub fn snapshot(&self) -> Vec<(String, Vec<u8>)> {
        let st = self.lock();
        sorted(st.files.values())
            .into_iter()
            .map(|e| (e.path.clone(), e.data.clone()))
            .collect()
    }

    pub fn set_mtime(&self, path: &str, ms: i64) -> Result<(), CoreError> {
        let mut st = self.lock();
        let key = st.fold(path);
        match st.files.get_mut(&key).filter(|e| e.path == path) {
            Some(e) => {
                e.mtime_ms = ms;
                Ok(())
            }
            None => Err(not_found(path)),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Depth-first, each folder's entries by name in UTF-16 order: compare paths segment by segment.
fn sorted<'a>(entries: impl Iterator<Item = &'a Entry>) -> Vec<&'a Entry> {
    let mut v: Vec<&Entry> = entries.collect();
    v.sort_by_cached_key(|e| {
        e.path
            .split('/')
            .map(|s| s.encode_utf16().collect::<Vec<u16>>())
            .collect::<Vec<_>>()
    });
    v
}

impl FileStore for MemoryFileStore {
    fn list(&self, dir: &str) -> Result<Vec<FileInfo>, CoreError> {
        let st = self.lock();
        // Like the TypeScript store: "" lists everything; "/" (all slashes) matches nothing.
        let prefix = if dir.is_empty() {
            String::new()
        } else {
            st.fold(&format!("{}/", dir.trim_end_matches('/')))
        };
        Ok(sorted(
            st.files
                .iter()
                .filter(|(k, _)| k.starts_with(&prefix))
                .map(|(_, e)| e),
        )
        .into_iter()
        .map(info)
        .collect())
    }

    fn read(&self, path: &str) -> Result<Vec<u8>, CoreError> {
        self.lock()
            .exact(path)
            .map(|e| e.data.clone())
            .ok_or_else(|| not_found(path))
    }

    fn write_atomic(&self, path: &str, data: &[u8]) -> Result<(), CoreError> {
        self.lock().put(path, data.to_vec());
        Ok(())
    }

    fn rename(&self, from: &str, to: &str) -> Result<(), CoreError> {
        let mut st = self.lock();
        let key = st.fold(from);
        let entry = st.files.remove(&key).ok_or_else(|| not_found(from))?;
        st.put(to, entry.data);
        Ok(())
    }

    fn remove(&self, path: &str) -> Result<(), CoreError> {
        let mut st = self.lock();
        let key = st.fold(path);
        st.files
            .remove(&key)
            .map(|_| ())
            .ok_or_else(|| not_found(path))
    }

    fn mkdirp(&self, _path: &str) -> Result<(), CoreError> {
        Ok(())
    }

    fn stat(&self, path: &str) -> Result<Option<FileInfo>, CoreError> {
        Ok(self.lock().exact(path).map(info))
    }
}
