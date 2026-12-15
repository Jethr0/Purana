// SPDX-License-Identifier: AGPL-3.0-or-later
//! Audiences and viewers.

use crate::problems::ProblemCode;
use indexmap::{IndexMap, IndexSet};

/// Player and group ids that may see something, in insertion order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Audience(IndexSet<String>);

impl Audience {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn from_ids<I, S>(ids: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self(ids.into_iter().map(Into::into).collect())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.0.contains(id)
    }

    pub fn iter(&self) -> impl Iterator<Item = &String> {
        self.0.iter()
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ViewerRegistry {
    pub players: IndexSet<String>,
    pub groups: IndexMap<String, IndexSet<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Viewer {
    Everyone,
    Player(String),
    Group(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisibilityProblem {
    pub code: ProblemCode,
    pub message: String,
}
