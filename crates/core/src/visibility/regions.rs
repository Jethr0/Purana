// SPDX-License-Identifier: AGPL-3.0-or-later
//! Visibility regions of a body.

use super::audience::Audience;
use crate::problems::{ProblemCode, Severity};

/// Offsets are into the body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Region {
    pub ord: u32,
    pub start: usize,
    pub end: usize,
    pub start16: u32,
    pub end16: u32,
    pub audience: Audience,
    pub is_marker: bool,
}

/// Offsets are into the body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegionProblem {
    pub code: ProblemCode,
    pub severity: Severity,
    pub message: String,
    pub start: usize,
    pub start16: u32,
}
