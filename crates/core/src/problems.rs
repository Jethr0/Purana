// SPDX-License-Identifier: AGPL-3.0-or-later
//! Problems found while reading a world (M1 spec section 14).

use crate::json_text::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warning => "warning",
            Self::Info => "info",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProblemCode {
    SettingsMissing,
    SettingsInvalid,
    SettingsUnknownKey,
    SettingsReservedViewerId,
    SettingsNestedGroup,
    SettingsDuplicateViewerId,
    FrontmatterInvalidYaml,
    IdMissing,
    IdInvalid,
    IdDuplicate,
    FileSyncConflict,
    FileUnreadable,
    FileHardLinked,
    FileUnportableName,
    LinkAmbiguous,
    LinkUnresolved,
    VisibilityMalformedValue,
    VisibilityUnknownId,
    VisibilityMalformedMarker,
    VisibilityUnclosedMarker,
    VisibilityUnmatchedClose,
    VisibilityPossibleTypo,
    TemplateInvalid,
    TemplateReservedKey,
    TemplateVersionNotRaised,
    TemplateUnknown,
    FieldKindMismatch,
    FieldRequiredMissing,
}

impl ProblemCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SettingsMissing => "settings.missing",
            Self::SettingsInvalid => "settings.invalid",
            Self::SettingsUnknownKey => "settings.unknown-key",
            Self::SettingsReservedViewerId => "settings.reserved-viewer-id",
            Self::SettingsNestedGroup => "settings.nested-group",
            Self::SettingsDuplicateViewerId => "settings.duplicate-viewer-id",
            Self::FrontmatterInvalidYaml => "frontmatter.invalid-yaml",
            Self::IdMissing => "id.missing",
            Self::IdInvalid => "id.invalid",
            Self::IdDuplicate => "id.duplicate",
            Self::FileSyncConflict => "file.sync-conflict",
            Self::FileUnreadable => "file.unreadable",
            Self::FileHardLinked => "file.hard-linked",
            Self::FileUnportableName => "file.unportable-name",
            Self::LinkAmbiguous => "link.ambiguous",
            Self::LinkUnresolved => "link.unresolved",
            Self::VisibilityMalformedValue => "visibility.malformed-value",
            Self::VisibilityUnknownId => "visibility.unknown-id",
            Self::VisibilityMalformedMarker => "visibility.malformed-marker",
            Self::VisibilityUnclosedMarker => "visibility.unclosed-marker",
            Self::VisibilityUnmatchedClose => "visibility.unmatched-close",
            Self::VisibilityPossibleTypo => "visibility.possible-typo",
            Self::TemplateInvalid => "template.invalid",
            Self::TemplateReservedKey => "template.reserved-key",
            Self::TemplateVersionNotRaised => "template.version-not-raised",
            Self::TemplateUnknown => "template.unknown",
            Self::FieldKindMismatch => "field.kind-mismatch",
            Self::FieldRequiredMissing => "field.required-missing",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Problem {
    pub path: String,
    pub code: ProblemCode,
    pub severity: Severity,
    pub message: String,
    pub start_offset: Option<u32>,
    pub data: Option<Value>,
}
