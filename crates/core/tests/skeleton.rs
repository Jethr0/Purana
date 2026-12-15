// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(clippy::disallowed_methods)]
//! Constructs every public shared type, so a renamed or removed field breaks the build here, in the
//! pull request that owns the type.

#[path = "support/fixtures.rs"]
mod fixtures;

use indexmap::{IndexMap, IndexSet};
use purana_core::json_text::{Object, Value};
use purana_core::links::resolve::{CatalogEntry, Resolution};
use purana_core::markdown::blocks::{BlockKind, BlockRange};
use purana_core::markdown::parse::{BodyFacts, Heading, LinkKind, RawLink, TextRun};
use purana_core::parse::frontmatter::{Eol, FrontmatterError, FrontmatterSplit};
use purana_core::problems::{Problem, ProblemCode, Severity};
use purana_core::templates::template::{
    FieldCheck, FieldDef, FieldGroup, FieldKind, InnerFieldDef, Relation, RelationRef, Template,
};
use purana_core::visibility::audience::{Audience, Viewer, ViewerRegistry, VisibilityProblem};
use purana_core::visibility::regions::{Region, RegionProblem};
use purana_core::world::classify::{PathKind, SyncConflict};
use purana_core::world::entry_facts::{EntryContext, EntryFacts, EntryLink, FileMeta, FtsRow};
use purana_core::world::load::{Quarantined, ScannedFile, WorldScan};
use purana_core::world::settings::{
    AutoAssign, ExportSettings, ExportTarget, Group, Player, WorldSettings,
};

fn obj(pairs: &[(&str, f64)]) -> Object {
    let mut o = Object::new();
    for (k, v) in pairs {
        o.insert((*k).to_string(), Value::Number(*v));
    }
    o
}

fn keys(o: &Object) -> Vec<String> {
    o.keys().cloned().collect()
}

// TS: packages/core/test (new in the port) "object keeps JavaScript key order"
#[test]
fn object_keeps_javascript_key_order() {
    let o = obj(&[
        ("b", 1.0),
        ("2", 1.0),
        ("a", 1.0),
        ("1", 1.0),
        ("4294967295", 1.0),
    ]);
    assert_eq!(keys(&o), ["1", "2", "b", "a", "4294967295"]);
    let values: Vec<f64> = o
        .iter()
        .map(|(_, v)| match v {
            Value::Number(n) => *n,
            _ => f64::NAN,
        })
        .collect();
    assert_eq!(values, [1.0; 5]);
}

#[test]
fn object_index_keys_are_canonical_only() {
    let o = obj(&[
        ("01", 1.0),
        ("x", 1.0),
        ("0", 1.0),
        ("-1", 1.0),
        ("4294967294", 1.0),
        ("10", 1.0),
        ("9", 1.0),
    ]);
    assert_eq!(keys(&o), ["0", "9", "10", "4294967294", "01", "x", "-1"]);
}

#[test]
fn object_replacing_a_key_keeps_its_position() {
    let mut o = obj(&[("b", 1.0), ("a", 1.0), ("3", 1.0), ("1", 1.0)]);
    o.insert("a".to_string(), Value::Number(2.0));
    o.insert("3".to_string(), Value::Number(2.0));
    assert_eq!(keys(&o), ["1", "3", "b", "a"]);
    assert_eq!(o.get("a"), Some(&Value::Number(2.0)));
    assert_eq!(o.get("3"), Some(&Value::Number(2.0)));
    assert_eq!(o.len(), 4);
}

#[test]
fn object_remove_contains_and_len() {
    let mut o = obj(&[("b", 1.0), ("2", 1.0), ("a", 1.0)]);
    assert!(o.contains_key("2"));
    assert_eq!(o.remove("2"), Some(Value::Number(1.0)));
    assert!(!o.contains_key("2"));
    assert_eq!(o.remove("2"), None);
    assert_eq!(o.remove("b"), Some(Value::Number(1.0)));
    assert_eq!(keys(&o), ["a"]);
    assert_eq!(o.len(), 1);
    assert!(!o.is_empty());
    assert!(Object::new().is_empty());
}

#[test]
fn object_equality_follows_order_and_values() {
    assert_eq!(
        obj(&[("a", 1.0), ("b", 2.0)]),
        obj(&[("a", 1.0), ("b", 2.0)])
    );
    assert_ne!(
        obj(&[("a", 1.0), ("b", 2.0)]),
        obj(&[("b", 2.0), ("a", 1.0)])
    );
}

#[test]
fn problem_codes_have_dotted_names() {
    assert_eq!(ProblemCode::FileHardLinked.as_str(), "file.hard-linked");
    assert_eq!(
        ProblemCode::FileUnportableName.as_str(),
        "file.unportable-name"
    );
    assert_eq!(ProblemCode::SettingsMissing.as_str(), "settings.missing");
    assert_eq!(
        ProblemCode::FieldRequiredMissing.as_str(),
        "field.required-missing"
    );
    assert_eq!(Severity::Warning.as_str(), "warning");
    let problem = Problem {
        path: "a.md".into(),
        code: ProblemCode::IdMissing,
        severity: Severity::Error,
        message: "m".into(),
        start_offset: Some(3),
        data: Some(Value::Null),
    };
    assert_eq!(problem.code.as_str(), "id.missing");
}

#[test]
fn markdown_and_block_types_can_be_built() {
    let link = RawLink {
        kind: LinkKind::Wikilink,
        raw: "[[Saltmarsh]]".into(),
        target: "Saltmarsh".into(),
        heading: None,
        block_id: None,
        label: None,
        start: 0,
        start16: 0,
    };
    let facts = BodyFacts {
        links: vec![link.clone()],
        tags: vec!["port".into()],
        text: vec![TextRun {
            start: 0,
            start16: 0,
            value: "x".into(),
        }],
        headings: vec![Heading {
            depth: 1,
            text: "h".into(),
            start: 0,
            start16: 0,
        }],
    };
    assert_eq!(facts.links[0].kind.as_str(), "wikilink");
    assert_eq!(LinkKind::Embed.as_str(), "embed");
    assert_eq!(LinkKind::Mdlink.as_str(), "mdlink");
    let block = BlockRange {
        block_idx: 0,
        start: 0,
        end: 4,
        kind: BlockKind::ThematicBreak,
    };
    assert_eq!(block.kind.as_str(), "thematicBreak");
    assert_eq!(BlockKind::FootnoteDefinition.as_str(), "footnoteDefinition");
    assert_eq!(BlockKind::Raw.as_str(), "raw");
}

#[test]
fn frontmatter_types_can_be_built() {
    let split = FrontmatterSplit {
        bom: false,
        eol: Eol::CrLf,
        data: None,
        error: Some(FrontmatterError {
            message: "m".into(),
            line: 1,
            column: 2,
        }),
        frontmatter_end: 0,
        frontmatter_end16: 0,
        body: "text",
        body_start: 0,
        body_start16: 0,
    };
    assert_eq!(split.eol, Eol::CrLf);
    assert_ne!(Eol::Lf, Eol::CrLf);
}

#[test]
fn visibility_types_can_be_built() {
    let audience = Audience::from_ids(["p2", "p1", "p2"]);
    assert_eq!(audience.len(), 2);
    assert!(audience.contains("p1"));
    assert!(!audience.is_empty());
    assert!(Audience::empty().is_empty());
    assert_eq!(audience.iter().cloned().collect::<Vec<_>>(), ["p2", "p1"]);
    let mut registry = ViewerRegistry {
        players: IndexSet::new(),
        groups: IndexMap::new(),
    };
    registry.players.insert("p1".into());
    registry
        .groups
        .insert("g1".into(), IndexSet::from(["p1".to_string()]));
    let viewers = [
        Viewer::Everyone,
        Viewer::Player("p1".into()),
        Viewer::Group("g1".into()),
    ];
    assert_eq!(viewers.len(), 3);
    let problem = VisibilityProblem {
        code: ProblemCode::VisibilityUnknownId,
        message: "m".into(),
    };
    assert_eq!(problem.code, ProblemCode::VisibilityUnknownId);
    let region = Region {
        ord: 0,
        start: 0,
        end: 1,
        start16: 0,
        end16: 1,
        audience,
        is_marker: false,
    };
    assert_eq!(region.end, 1);
    let rp = RegionProblem {
        code: ProblemCode::VisibilityUnclosedMarker,
        severity: Severity::Error,
        message: "m".into(),
        start: 0,
        start16: 0,
    };
    assert_eq!(rp.severity, Severity::Error);
}

fn settings() -> WorldSettings {
    WorldSettings {
        format: 1.0,
        name: "The Shattered Coast".into(),
        language: "en".into(),
        modules: Object::new(),
        players: vec![Player {
            id: "p1".into(),
            name: "Mara".into(),
        }],
        groups: vec![Group {
            id: "g1".into(),
            name: "Crew".into(),
            members: vec!["p1".into()],
        }],
        auto_assign: AutoAssign::Ask,
        ignore: vec!["drafts/**".into()],
        export: ExportSettings {
            targets: vec![ExportTarget {
                id: "t".into(),
                viewer: "everyone".into(),
                out: "site".into(),
                allow_user_import: false,
            }],
            site_title: Some("Coast".into()),
            custom_css: None,
        },
        passthrough_keys: Vec::new(),
    }
}

#[test]
fn world_types_can_be_built() {
    let s = settings();
    assert_eq!(s.players.len(), 1);
    assert_ne!(AutoAssign::Always, AutoAssign::Never);
    for kind in [
        PathKind::Settings,
        PathKind::Template,
        PathKind::Markdown,
        PathKind::Asset,
        PathKind::Other,
        PathKind::Ignored,
    ] {
        assert!(!kind.as_str().is_empty());
    }
    assert_eq!(PathKind::Markdown.as_str(), "markdown");
    assert_ne!(SyncConflict::Dropbox, SyncConflict::Syncthing);
    assert_ne!(SyncConflict::Generic, SyncConflict::Dropbox);
}

fn field() -> FieldDef {
    FieldDef {
        key: "ruler".into(),
        kind: FieldKind::Entry,
        label: "Ruler".into(),
        help: None,
        default: None,
        required: false,
        visibility: Value::String("dm".into()),
        multiline: None,
        max_length: Some(10.0),
        targets: Some(vec!["person".into()]),
        relation: Some(Relation {
            label: "rules".into(),
            inverse: "ruled by".into(),
        }),
        options: None,
        min: None,
        max: None,
        integer: None,
        of: Some(Box::new(InnerFieldDef {
            kind: FieldKind::Text,
            help: None,
            default: None,
            multiline: None,
            max_length: None,
            targets: None,
            options: None,
            min: None,
            max: None,
            integer: None,
            of: None,
        })),
    }
}

fn template() -> Template {
    Template {
        id: "place".into(),
        name: "Place".into(),
        version: 1.0,
        folder: None,
        icon: None,
        portrait: None,
        name_from: Vec::new(),
        fields: vec![field()],
        groups: vec![FieldGroup {
            label: "Main".into(),
            fields: vec!["ruler".into()],
        }],
        body: None,
        migrations: Vec::new(),
    }
}

#[test]
fn template_and_link_types_can_be_built() {
    let t = template();
    assert_eq!(t.fields[0].kind, FieldKind::Entry);
    for kind in [
        FieldKind::Text,
        FieldKind::Enum,
        FieldKind::Number,
        FieldKind::Date,
        FieldKind::Image,
        FieldKind::List,
    ] {
        assert_ne!(kind, FieldKind::Entry);
    }
    let r = RelationRef {
        field: "ruler".into(),
        dst_id: "01".into(),
        label: "l".into(),
        inverse_label: "i".into(),
        ord: 0,
    };
    assert_eq!(r.ord, 0);
    let check = FieldCheck {
        values: Object::new(),
        mismatched: Vec::new(),
        missing_required: Vec::new(),
        unknown_keys: Vec::new(),
    };
    assert!(check.values.is_empty());
    let entry = CatalogEntry {
        id: "01".into(),
        path: "a.md".into(),
        title: "A".into(),
        aliases: Vec::new(),
    };
    assert_eq!(entry.path, "a.md");
    let resolutions = [
        Resolution::Resolved { id: "01".into() },
        Resolution::ResolvedAsset {
            path: "a.png".into(),
        },
        Resolution::Unresolved,
        Resolution::Ambiguous {
            candidates: vec!["01".into()],
        },
    ];
    assert_eq!(resolutions.len(), 4);
}

fn file_meta() -> FileMeta {
    FileMeta {
        path: "a.md".into(),
        size: 1,
        mtime_ms: 2,
        sha256: "00".into(),
    }
}

fn facts() -> EntryFacts {
    EntryFacts {
        file: file_meta(),
        id: "01".into(),
        has_id: true,
        title: "A".into(),
        template: Some("place".into()),
        template_version: Some(1.0),
        is_generator: false,
        generator_key: None,
        audience: Audience::empty(),
        fields: Object::new(),
        aliases: Vec::new(),
        tags: Vec::new(),
        source: None,
        generators: Vec::new(),
        body_start: 0,
        body_start16: 0,
        body_sha256: "00".into(),
        regions: Vec::new(),
        links: Vec::new(),
        relations: Vec::new(),
        fts: vec![FtsRow {
            part: "body".into(),
            block_ord: Some(0),
            title: String::new(),
            aliases: String::new(),
            body: "b".into(),
            fields: String::new(),
        }],
        invalid_yaml: false,
        problems: Vec::new(),
    }
}

#[test]
fn entry_and_scan_types_can_be_built() {
    let f = facts();
    assert_eq!(f.fts[0].block_ord, Some(0));
    let link = RawLink {
        kind: LinkKind::Mdlink,
        raw: "r".into(),
        target: "t".into(),
        heading: Some("h".into()),
        block_id: Some("b".into()),
        label: Some("l".into()),
        start: 1,
        start16: 1,
    };
    let el = EntryLink {
        link,
        region_ord: 0,
    };
    assert_eq!(el.region_ord, 0);

    let settings = settings();
    let registry = ViewerRegistry::default();
    let templates: IndexMap<String, Template> = IndexMap::from([("place".to_string(), template())]);
    let invalid: IndexSet<String> = IndexSet::new();
    let ctx = EntryContext {
        settings: &settings,
        registry: &registry,
        templates: &templates,
        invalid_templates: &invalid,
    };
    assert_eq!(ctx.templates.len(), 1);

    let scan = WorldScan {
        settings: settings.clone(),
        registry: registry.clone(),
        templates: templates.clone(),
        entries: vec![f.clone()],
        quarantined: vec![Quarantined {
            facts: f.clone(),
            canonical_path: "b.md".into(),
        }],
        generators: Vec::new(),
        assets: vec![file_meta()],
        files: vec![ScannedFile {
            meta: file_meta(),
            kind: PathKind::Markdown,
        }],
        problems: Vec::new(),
    };
    assert_eq!(scan.quarantined[0].canonical_path, "b.md");
}

#[test]
fn sync_report_types_can_be_built() {
    use purana_core::index::world_index::{Renamed, SyncReport};
    let report = SyncReport {
        rebuilt: false,
        added: vec!["a.md".into()],
        changed: Vec::new(),
        removed: Vec::new(),
        renamed: vec![Renamed {
            from: "a.md".into(),
            to: "b.md".into(),
            id: "01".into(),
        }],
        problem_count: 0,
    };
    assert_eq!(report.renamed[0].to, "b.md");
}

#[test]
fn fixture_helpers_resolve_under_fixtures_parity() {
    let path = fixtures::fixture_path("x/y.json");
    assert!(
        path.ends_with("fixtures/parity/x/y.json"),
        "{}",
        path.display()
    );
    assert!(fixtures::fixture_path("").starts_with(env!("CARGO_MANIFEST_DIR")));
}
