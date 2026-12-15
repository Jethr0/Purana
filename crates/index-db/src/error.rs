// SPDX-License-Identifier: AGPL-3.0-or-later
//! The crate's typed error. Messages never hold an absolute path.

/// An index-db failure. `code()` gives the stable dotted code from the desktop-shell spec, D-11.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DbError {
    /// No world is open, so no index file can be opened.
    #[error("no world is open")]
    NoWorld,
    /// A read-write index handle is already open.
    #[error("the index already has a writer")]
    WriterBusy,
    /// The statement or the file is refused.
    #[error("denied")]
    Denied,
    /// The query's own `timeout_ms` elapsed.
    #[error("the query timed out")]
    QueryTimeout,
    /// An integer is outside plus or minus (2^53 - 1).
    #[error("integer outside the range a number can hold exactly")]
    IntegerOutOfRange,
    /// The handle does not exist or was closed.
    #[error("unknown handle")]
    UnknownHandle,
    /// A SQL error, with sanitised text.
    #[error("{0}")]
    Sql(String),
    /// A file-system error, with sanitised text.
    #[error("{0}")]
    Io(String),
}

impl DbError {
    /// The stable error code (spec D-11).
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::NoWorld => "world.none_open",
            Self::WriterBusy => "db.writer_busy",
            Self::Denied => "db.denied",
            Self::QueryTimeout => "db.query_timeout",
            Self::IntegerOutOfRange => "db.integer_out_of_range",
            Self::UnknownHandle => "db.unknown_handle",
            Self::Sql(_) => "db.sql",
            Self::Io(_) => "io.other",
        }
    }
}

/// Maps a rusqlite error to `db.sql`. Memory handles have no path to leak; the file-handle
/// open path (Task 1) maps open errors to fixed messages itself.
pub(crate) fn sql_err(e: &rusqlite::Error) -> DbError {
    DbError::Sql(e.to_string())
}
