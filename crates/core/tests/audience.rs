// SPDX-License-Identifier: AGPL-3.0-or-later
//! Translation of `packages/core/test/audience.test.ts`.

use indexmap::{IndexMap, IndexSet};
use purana_core::json_text::{Object, Value};
use purana_core::problems::ProblemCode;
use purana_core::visibility::audience::{
    Audience, Viewer, ViewerRegistry, is_visible_to, normalise_visibility, viewer_principals,
};

type Row<'a> = (&'a str, Option<Value>, Vec<&'a str>, Option<ProblemCode>);

fn set(xs: &[&str]) -> IndexSet<String> {
    xs.iter().map(|s| (*s).to_string()).collect()
}

fn reg() -> ViewerRegistry {
    let mut groups = IndexMap::new();
    groups.insert("party".to_string(), set(&["ana", "bo"]));
    groups.insert("empty".to_string(), set(&[]));
    ViewerRegistry {
        players: set(&["ana", "bo", "cy"]),
        groups,
    }
}

fn aud(xs: &[&str]) -> Audience {
    Audience::from_ids(xs.iter().copied())
}

fn s(x: &str) -> Value {
    Value::String(x.to_string())
}

fn list(xs: &[Value]) -> Value {
    Value::Array(xs.to_vec())
}

fn sorted(a: &Audience) -> Vec<String> {
    let mut v: Vec<String> = a.iter().cloned().collect();
    v.sort();
    v
}

// TS: audience.test.ts "normaliseVisibility > normaliseVisibility(%j)"
#[test]
fn normalise_visibility_table() {
    let mut obj = Object::new();
    obj.insert("a".to_string(), Value::Number(1.0));
    let unknown = Some(ProblemCode::VisibilityUnknownId);
    let malformed = Some(ProblemCode::VisibilityMalformedValue);
    let rows: Vec<Row> = vec![
        ("absent", None, vec![], None),
        ("dm", Some(s("dm")), vec![], None),
        (
            "everyone",
            Some(s("everyone")),
            vec!["ana", "bo", "cy", "public"],
            None,
        ),
        (
            "group and player",
            Some(list(&[s("party"), s("cy")])),
            vec!["ana", "bo", "cy"],
            None,
        ),
        (
            "duplicate",
            Some(list(&[s("ana"), s("ana")])),
            vec!["ana"],
            None,
        ),
        (
            "unknown id",
            Some(list(&[s("ana"), s("zed")])),
            vec![],
            unknown,
        ),
        ("empty list", Some(list(&[])), vec![], malformed),
        ("number", Some(Value::Number(42.0)), vec![], malformed),
        ("null", Some(Value::Null), vec![], malformed),
        ("bare group name", Some(s("party")), vec![], malformed),
        (
            "dm in list",
            Some(list(&[s("dm"), s("ana")])),
            vec![],
            malformed,
        ),
        (
            "everyone in list",
            Some(list(&[s("everyone")])),
            vec![],
            malformed,
        ),
        (
            "non-string entry",
            Some(list(&[s("ana"), Value::Number(5.0)])),
            vec![],
            malformed,
        ),
        ("upper case", Some(list(&[s("Ana")])), vec![], malformed),
        ("leading space", Some(list(&[s(" ana")])), vec![], malformed),
        ("object", Some(Value::Object(obj)), vec![], malformed),
    ];
    let reg = reg();
    for (name, raw, expected, code) in rows {
        let (audience, problem) = normalise_visibility(raw.as_ref(), &reg);
        assert_eq!(sorted(&audience), expected, "audience of {name}");
        assert_eq!(problem.map(|p| p.code), code, "problem of {name}");
    }
}

#[test]
fn normalise_visibility_messages_and_order() {
    let reg = reg();
    let (a, _) = normalise_visibility(Some(&s("everyone")), &reg);
    let order: Vec<&str> = a.iter().map(String::as_str).collect();
    assert_eq!(order, ["ana", "bo", "cy", "public"]);
    let raw = list(&[s("zed"), s("ana"), s("yan"), s("zed")]);
    let (_, p) = normalise_visibility(Some(&raw), &reg);
    assert_eq!(
        p.map(|p| p.message).as_deref(),
        Some("Unknown player or group id: zed, yan.")
    );
    let (_, p) = normalise_visibility(Some(&list(&[])), &reg);
    assert_eq!(
        p.map(|p| p.message).as_deref(),
        Some("Visibility list is empty.")
    );
    let (_, p) = normalise_visibility(Some(&list(&[s("everyone"), s("ana")])), &reg);
    assert_eq!(
        p.map(|p| p.message).as_deref(),
        Some("\"everyone\" cannot be combined with ids in a list.")
    );
}

// TS: audience.test.ts "audienceToJson / intersect > serialises sorted"
#[test]
fn audience_to_json_serialises_sorted() {
    assert_eq!(aud(&["bo", "ana"]).to_json(), "[\"ana\",\"bo\"]");
    assert_eq!(aud(&[]).to_json(), "[]");
    // UTF-16 order: a non-BMP character sorts before U+FF5E.
    assert_eq!(
        aud(&["\u{ff5e}", "\u{1F30A}"]).to_json(),
        "[\"\u{1F30A}\",\"\u{ff5e}\"]"
    );
    assert_eq!(
        aud(&["a\"b\\c\n\u{1}"]).to_json(),
        "[\"a\\\"b\\\\c\\n\\u0001\"]"
    );
}

// TS: audience.test.ts "audienceToJson / intersect > intersects"
#[test]
fn intersects() {
    let both = aud(&["a", "b"]).intersect(&aud(&["b", "c"]));
    assert_eq!(both.iter().cloned().collect::<Vec<_>>(), ["b"]);
    assert!(aud(&["a"]).intersect(&aud(&[])).is_empty());
    let ordered = aud(&["c", "a", "b"]).intersect(&aud(&["b", "c"]));
    assert_eq!(ordered.iter().cloned().collect::<Vec<_>>(), ["c", "b"]);
}

#[test]
fn same_as_ignores_order() {
    assert!(aud(&["a", "b"]).same_as(&aud(&["b", "a"])));
    assert!(!aud(&["a"]).same_as(&aud(&["a", "b"])));
    assert!(!aud(&["a", "b"]).same_as(&aud(&["a", "c"])));
    assert!(aud(&[]).same_as(&aud(&[])));
}

// TS: audience.test.ts "viewers > group viewers need every member"
#[test]
fn group_viewers_need_every_member() {
    let reg = reg();
    let party = viewer_principals(&Viewer::Group("party".into()), &reg).expect("party");
    assert!(is_visible_to(&aud(&["ana", "bo", "cy"]), &party));
    assert!(!is_visible_to(&aud(&["ana"]), &party));
    assert!(!is_visible_to(&aud(&["ana", "bo", "cy"]), &aud(&[])));
    assert_eq!(
        viewer_principals(&Viewer::Everyone, &reg),
        Some(aud(&["public"]))
    );
}

// TS: audience.test.ts "viewers > players, unknown viewers and empty groups"
#[test]
fn players_unknown_viewers_and_empty_groups() {
    let reg = reg();
    assert_eq!(
        viewer_principals(&Viewer::Player("ana".into()), &reg),
        Some(aud(&["ana"]))
    );
    assert_eq!(viewer_principals(&Viewer::Player("zed".into()), &reg), None);
    assert_eq!(
        viewer_principals(&Viewer::Player("party".into()), &reg),
        None
    );
    assert_eq!(viewer_principals(&Viewer::Group("nope".into()), &reg), None);
    assert_eq!(
        viewer_principals(&Viewer::Group("empty".into()), &reg),
        None
    );
}

// TS: audience.test.ts "viewers > public sees only everyone items"
#[test]
fn public_sees_only_everyone_items() {
    let public = aud(&["public"]);
    assert!(is_visible_to(&aud(&["ana", "bo", "cy", "public"]), &public));
    assert!(!is_visible_to(&aud(&["ana", "bo", "cy"]), &public));
    assert!(!is_visible_to(&aud(&[]), &public));
}
