// SPDX-License-Identifier: AGPL-3.0-or-later
//! Link resolution against the entry catalog (M1 spec section 8.3).

use crate::markdown::parse::LinkKind;
use crate::text::{fold_key, is_js_space, utf16_cmp};
use indexmap::{IndexMap, IndexSet};

/// The key links are compared by: NFC, then lowercase.
pub fn normalise_key(s: &str) -> String {
    fold_key(s)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogEntry {
    pub id: String,
    pub path: String,
    pub title: String,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    Resolved { id: String },
    ResolvedAsset { path: String },
    Unresolved,
    Ambiguous { candidates: Vec<String> },
}

/// Candidate lookup tables built once per world. Opaque: use `build_link_catalog`.
#[derive(Debug, Clone, Default)]
pub struct LinkCatalog {
    /// key (path without .md) to ids, sorted in UTF-16 order
    paths: IndexMap<String, Vec<String>>,
    titles: IndexMap<String, Vec<String>>,
    aliases: IndexMap<String, Vec<String>>,
    /// normalised asset path to original path (the last insert of a key wins)
    assets: IndexMap<String, String>,
    /// normalised entry path (with .md) to id
    by_path: IndexMap<String, String>,
}

/// `/\.md$/i` with ASCII-only case folding: the byte length of the suffix to drop, or 0.
fn md_suffix_len(s: &str) -> usize {
    let b = s.as_bytes();
    if b.len() >= 3 && b[b.len() - 3..].eq_ignore_ascii_case(b".md") {
        3
    } else {
        0
    }
}

fn strip_md(p: &str) -> &str {
    &p[..p.len() - md_suffix_len(p)]
}

fn utf16_sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort_by(|a, b| utf16_cmp(a, b));
    v
}

/// The normalised keys an entry can be linked by: path without `.md`, title, aliases; first-seen
/// order, deduplicated.
pub fn link_keys(e: &CatalogEntry) -> Vec<String> {
    let mut seen: IndexSet<String> = IndexSet::new();
    seen.insert(normalise_key(strip_md(&e.path)));
    seen.insert(normalise_key(&e.title));
    for a in &e.aliases {
        seen.insert(normalise_key(a));
    }
    seen.into_iter().collect()
}

fn add(m: &mut IndexMap<String, IndexSet<String>>, key: String, id: &str) {
    m.entry(key).or_default().insert(id.to_string());
}

fn sorted(m: IndexMap<String, IndexSet<String>>) -> IndexMap<String, Vec<String>> {
    m.into_iter()
        .map(|(k, v)| (k, utf16_sorted(v.into_iter().collect())))
        .collect()
}

pub fn build_link_catalog(entries: &[CatalogEntry], assets: &[String]) -> LinkCatalog {
    let mut paths = IndexMap::new();
    let mut titles = IndexMap::new();
    let mut aliases = IndexMap::new();
    let mut by_path = IndexMap::new();
    for e in entries {
        add(&mut paths, normalise_key(strip_md(&e.path)), &e.id);
        add(&mut titles, normalise_key(&e.title), &e.id);
        for a in &e.aliases {
            add(&mut aliases, normalise_key(a), &e.id);
        }
        by_path.insert(normalise_key(&e.path), e.id.clone());
    }
    let mut asset_map = IndexMap::new();
    for a in assets {
        asset_map.insert(normalise_key(a), a.clone());
    }
    LinkCatalog {
        paths: sorted(paths),
        titles: sorted(titles),
        aliases: sorted(aliases),
        assets: asset_map,
        by_path,
    }
}

fn decide(ids: Option<&Vec<String>>) -> Option<Resolution> {
    let ids = ids?;
    match ids.as_slice() {
        [] => None,
        [one] => Some(Resolution::Resolved { id: one.clone() }),
        many => Some(Resolution::Ambiguous {
            candidates: many.to_vec(),
        }),
    }
}

/// Full-path match first, then Obsidian-style partial path (suffix) match.
fn resolve_path(path: &str, cat: &LinkCatalog) -> Option<Resolution> {
    let key = normalise_key(path);
    if let Some(r) = decide(cat.paths.get(&key)) {
        return Some(r);
    }
    let suffix = format!("/{key}");
    let mut ids: IndexSet<String> = IndexSet::new();
    for (p, list) in &cat.paths {
        if p.ends_with(&suffix) {
            ids.extend(list.iter().cloned());
        }
    }
    decide(Some(&utf16_sorted(ids.into_iter().collect())))
}

fn base_name(s: &str) -> &str {
    &s[s.rfind('/').map_or(0, |i| i + 1)..]
}

fn resolve_asset(target: &str, cat: &LinkCatalog) -> Resolution {
    let key = normalise_key(target);
    if let Some(exact) = cat.assets.get(&key) {
        return Resolution::ResolvedAsset {
            path: exact.clone(),
        };
    }
    let name = base_name(&key);
    let hits: Vec<String> = cat
        .assets
        .iter()
        .filter(|(k, _)| base_name(k) == name)
        .map(|(_, original)| original.clone())
        .collect();
    let mut hits = utf16_sorted(hits);
    match hits.len() {
        0 => Resolution::Unresolved,
        1 => Resolution::ResolvedAsset {
            path: hits.swap_remove(0),
        },
        _ => Resolution::Ambiguous { candidates: hits },
    }
}

/// Joins `target` onto the folder of `from_path` (or the world root if it starts with `/`); None
/// if it escapes the root.
fn join_relative(from_path: &str, target: &str) -> Option<String> {
    let mut out: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        let mut v: Vec<&str> = from_path.split('/').collect();
        v.pop();
        v
    };
    for seg in target.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop()?;
            }
            _ => out.push(seg),
        }
    }
    Some(out.join("/"))
}

/// `/\.[^./\s]+$/.test(last) && !/\.md$/i.test(last)` on the last path segment.
fn has_non_md_extension(t: &str) -> bool {
    let last = base_name(t);
    if md_suffix_len(last) > 0 {
        return false;
    }
    match last.rfind('.') {
        Some(i) => {
            let ext = &last[i + 1..];
            !ext.is_empty() && !ext.chars().any(is_js_space)
        }
        None => false,
    }
}

/// Non-.md extension: asset lookup decides unless it finds nothing (the target may be a dotted
/// title).
fn asset_first(target: &str, cat: &LinkCatalog) -> Option<Resolution> {
    if !has_non_md_extension(target) {
        return None;
    }
    match resolve_asset(target, cat) {
        Resolution::Unresolved => None,
        r => Some(r),
    }
}

pub fn resolve_link(
    kind: LinkKind,
    target: &str,
    from_path: &str,
    cat: &LinkCatalog,
) -> Resolution {
    if kind == LinkKind::Mdlink {
        let Some(joined) = join_relative(from_path, target) else {
            return Resolution::Unresolved;
        };
        if let Some(asset) = asset_first(&joined, cat) {
            return asset;
        }
        // Exact relative path only: a broken relative link must not bind to another file.
        return decide(cat.paths.get(&normalise_key(strip_md(&joined))))
            .unwrap_or(Resolution::Unresolved);
    }
    if target.is_empty() {
        return match cat.by_path.get(&normalise_key(from_path)) {
            Some(id) => Resolution::Resolved { id: id.clone() },
            None => Resolution::Unresolved,
        };
    }
    if let Some(asset) = asset_first(target, cat) {
        return asset;
    }
    let name = strip_md(target);
    let key = normalise_key(name);
    if name.contains('/') {
        return resolve_path(name, cat).unwrap_or(Resolution::Unresolved);
    }
    decide(cat.paths.get(&key))
        .or_else(|| decide(cat.titles.get(&key)))
        .or_else(|| decide(cat.aliases.get(&key)))
        .unwrap_or(Resolution::Unresolved)
}

/// The normalised key a stored link is looked up by (`links.target_key`): a link's resolution can
/// only change when an entry whose `link_keys`/`path_suffix_keys` contain this key, or an asset
/// matching it by path or basename, appears, disappears or changes. Empty for links that depend
/// only on their own file (`[[#Heading]]`) or can never resolve (a relative link escaping the
/// world root).
pub fn link_target_key(kind: LinkKind, target: &str, from_path: &str) -> String {
    if kind == LinkKind::Mdlink {
        return match join_relative(from_path, target) {
            Some(joined) => normalise_key(strip_md(&joined)),
            None => String::new(),
        };
    }
    normalise_key(strip_md(target))
}

/// Every '/'-suffix of an entry's path key ('a/b/c' to 'a/b/c', 'b/c', 'c'), for partial-path
/// links.
pub fn path_suffix_keys(path: &str) -> Vec<String> {
    let key = normalise_key(strip_md(path));
    let mut out = vec![key.clone()];
    for (i, _) in key.match_indices('/') {
        out.push(key[i + 1..].to_string());
    }
    out
}
