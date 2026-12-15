// SPDX-License-Identifier: AGPL-3.0-or-later
//! World settings (`purana.yaml`).

use crate::json_text::Object;

#[derive(Debug, Clone, PartialEq)]
pub struct WorldSettings {
    pub format: f64,
    pub name: String,
    pub language: String,
    pub modules: Object,
    pub players: Vec<Player>,
    pub groups: Vec<Group>,
    pub auto_assign: AutoAssign,
    pub ignore: Vec<String>,
    pub export: ExportSettings,
    pub passthrough_keys: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Player {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoAssign {
    Ask,
    Always,
    Never,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportSettings {
    pub targets: Vec<ExportTarget>,
    pub site_title: Option<String>,
    pub custom_css: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportTarget {
    pub id: String,
    pub viewer: String,
    pub out: String,
    pub allow_user_import: bool,
}
