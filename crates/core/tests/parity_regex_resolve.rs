// SPDX-License-Identifier: AGPL-3.0-or-later
#![allow(
    clippy::disallowed_methods,
    clippy::print_stderr,
    clippy::panic,
    clippy::expect_used
)]
//! Parity of the link-resolution regexes (the `.md` strip and the two extension tests) with the
//! TypeScript core. The fixture is recorded by `packages/core/test/parity/regex-resolve.test.ts`.

#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/json.rs"]
mod json;

use json::Reader;
use purana_core::links::resolve::{
    CatalogEntry, Resolution, build_link_catalog, link_keys, link_target_key, path_suffix_keys,
    resolve_link,
};
use purana_core::markdown::parse::LinkKind;

fn expected_resolution(parts: &[String]) -> Resolution {
    match parts.first().map(String::as_str) {
        Some("resolved") => Resolution::Resolved {
            id: parts[1].clone(),
        },
        Some("resolved-asset") => Resolution::ResolvedAsset {
            path: parts[1].clone(),
        },
        Some("unresolved") => Resolution::Unresolved,
        Some("ambiguous") => Resolution::Ambiguous {
            candidates: parts[1..].to_vec(),
        },
        other => panic!("unknown status {other:?}"),
    }
}

// TS: packages/core/test/parity/regex-resolve.test.ts "records and checks resolve.json"
#[test]
fn resolve_regexes_match_typescript() {
    let text = fixtures::read_fixture_text("regex/resolve.json");
    let doc = Reader {
        chars: text.chars().peekable(),
    }
    .value();

    let entries: Vec<CatalogEntry> = doc
        .get("entries")
        .arr()
        .iter()
        .map(|e| CatalogEntry {
            id: e.get("id").str().to_string(),
            path: e.get("path").str().to_string(),
            title: e.get("title").str().to_string(),
            aliases: e.get("aliases").strs(),
        })
        .collect();
    let assets = doc.get("assets").strs();
    let cat = build_link_catalog(&entries, &assets);

    for (i, e) in entries.iter().enumerate() {
        assert_eq!(
            link_keys(e),
            doc.get("link_keys").arr()[i].strs(),
            "link_keys of {}",
            e.path
        );
        assert_eq!(
            path_suffix_keys(&e.path),
            doc.get("suffix_keys").arr()[i].strs(),
            "path_suffix_keys of {}",
            e.path
        );
    }

    let cases = doc.get("cases").arr();
    assert!(cases.len() > 300, "fixture too small: {}", cases.len());
    for case in cases {
        let kind = match case.get("kind").str() {
            "wikilink" => LinkKind::Wikilink,
            "embed" => LinkKind::Embed,
            "mdlink" => LinkKind::Mdlink,
            other => panic!("unknown kind {other}"),
        };
        let target = case.get("target").str();
        let from = case.get("from").str();
        let row = format!("{kind:?} {target:?} from {from:?}");
        assert_eq!(
            link_target_key(kind, target, from),
            case.get("key").str(),
            "key of {row}"
        );
        let result = case.get("result");
        let status = result.get("status").str().to_string();
        let mut parts = vec![status.clone()];
        match status.as_str() {
            "resolved" => parts.push(result.get("id").str().to_string()),
            "resolved-asset" => parts.push(result.get("path").str().to_string()),
            "ambiguous" => parts.extend(result.get("candidates").strs()),
            _ => {}
        }
        assert_eq!(
            resolve_link(kind, target, from, &cat),
            expected_resolution(&parts),
            "resolution of {row}"
        );
    }
}
