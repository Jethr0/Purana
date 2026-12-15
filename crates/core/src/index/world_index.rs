// SPDX-License-Identifier: AGPL-3.0-or-later
//! The world index: open, rebuild, sync.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renamed {
    pub from: String,
    pub to: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncReport {
    pub rebuilt: bool,
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
    pub renamed: Vec<Renamed>,
    pub problem_count: u32,
}
