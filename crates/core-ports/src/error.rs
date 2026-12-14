// SPDX-License-Identifier: AGPL-3.0-or-later
//! `CoreError` and its stable dotted codes (spec D-16 item 4). Codes are never renamed; a new code is
//! added here with a test. `core-api` maps errors to the wire shape, so no `Serialize` here.

use thiserror::Error;

/// Why a path was refused (`fs.*` codes other than not-found).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FsCode {
    OutsideWorld,
    UnportableName,
    ReservedPath,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DbCode {
    WriterBusy,
    Denied,
    Sql,
    QueryTimeout,
    IntegerOutOfRange,
    UnknownHandle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportCode {
    NotGranted,
    GrantRefused,
}

/// A failure to do what was asked. Findings about the world are `Problem`s in `purana-core`, not errors.
/// `detail` strings must already be sanitised by their producer (no absolute path outside the world).
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CoreError {
    #[error("file not found: {}", shown(.path))]
    NotFound { path: String },
    #[error("{}: {}", fs_message(*.code), shown(.path))]
    Fs { code: FsCode, path: String },
    #[error("entry not found: {id}")]
    EntryNotFound { id: String },
    #[error("no world is open")]
    NoWorld,
    #[error("the folder is not a world (no purana.yaml)")]
    NotAWorld,
    #[error("that folder is refused as a world root")]
    RootRefused,
    #[error("{}: {detail}", db_message(*.code))]
    Db { code: DbCode, detail: String },
    #[error("{}", export_message(*.code))]
    Export { code: ExportCode },
    #[error("invalid edit: {detail}")]
    EditInvalid { detail: String },
    #[error("payload too large")]
    PayloadTooLarge,
    #[error("i/o error: {detail}")]
    Io { detail: String },
}

impl CoreError {
    /// The stable dotted code (spec D-11, D-16 item 4).
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound { .. } => "fs.not_found",
            Self::Fs { code, .. } => match code {
                FsCode::OutsideWorld => "fs.outside_world",
                FsCode::UnportableName => "fs.unportable_name",
                FsCode::ReservedPath => "fs.reserved_path",
            },
            Self::EntryNotFound { .. } => "entry.not_found",
            Self::NoWorld => "world.none_open",
            Self::NotAWorld => "world.not_a_world",
            Self::RootRefused => "world.root_refused",
            Self::Db { code, .. } => match code {
                DbCode::WriterBusy => "db.writer_busy",
                DbCode::Denied => "db.denied",
                DbCode::Sql => "db.sql",
                DbCode::QueryTimeout => "db.query_timeout",
                DbCode::IntegerOutOfRange => "db.integer_out_of_range",
                DbCode::UnknownHandle => "db.unknown_handle",
            },
            Self::Export { code } => match code {
                ExportCode::NotGranted => "export.not_granted",
                ExportCode::GrantRefused => "export.grant_refused",
            },
            Self::EditInvalid { .. } => "edit.invalid",
            Self::PayloadTooLarge => "ipc.payload_too_large",
            Self::Io { .. } => "io.other",
        }
    }

    /// True only for `NotFound`: the distinct "file is missing" case callers branch on.
    pub fn is_not_found(&self) -> bool {
        matches!(self, Self::NotFound { .. })
    }

    /// The world-relative path the error is about, when it has one.
    pub fn path(&self) -> Option<&str> {
        match self {
            Self::NotFound { path } | Self::Fs { path, .. } => Some(path),
            _ => None,
        }
    }
}

fn fs_message(code: FsCode) -> &'static str {
    match code {
        FsCode::OutsideWorld => "path is outside the world",
        FsCode::UnportableName => "name is not portable across systems",
        FsCode::ReservedPath => "path is reserved",
    }
}

fn db_message(code: DbCode) -> &'static str {
    match code {
        DbCode::WriterBusy => "the index is busy",
        DbCode::Denied => "statement not allowed",
        DbCode::Sql => "sql error",
        DbCode::QueryTimeout => "query timed out",
        DbCode::IntegerOutOfRange => "integer out of range",
        DbCode::UnknownHandle => "unknown database handle",
    }
}

fn export_message(code: ExportCode) -> &'static str {
    match code {
        ExportCode::NotGranted => "export folder not granted",
        ExportCode::GrantRefused => "export folder grant refused",
    }
}

/// A path for a message: world-relative paths are shown; anything that looks absolute is withheld.
fn shown(path: &str) -> &str {
    let b = path.as_bytes();
    let drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    if path.starts_with('/') || path.starts_with('\\') || path.contains('\\') || drive {
        "(path withheld)"
    } else {
        path
    }
}
