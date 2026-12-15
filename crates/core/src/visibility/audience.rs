// SPDX-License-Identifier: AGPL-3.0-or-later
//! Audiences and viewers.

use crate::json_text::Value;
use crate::problems::ProblemCode;
use crate::text::utf16_cmp;
use indexmap::{IndexMap, IndexSet};
use std::fmt::Write as _;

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

    /// `audienceToJson`: the ids sorted by UTF-16 code unit, as JSON text.
    pub fn to_json(&self) -> String {
        let mut ids: Vec<&String> = self.0.iter().collect();
        ids.sort_by(|a, b| utf16_cmp(a, b));
        let mut out = String::from("[");
        for (i, id) in ids.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            for c in id.chars() {
                match c {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\u{8}' => out.push_str("\\b"),
                    '\u{c}' => out.push_str("\\f"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => {
                        let _ = write!(out, "\\u{:04x}", c as u32);
                    }
                    c => out.push(c),
                }
            }
            out.push('"');
        }
        out.push(']');
        out
    }

    /// `intersect`: the ids of `self` that are also in `other`, in the order of `self`.
    pub fn intersect(&self, other: &Audience) -> Audience {
        Audience(
            self.0
                .iter()
                .filter(|id| other.0.contains(*id))
                .cloned()
                .collect(),
        )
    }

    /// Set equality; insertion order does not matter.
    pub fn same_as(&self, other: &Audience) -> bool {
        self.0.len() == other.0.len() && self.0.iter().all(|id| other.0.contains(id))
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

fn is_id(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

fn dm(problem: Option<VisibilityProblem>) -> (Audience, Option<VisibilityProblem>) {
    (Audience::empty(), problem)
}

fn malformed(message: &str) -> (Audience, Option<VisibilityProblem>) {
    dm(Some(VisibilityProblem {
        code: ProblemCode::VisibilityMalformedValue,
        message: message.to_string(),
    }))
}

/// Fail closed: anything missing, malformed or unknown is DM-only (empty audience). `None` is an
/// absent key; `Some(Value::Null)` is malformed.
pub fn normalise_visibility(
    raw: Option<&Value>,
    reg: &ViewerRegistry,
) -> (Audience, Option<VisibilityProblem>) {
    let raw = match raw {
        None => return dm(None),
        Some(Value::String(s)) if s == "dm" => return dm(None),
        Some(Value::String(s)) if s == "everyone" => {
            let mut ids: IndexSet<String> = reg.players.clone();
            ids.insert("public".to_string());
            return (Audience(ids), None);
        }
        Some(Value::Array(items)) => items,
        Some(_) => {
            return malformed(
                "Visibility must be \"dm\", \"everyone\", or a list of player and group ids.",
            );
        }
    };
    if raw.is_empty() {
        return malformed("Visibility list is empty.");
    }
    let mut ids: Vec<&str> = Vec::new();
    for x in raw {
        let Value::String(x) = x else {
            return malformed("Visibility list entries must be ids (a-z, 0-9, \"-\").");
        };
        if !is_id(x) {
            return malformed("Visibility list entries must be ids (a-z, 0-9, \"-\").");
        }
        if x == "dm" || x == "everyone" {
            return malformed(&format!("\"{x}\" cannot be combined with ids in a list."));
        }
        ids.push(x);
    }
    let unknown: IndexSet<&str> = ids
        .iter()
        .copied()
        .filter(|id| !reg.players.contains(*id) && !reg.groups.contains_key(*id))
        .collect();
    if !unknown.is_empty() {
        let list: Vec<&str> = unknown.into_iter().collect();
        return dm(Some(VisibilityProblem {
            code: ProblemCode::VisibilityUnknownId,
            message: format!("Unknown player or group id: {}.", list.join(", ")),
        }));
    }
    let mut out: IndexSet<String> = IndexSet::new();
    for id in ids {
        if reg.players.contains(id) {
            out.insert(id.to_string());
        } else if let Some(members) = reg.groups.get(id) {
            out.extend(members.iter().cloned());
        }
    }
    (Audience(out), None)
}

/// The principal set of a viewer; `None` for an unknown viewer or an empty group.
pub fn viewer_principals(v: &Viewer, reg: &ViewerRegistry) -> Option<Audience> {
    match v {
        Viewer::Everyone => Some(Audience::from_ids(["public"])),
        Viewer::Player(id) => reg
            .players
            .contains(id)
            .then(|| Audience::from_ids([id.as_str()])),
        Viewer::Group(id) => reg
            .groups
            .get(id)
            .filter(|members| !members.is_empty())
            .map(|members| Audience(members.clone())),
    }
}

/// Visible iff `principals` is non-empty and a subset of the item's audience.
pub fn is_visible_to(item: &Audience, principals: &Audience) -> bool {
    !principals.is_empty() && principals.iter().all(|p| item.contains(p))
}
