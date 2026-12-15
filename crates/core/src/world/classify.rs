// SPDX-License-Identifier: AGPL-3.0-or-later
//! Path classes.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathKind {
    Settings,
    Template,
    Markdown,
    Asset,
    Other,
    Ignored,
}

impl PathKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::Template => "template",
            Self::Markdown => "markdown",
            Self::Asset => "asset",
            Self::Other => "other",
            Self::Ignored => "ignored",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncConflict {
    Dropbox,
    Syncthing,
    Generic,
}
