// SPDX-License-Identifier: AGPL-3.0-or-later
//! Body facts: links, tags, text runs and headings.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    Wikilink,
    Embed,
    Mdlink,
}

impl LinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Wikilink => "wikilink",
            Self::Embed => "embed",
            Self::Mdlink => "mdlink",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawLink {
    pub kind: LinkKind,
    pub raw: String,
    pub target: String,
    pub heading: Option<String>,
    pub block_id: Option<String>,
    pub label: Option<String>,
    pub start: usize,
    pub start16: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextRun {
    pub start: usize,
    pub start16: u32,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heading {
    pub depth: u8,
    pub text: String,
    pub start: usize,
    pub start16: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodyFacts {
    pub links: Vec<RawLink>,
    pub tags: Vec<String>,
    pub text: Vec<TextRun>,
    pub headings: Vec<Heading>,
}
