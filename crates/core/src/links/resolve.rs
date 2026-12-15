// SPDX-License-Identifier: AGPL-3.0-or-later
//! Link resolution against the entry catalog.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogEntry {
    pub id: String,
    pub path: String,
    pub title: String,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    Resolved { id: String },
    ResolvedAsset { path: String },
    Unresolved,
    Ambiguous { candidates: Vec<String> },
}
