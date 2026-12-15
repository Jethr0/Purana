// SPDX-License-Identifier: AGPL-3.0-or-later
#![forbid(unsafe_code)]
//! Hardened SQLite layer. This part: the handle table, memory handles and the query surface.

pub mod adapter;
mod error;
mod open;
mod query;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{Connection, InterruptHandle};

pub use error::DbError;
pub use query::RowSet;

/// A handle id. Ids are never reused within a process run.
pub type HandleId = u32;

/// How an index file is opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    ReadWrite,
    ReadOnly,
}

pub(crate) struct Handle {
    /// `None` once closed.
    pub(crate) conn: Mutex<Option<Connection>>,
    pub(crate) interrupt: InterruptHandle,
    /// Set by `close`; queries check it before stepping.
    pub(crate) closing: AtomicBool,
}

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Handle {
    /// Runs `f` on the connection. Calls on one handle are serialised by the mutex.
    pub(crate) fn with<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, DbError>,
    ) -> Result<T, DbError> {
        let guard = lock(&self.conn);
        match guard.as_ref() {
            Some(c) => f(c),
            None => Err(DbError::UnknownHandle),
        }
    }
}

/// The handle table and the entry point of the crate.
pub struct IndexDb {
    // Used by the file-handle open path (Task 1).
    _world_root: Option<PathBuf>,
    next: AtomicU32,
    table: Mutex<HashMap<HandleId, Arc<Handle>>>,
}

/// Interrupts whatever query is running on one handle. Safe to call from any thread, at any time.
#[derive(Clone)]
pub struct IndexInterrupt {
    handle: Arc<Handle>,
}

impl IndexInterrupt {
    /// Interrupts the running query, if any. The handle stays usable.
    pub fn interrupt(&self) {
        self.handle.interrupt.interrupt();
    }
}

impl IndexDb {
    /// `canonical_world_root` is `None` when no world is open; memory handles work either way.
    #[must_use]
    pub fn new(canonical_world_root: Option<PathBuf>) -> Self {
        Self {
            _world_root: canonical_world_root,
            next: AtomicU32::new(0),
            table: Mutex::new(HashMap::new()),
        }
    }

    /// Opens an in-memory database.
    ///
    /// # Errors
    /// `db.sql` if SQLite cannot open or set up the connection.
    pub fn open_memory(&self) -> Result<HandleId, DbError> {
        let conn = open::open_memory_handle()?;
        Ok(self.store(conn))
    }

    fn store(&self, conn: Connection) -> HandleId {
        let handle = Arc::new(Handle {
            interrupt: conn.get_interrupt_handle(),
            closing: AtomicBool::new(false),
            conn: Mutex::new(Some(conn)),
        });
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        lock(&self.table).insert(id, handle);
        id
    }

    pub(crate) fn get(&self, h: HandleId) -> Result<Arc<Handle>, DbError> {
        lock(&self.table)
            .get(&h)
            .cloned()
            .ok_or(DbError::UnknownHandle)
    }

    /// An interrupter for handle `h`.
    ///
    /// # Errors
    /// `db.unknown_handle` if `h` does not exist.
    pub fn interrupt_handle(&self, h: HandleId) -> Result<IndexInterrupt, DbError> {
        Ok(IndexInterrupt {
            handle: self.get(h)?,
        })
    }

    /// Interrupts a running query on `h`, waits for it, then closes the handle.
    ///
    /// # Errors
    /// `db.unknown_handle` if `h` does not exist.
    pub fn close(&self, h: HandleId) -> Result<(), DbError> {
        let handle = lock(&self.table).remove(&h).ok_or(DbError::UnknownHandle)?;
        handle.closing.store(true, Ordering::SeqCst);
        // `interrupt` does nothing while a query is still preparing or binding, so keep
        // interrupting until the lock is ours.
        loop {
            handle.interrupt.interrupt();
            match handle.conn.try_lock() {
                Ok(mut g) => break drop(g.take()),
                Err(std::sync::TryLockError::Poisoned(e)) => break drop(e.into_inner().take()),
                Err(std::sync::TryLockError::WouldBlock) => {
                    std::thread::sleep(std::time::Duration::from_millis(10))
                }
            }
        }
        Ok(())
    }

    /// Interrupts and closes every handle that exists when it is called. A handle opened
    /// concurrently may survive.
    pub fn close_all(&self) {
        let ids: Vec<HandleId> = lock(&self.table).keys().copied().collect();
        for id in ids {
            let _ = self.close(id);
        }
    }
}

const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<IndexInterrupt>();
    assert_send_sync::<IndexDb>();
};
