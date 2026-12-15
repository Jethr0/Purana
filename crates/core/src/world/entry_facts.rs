// SPDX-License-Identifier: AGPL-3.0-or-later
//! Facts read from one entry file.

use crate::json_text::Object;
use crate::markdown::parse::RawLink;
use crate::problems::Problem;
use crate::templates::template::{RelationRef, Template};
use crate::visibility::audience::{Audience, ViewerRegistry};
use crate::visibility::regions::Region;
use crate::world::settings::WorldSettings;
use indexmap::{IndexMap, IndexSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMeta {
    pub path: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FtsRow {
    pub part: String,
    pub block_ord: Option<u32>,
    pub title: String,
    pub aliases: String,
    pub body: String,
    pub fields: String,
}

/// `link.start` and `link.start16` are body offsets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntryLink {
    pub link: RawLink,
    pub region_ord: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EntryFacts {
    pub file: FileMeta,
    pub id: String,
    pub has_id: bool,
    pub title: String,
    pub template: Option<String>,
    pub template_version: Option<f64>,
    pub is_generator: bool,
    pub generator_key: Option<String>,
    pub audience: Audience,
    pub fields: Object,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub source: Option<String>,
    pub generators: Vec<String>,
    pub body_start: usize,
    pub body_start16: u32,
    pub body_sha256: String,
    pub regions: Vec<Region>,
    pub links: Vec<EntryLink>,
    pub relations: Vec<RelationRef>,
    pub fts: Vec<FtsRow>,
    pub invalid_yaml: bool,
    pub problems: Vec<Problem>,
}

#[derive(Debug, Clone, Copy)]
pub struct EntryContext<'a> {
    pub settings: &'a WorldSettings,
    pub registry: &'a ViewerRegistry,
    pub templates: &'a IndexMap<String, Template>,
    pub invalid_templates: &'a IndexSet<String>,
}
