// SPDX-License-Identifier: AGPL-3.0-or-later
//! Link resolution. Translated from packages/core/test/resolve.test.ts.

use purana_core::links::resolve::{
    CatalogEntry, LinkCatalog, Resolution, build_link_catalog, link_keys, link_target_key,
    normalise_key, path_suffix_keys, resolve_link,
};
use purana_core::markdown::parse::LinkKind;

fn entry(id: &str, path: &str, title: &str, aliases: &[&str]) -> CatalogEntry {
    CatalogEntry {
        id: id.to_string(),
        path: path.to_string(),
        title: title.to_string(),
        aliases: aliases.iter().map(|a| a.to_string()).collect(),
    }
}

fn assets(list: &[&str]) -> Vec<String> {
    list.iter().map(|a| a.to_string()).collect()
}

fn resolved(id: &str) -> Resolution {
    Resolution::Resolved { id: id.to_string() }
}

fn asset(path: &str) -> Resolution {
    Resolution::ResolvedAsset {
        path: path.to_string(),
    }
}

fn ambiguous(ids: &[&str]) -> Resolution {
    Resolution::Ambiguous {
        candidates: ids.iter().map(|i| i.to_string()).collect(),
    }
}

fn wl(target: &str, from: &str, cat: &LinkCatalog) -> Resolution {
    resolve_link(LinkKind::Wikilink, target, from, cat)
}

fn md(target: &str, from: &str, cat: &LinkCatalog) -> Resolution {
    resolve_link(LinkKind::Mdlink, target, from, cat)
}

fn embed(target: &str, from: &str, cat: &LinkCatalog) -> Resolution {
    resolve_link(LinkKind::Embed, target, from, cat)
}

/// NFD form of "Cafe" with an acute accent, written with escapes.
const CAFE_NFD: &str = "Cafe\u{301}";
const CAFE_NFC: &str = "Caf\u{e9}";

fn main_cat() -> LinkCatalog {
    build_link_catalog(
        &[
            entry("M", "People/Maren Vos.md", "Maren Vos", &["The Salt Widow"]),
            entry("S1", "Places/Saltmere.md", "Saltmere", &[]),
            entry("S2", "Old/Saltmere.md", "Saltmere", &[]),
            entry("C", &format!("Places/{CAFE_NFD}.md"), CAFE_NFD, &[]),
            entry("T", "Index.md", "Index", &[]),
        ],
        &assets(&[
            "assets/maren-vos.webp",
            "assets/a/dup.png",
            "assets/b/dup.png",
            "docs/Sheet.PDF",
        ]),
    )
}

// TS: packages/core/test/resolve.test.ts "resolveLink title, case-insensitive"
#[test]
fn title_case_insensitive() {
    assert_eq!(wl("maren vos", "x.md", &main_cat()), resolved("M"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink alias"
#[test]
fn alias() {
    assert_eq!(wl("the salt widow", "x.md", &main_cat()), resolved("M"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink ambiguous title"
#[test]
fn ambiguous_title() {
    assert_eq!(
        wl("Saltmere", "x.md", &main_cat()),
        ambiguous(&["S1", "S2"])
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink path disambiguates"
#[test]
fn path_disambiguates() {
    assert_eq!(wl("Places/Saltmere", "x.md", &main_cat()), resolved("S1"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink relative md link"
#[test]
fn relative_md_link() {
    assert_eq!(
        md("../Places/Saltmere.md", "People/Maren Vos.md", &main_cat()),
        resolved("S1")
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink NFC link finds NFD file"
#[test]
fn nfc_link_finds_nfd_file() {
    assert_eq!(wl(CAFE_NFC, "x.md", &main_cat()), resolved("C"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink asset embed by filename"
#[test]
fn asset_embed_by_filename() {
    assert_eq!(
        embed("maren-vos.webp", "x.md", &main_cat()),
        asset("assets/maren-vos.webp")
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink unresolved"
#[test]
fn unresolved() {
    assert_eq!(wl("Nowhere", "x.md", &main_cat()), Resolution::Unresolved);
}

// TS: packages/core/test/resolve.test.ts "resolveLink strips .md (any case) from wikilink target"
#[test]
fn strips_md_any_case_from_wikilink_target() {
    assert_eq!(wl("Maren Vos.MD", "x.md", &main_cat()), resolved("M"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink non-md extension on a wikilink is an asset lookup"
#[test]
fn non_md_extension_on_a_wikilink_is_an_asset_lookup() {
    let cat = main_cat();
    assert_eq!(
        wl("assets/maren-vos.webp", "x.md", &cat),
        asset("assets/maren-vos.webp")
    );
    assert_eq!(wl("sheet.pdf", "x.md", &cat), asset("docs/Sheet.PDF"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink ambiguous asset filename lists sorted asset paths"
#[test]
fn ambiguous_asset_filename_lists_sorted_asset_paths() {
    assert_eq!(
        embed("dup.png", "x.md", &main_cat()),
        ambiguous(&["assets/a/dup.png", "assets/b/dup.png"])
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink missing asset is unresolved"
#[test]
fn missing_asset_is_unresolved() {
    assert_eq!(
        embed("nope.png", "x.md", &main_cat()),
        Resolution::Unresolved
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink partial path matches by suffix"
#[test]
fn partial_path_matches_by_suffix() {
    assert_eq!(wl("People/Maren Vos", "x.md", &main_cat()), resolved("M"));
    let c2 = build_link_catalog(&[entry("D", "World/Places/Deep.md", "Other", &[])], &[]);
    assert_eq!(wl("Places/Deep", "x.md", &c2), resolved("D"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink full path beats suffix match"
#[test]
fn full_path_beats_suffix_match() {
    let c2 = build_link_catalog(
        &[
            entry("A", "Places/Deep.md", "a", &[]),
            entry("B", "World/Places/Deep.md", "b", &[]),
        ],
        &[],
    );
    assert_eq!(wl("Places/Deep", "x.md", &c2), resolved("A"));
}

// TS: packages/core/test/resolve.test.ts "resolveLink suffix match can be ambiguous"
#[test]
fn suffix_match_can_be_ambiguous() {
    let c2 = build_link_catalog(
        &[
            entry("A", "X/Places/Deep.md", "a", &[]),
            entry("B", "Y/Places/Deep.md", "b", &[]),
        ],
        &[],
    );
    assert_eq!(wl("Places/Deep", "x.md", &c2), ambiguous(&["A", "B"]));
}

// TS: packages/core/test/resolve.test.ts "resolveLink mdlink escaping the world root is unresolved"
#[test]
fn mdlink_escaping_the_world_root_is_unresolved() {
    assert_eq!(
        md("../../Index.md", "People/a.md", &main_cat()),
        Resolution::Unresolved
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink mdlink handles ./ and has no title fallback"
#[test]
fn mdlink_handles_dot_slash_and_has_no_title_fallback() {
    let cat = main_cat();
    assert_eq!(md("./Index.md", "a.md", &cat), resolved("T"));
    assert_eq!(md("Saltmere.md", "Places/a.md", &cat), resolved("S1"));
    assert_eq!(
        md("The Salt Widow.md", "a.md", &cat),
        Resolution::Unresolved
    );
}

// TS: packages/core/test/resolve.test.ts "resolveLink empty wikilink target resolves to the current entry"
#[test]
fn empty_wikilink_target_resolves_to_the_current_entry() {
    let cat = main_cat();
    assert_eq!(wl("", "Index.md", &cat), resolved("T"));
    assert_eq!(wl("", "missing.md", &cat), Resolution::Unresolved);
}

// TS: packages/core/test/resolve.test.ts "resolveLink duplicate catalog entries for one id do not count twice"
#[test]
fn duplicate_catalog_entries_for_one_id_do_not_count_twice() {
    let e = entry("Z", "Z.md", "Zed", &["Zed"]);
    let c2 = build_link_catalog(&[e.clone(), e], &[]);
    assert_eq!(wl("zed", "x.md", &c2), resolved("Z"));
}

fn round1_cat() -> LinkCatalog {
    build_link_catalog(
        &[
            entry("W", "Who/Dr.Who.md", "Dr.Who", &["Mk.II"]),
            entry("N", "Notes v1.2.md", "Notes v1.2", &[]),
            entry("M", "People/Maren Vos.md", "Maren Vos", &[]),
        ],
        &assets(&["assets/maren-vos.webp"]),
    )
}

// TS: packages/core/test/resolve.test.ts "fix round 1 dotted titles resolve"
#[test]
fn dotted_titles_resolve() {
    let c = round1_cat();
    assert_eq!(wl("Dr.Who", "x.md", &c), resolved("W"));
    assert_eq!(wl("Notes v1.2", "x.md", &c), resolved("N"));
    assert_eq!(wl("Who/Dr.Who", "x.md", &c), resolved("W"));
    assert_eq!(embed("Dr.Who", "x.md", &c), resolved("W"));
}

// TS: packages/core/test/resolve.test.ts "fix round 1 dotted alias resolves"
#[test]
fn dotted_alias_resolves() {
    assert_eq!(wl("mk.ii", "x.md", &round1_cat()), resolved("W"));
}

// TS: packages/core/test/resolve.test.ts "fix round 1 asset embed still wins"
#[test]
fn asset_embed_still_wins() {
    assert_eq!(
        embed("maren-vos.webp", "x.md", &round1_cat()),
        asset("assets/maren-vos.webp")
    );
}

// TS: packages/core/test/resolve.test.ts "fix round 1 matching neither is unresolved"
#[test]
fn matching_neither_is_unresolved() {
    assert_eq!(wl("Nope.v2", "x.md", &round1_cat()), Resolution::Unresolved);
}

// TS: packages/core/test/resolve.test.ts "fix round 1 mdlink does not suffix-match"
#[test]
fn mdlink_does_not_suffix_match() {
    assert_eq!(
        md("Maren Vos.md", "index.md", &round1_cat()),
        Resolution::Unresolved
    );
}

// TS: packages/core/test/resolve.test.ts "fix round 1 root-relative mdlink resolves from any folder"
#[test]
fn root_relative_mdlink_resolves_from_any_folder() {
    assert_eq!(
        md("/People/Maren Vos.md", "a/b/c.md", &round1_cat()),
        resolved("M")
    );
}

// TS: packages/core/test/resolve.test.ts "linkKeys returns deduplicated normalised keys"
#[test]
fn link_keys_returns_deduplicated_normalised_keys() {
    let e = entry("a", "People/Maren.md", "Maren", &["MAREN", "The Widow"]);
    assert_eq!(link_keys(&e), ["people/maren", "maren", "the widow"]);
}

// TS: packages/core/test/resolve.test.ts "linkKeys normaliseKey is NFC + lowercase"
#[test]
fn normalise_key_is_nfc_and_lowercase() {
    assert_eq!(normalise_key(CAFE_NFD), "caf\u{e9}");
}

// Not in the TypeScript file: the candidate order is UTF-16 code unit order, which puts a
// non-BMP character before U+FF5E (UTF-8 order puts it after).
#[test]
fn ambiguous_candidates_sort_in_utf16_order() {
    let wave = "\u{1F30A}1";
    let tilde = "\u{FF5E}1";
    let cat = build_link_catalog(
        &[
            entry(tilde, "Wave/Tilde.md", "Tide", &[]),
            entry(wave, "Wave/Wave.md", "Tide", &[]),
        ],
        &[],
    );
    assert_eq!(wl("Tide", "x.md", &cat), ambiguous(&[wave, tilde]));
    let a = build_link_catalog(
        &[],
        &assets(&["assets/\u{FF5E}/dup.png", "assets/\u{1F30A}/dup.png"]),
    );
    assert_eq!(
        embed("dup.png", "x.md", &a),
        ambiguous(&["assets/\u{1F30A}/dup.png", "assets/\u{FF5E}/dup.png"])
    );
}

// Not in the TypeScript file: the last insert of an asset key wins, as Map.set.
#[test]
fn last_asset_insert_of_a_key_wins() {
    let cat = build_link_catalog(&[], &assets(&["Docs/A.PDF", "docs/a.pdf"]));
    assert_eq!(embed("docs/a.pdf", "x.md", &cat), asset("docs/a.pdf"));
}

// Not in the TypeScript file: the lookup-key helpers behind links.target_key.
#[test]
fn target_and_suffix_keys() {
    assert_eq!(
        link_target_key(LinkKind::Wikilink, "Places/Saltmere.MD", "a.md"),
        "places/saltmere"
    );
    assert_eq!(
        link_target_key(LinkKind::Mdlink, "../Index.md", "People/a.md"),
        "index"
    );
    assert_eq!(
        link_target_key(LinkKind::Mdlink, "../../Index.md", "People/a.md"),
        ""
    );
    assert_eq!(link_target_key(LinkKind::Wikilink, "", "a.md"), "");
    assert_eq!(path_suffix_keys("A/B/C.md"), ["a/b/c", "b/c", "c"]);
}
