// SPDX-License-Identifier: AGPL-3.0-or-later
//! Entry templates and field checks.

use crate::json_text::{Object, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldKind {
    Text,
    Entry,
    Enum,
    Number,
    Date,
    Image,
    List,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relation {
    pub label: String,
    pub inverse: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FieldDef {
    pub key: String,
    pub kind: FieldKind,
    pub label: String,
    pub help: Option<String>,
    pub default: Option<Value>,
    pub required: bool,
    pub visibility: Value,
    pub multiline: Option<bool>,
    pub max_length: Option<f64>,
    pub targets: Option<Vec<String>>,
    pub relation: Option<Relation>,
    pub options: Option<Vec<String>>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub integer: Option<bool>,
    pub of: Option<Box<InnerFieldDef>>,
}

/// The element definition of a list field: a field without a key, label, required flag,
/// visibility or relation.
#[derive(Debug, Clone, PartialEq)]
pub struct InnerFieldDef {
    pub kind: FieldKind,
    pub help: Option<String>,
    pub default: Option<Value>,
    pub multiline: Option<bool>,
    pub max_length: Option<f64>,
    pub targets: Option<Vec<String>>,
    pub options: Option<Vec<String>>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub integer: Option<bool>,
    pub of: Option<Box<InnerFieldDef>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldGroup {
    pub label: String,
    pub fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub version: f64,
    pub folder: Option<String>,
    pub icon: Option<String>,
    pub portrait: Option<String>,
    pub name_from: Vec<String>,
    pub fields: Vec<FieldDef>,
    pub groups: Vec<FieldGroup>,
    pub body: Option<String>,
    pub migrations: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelationRef {
    pub field: String,
    pub dst_id: String,
    pub label: String,
    pub inverse_label: String,
    pub ord: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FieldCheck {
    pub values: Object,
    pub mismatched: Vec<String>,
    pub missing_required: Vec<String>,
    pub unknown_keys: Vec<String>,
}
