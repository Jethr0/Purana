// SPDX-License-Identifier: AGPL-3.0-or-later
//! Frontmatter split.

use crate::json_text::Object;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Eol {
    Lf,
    CrLf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontmatterError {
    pub message: String,
    pub line: u32,
    pub column: u32,
}

/// Byte and UTF-16 offsets are into the BOM-less text.
#[derive(Debug, Clone, PartialEq)]
pub struct FrontmatterSplit<'a> {
    pub bom: bool,
    pub eol: Eol,
    pub data: Option<Object>,
    pub error: Option<FrontmatterError>,
    pub frontmatter_end: usize,
    pub frontmatter_end16: u32,
    pub body: &'a str,
    pub body_start: usize,
    pub body_start16: u32,
}
