// SPDX-License-Identifier: AGPL-3.0-or-later
//! The world scan.

use super::classify::PathKind;
use super::entry_facts::{EntryFacts, FileMeta};
use super::settings::WorldSettings;
use crate::problems::Problem;
use crate::templates::template::Template;
use crate::visibility::audience::ViewerRegistry;
use indexmap::IndexMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    pub meta: FileMeta,
    pub kind: PathKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Quarantined {
    pub facts: EntryFacts,
    pub canonical_path: String,
}

/// `templates` is in template-path order, as the TypeScript `Map`.
#[derive(Debug, Clone, PartialEq)]
pub struct WorldScan {
    pub settings: WorldSettings,
    pub registry: ViewerRegistry,
    pub templates: IndexMap<String, Template>,
    pub entries: Vec<EntryFacts>,
    pub quarantined: Vec<Quarantined>,
    pub generators: Vec<EntryFacts>,
    pub assets: Vec<FileMeta>,
    pub files: Vec<ScannedFile>,
    pub problems: Vec<Problem>,
}
