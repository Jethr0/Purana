// SPDX-License-Identifier: AGPL-3.0-or-later
//! Typed errors of the world file layer (spec D-11). No field holds an absolute path.

use thiserror::Error;

/// Every failure of `world-fs`. `code()` is the contract with `core-api`.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum FsError {
    /// The path is missing. Carries the world-relative path, or "" when there is none.
    #[error("not found: {0}")]
    NotFound(String),
    /// The path leaves the world or is not a valid world-relative path.
    #[error("outside the world: {0}")]
    OutsideWorld(String),
    /// A new name that cannot be used on every supported system.
    #[error("unportable name: {0}")]
    UnportableName(String),
    /// A path that names, or could alias, the index files.
    #[error("reserved path: {0}")]
    ReservedPath(String),
    /// An export target that a grant must never cover.
    #[error("export target refused")]
    ExportRefused,
    /// An export write without a grant.
    #[error("export not granted")]
    ExportNotGranted,
    /// Any other I/O failure. Holds the error kind only, never a path.
    #[error("i/o error: {0:?}")]
    Io(std::io::ErrorKind),
}

impl FsError {
    /// The stable error code. These strings must not be renamed.
    pub fn code(&self) -> &'static str {
        match self {
            FsError::NotFound(_) => "fs.not_found",
            FsError::OutsideWorld(_) => "fs.outside_world",
            FsError::UnportableName(_) => "fs.unportable_name",
            FsError::ReservedPath(_) => "fs.reserved_path",
            FsError::ExportRefused => "export.grant_refused",
            FsError::ExportNotGranted => "export.not_granted",
            FsError::Io(_) => "io.other",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_stable() {
        let cases = [
            (FsError::NotFound(String::new()), "fs.not_found"),
            (FsError::OutsideWorld(String::new()), "fs.outside_world"),
            (FsError::UnportableName(String::new()), "fs.unportable_name"),
            (FsError::ReservedPath(String::new()), "fs.reserved_path"),
            (FsError::ExportRefused, "export.grant_refused"),
            (FsError::ExportNotGranted, "export.not_granted"),
            (FsError::Io(std::io::ErrorKind::Other), "io.other"),
        ];
        for (err, code) in cases {
            assert_eq!(err.code(), code);
        }
    }
}
