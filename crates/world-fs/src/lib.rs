// SPDX-License-Identifier: AGPL-3.0-or-later
#![forbid(unsafe_code)]

pub mod change;
pub mod error;
pub mod name;
pub mod read;
pub mod scope;

pub use error::FsError;
pub use name::{
    check_portable_name, is_reserved_index_path, is_reserved_or_prefix, validate_rel,
    validate_rel_allow_empty,
};
pub use scope::{WorldScope, canonical_dir, open_ambient_dir};

// Declared now, used by the read and change modules (Tasks 9 to 13).
use cap_fs_ext as _;
