// SPDX-License-Identifier: AGPL-3.0-or-later
//! Top-level block ranges.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockKind {
    Paragraph,
    Heading,
    ThematicBreak,
    Blockquote,
    List,
    Code,
    Html,
    Definition,
    FootnoteDefinition,
    Table,
    Raw,
}

impl BlockKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Paragraph => "paragraph",
            Self::Heading => "heading",
            Self::ThematicBreak => "thematicBreak",
            Self::Blockquote => "blockquote",
            Self::List => "list",
            Self::Code => "code",
            Self::Html => "html",
            Self::Definition => "definition",
            Self::FootnoteDefinition => "footnoteDefinition",
            Self::Table => "table",
            Self::Raw => "raw",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlockRange {
    pub block_idx: u32,
    pub start: u32,
    pub end: u32,
    pub kind: BlockKind,
}
