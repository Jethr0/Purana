// SPDX-License-Identifier: AGPL-3.0-or-later
#![forbid(unsafe_code)]
//! Core's ports: the traits `purana-core` is generic over, their DTOs and `CoreError`
//! (spec D-16 items 2 and 4). The traits are synchronous.

mod error;
mod interrupt;
#[cfg(feature = "memory")]
pub mod memory;
mod platform;

pub use error::{CoreError, DbCode, ExportCode, FsCode};
pub use interrupt::{ConnId, InterruptHandle, InterruptRegistry};
pub use platform::OsPlatform;

/// A regular file in the world. `mtime_ms` is integer milliseconds (spec D-16 item 8, Q-21).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileInfo {
    pub path: String,
    pub size: u64,
    pub mtime_ms: i64,
}

pub trait FileStore: Send {
    /// Recursive; regular files only; world-relative POSIX paths; depth-first, each folder's entries
    /// in UTF-16 order by name (spec D-8 item 5).
    fn list(&self, dir: &str) -> Result<Vec<FileInfo>, CoreError>;
    /// Case-exact. `Err(CoreError::NotFound { .. })` when missing.
    fn read(&self, path: &str) -> Result<Vec<u8>, CoreError>;
    fn write_atomic(&self, path: &str, data: &[u8]) -> Result<(), CoreError>;
    fn rename(&self, from: &str, to: &str) -> Result<(), CoreError>;
    fn remove(&self, path: &str) -> Result<(), CoreError>;
    fn mkdirp(&self, path: &str) -> Result<(), CoreError>;
    fn stat(&self, path: &str) -> Result<Option<FileInfo>, CoreError>;
}

/// A file-system event. The path is world-relative; `""` in `Rescan` means the whole world.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsEvent {
    Add(String),
    Change(String),
    Unlink(String),
    Rescan(String),
}

impl FsEvent {
    pub fn path(&self) -> &str {
        match self {
            Self::Add(p) | Self::Change(p) | Self::Unlink(p) | Self::Rescan(p) => p,
        }
    }
}

/// Stops watching when dropped.
pub struct WatchGuard {
    _inner: Box<dyn std::any::Any + Send>,
}

impl std::fmt::Debug for WatchGuard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WatchGuard").finish_non_exhaustive()
    }
}

impl WatchGuard {
    pub fn new(inner: Box<dyn std::any::Any + Send>) -> Self {
        Self { _inner: inner }
    }
}

pub trait Watcher: Send {
    /// `sink` is called from the watcher's own thread. Dropping the guard stops watching.
    fn watch(&self, root: &str, sink: Box<dyn Fn(FsEvent) + Send>)
    -> Result<WatchGuard, CoreError>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    ReadWrite,
    ReadOnly,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

impl Rows {
    /// The value at `row` in the column named `column`, if both exist.
    pub fn get(&self, row: usize, column: &str) -> Option<&Value> {
        let col = self.columns.iter().position(|c| c == column)?;
        self.rows.get(row)?.get(col)
    }
}

/// `max_bytes` caps the result size (1 MB for query blocks and MCP, spec D-5 item 5).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueryLimits {
    pub timeout_ms: Option<u32>,
    pub max_rows: Option<u32>,
    pub max_bytes: Option<u32>,
}

impl QueryLimits {
    pub const NONE: QueryLimits = QueryLimits {
        timeout_ms: None,
        max_rows: None,
        max_bytes: None,
    };
}

pub trait Database: Send {
    type Conn: DbConnection;
    /// The open world's `.purana/index.sqlite`; the implementation derives the path.
    fn open_index(&self, mode: Mode) -> Result<Self::Conn, CoreError>;
    fn open_memory(&self) -> Result<Self::Conn, CoreError>;
    /// Deletes the reserved index files so core can rebuild. Only on core's explicit call.
    fn reset_index(&self) -> Result<(), CoreError>;
}

pub trait DbConnection: Send {
    fn exec(&self, sql: &str) -> Result<(), CoreError>;
    fn run(&self, sql: &str, params: &[Value]) -> Result<u64, CoreError>;
    /// Once per row, all or nothing; nests inside `transaction`.
    fn run_many(&self, sql: &str, rows: &[Vec<Value>]) -> Result<u64, CoreError>;
    fn all(&self, sql: &str, params: &[Value], limits: QueryLimits) -> Result<Rows, CoreError>;
    /// Registered in the `InterruptRegistry` when the connection opens.
    fn interrupt_handle(&self) -> Box<dyn InterruptHandle>;
    fn transaction<T>(&self, f: impl FnOnce(&Self) -> Result<T, CoreError>) -> Result<T, CoreError>
    where
        Self: Sized;
    fn close(self) -> Result<(), CoreError>
    where
        Self: Sized;
}

pub trait Platform: Send {
    /// Lowercase hex.
    fn sha256(&self, data: &[u8]) -> String;
    /// Lowercase hex.
    fn hmac_sha256(&self, key: &[u8], data: &[u8]) -> String;
    fn random_bytes(&self, n: usize) -> Result<Vec<u8>, CoreError>;
    /// Unix epoch milliseconds.
    fn now_ms(&self) -> i64;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Png,
    Jpeg,
    Webp,
}

/// Declared only; the export plan supplies an implementation.
pub trait ImageCodec: Send {
    /// Export only. Drops all metadata (M1 section 10.3).
    fn reencode(&self, data: &[u8], kind: ImageKind) -> Result<Vec<u8>, CoreError>;
}
