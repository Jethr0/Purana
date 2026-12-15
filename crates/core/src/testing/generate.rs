// SPDX-License-Identifier: AGPL-3.0-or-later
//! The world generator: a deterministic synthetic world for tests and benchmarks, byte-identical to
//! `generateWorld` in `packages/core/src/testing/index.ts` for the same options and in the same key
//! order. The random numbers are mulberry32 and every `Math.floor(rng() * n)` is computed in `f64`
//! exactly as written there.

use super::sample::sample_text;
use std::collections::HashMap;

const SYLLABLES: [&str; 16] = [
    "ba", "ke", "li", "mo", "nu", "ra", "se", "ti", "vo", "za", "du", "fe", "ga", "hi", "jo", "ku",
];
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// What to generate; `players` and `groups` are `None` for the sample world's two players and one group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GenerateOptions {
    pub seed: u32,
    pub entries: u32,
    pub players: Option<u32>,
    pub groups: Option<u32>,
}

/// mulberry32: a seeded generator of u32 values.
struct Mulberry32 {
    state: u32,
}

impl Mulberry32 {
    fn next_u32(&mut self) -> u32 {
        self.state = self.state.wrapping_add(0x6d2b_79f5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }

    /// `next() / 2 ** 32`.
    fn unit(&mut self) -> f64 {
        f64::from(self.next_u32()) / 4_294_967_296.0
    }

    /// `Math.floor(rng() * n)`.
    fn int(&mut self, n: usize) -> usize {
        // The product is below n, so the floor fits a usize.
        (self.unit() * n as f64).floor() as usize
    }

    fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        let i = self.int(xs.len());
        &xs[i]
    }
}

/// Unique pronounceable word for `n`: fixed-width base-16 syllables (at least `min_digits`), capitalised.
fn syllable_word(n: usize, min_digits: usize) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let mut rest = n;
    while parts.len() < min_digits || rest > 0 {
        parts.push(SYLLABLES[rest % 16]);
        rest /= 16;
    }
    parts.reverse();
    let word = parts.concat();
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
        None => word,
    }
}

fn crockford(index: usize) -> char {
    char::from(CROCKFORD[index])
}

/// Replaces the text from the first `viewers:\n` up to the first later line that starts with `ids:`
/// (the regex `viewers:\n[\s\S]*?(?=^ids:)` with the `m` flag; the `regex` crate has no lookahead).
fn replace_viewers(settings: &str, viewers: &str) -> String {
    let Some(start) = settings.find("viewers:\n") else {
        return settings.to_string();
    };
    let body = start + "viewers:\n".len();
    let mut pos = body;
    loop {
        let at_line_start = pos == 0 || settings.as_bytes()[pos - 1] == b'\n';
        if at_line_start && settings[pos..].starts_with("ids:") {
            return format!("{}{}{}", &settings[..start], viewers, &settings[pos..]);
        }
        match settings[pos..].find('\n') {
            Some(i) => pos += i + 1,
            None => return settings.to_string(),
        }
    }
}

fn viewers_block(players: &[String], groups: &[String]) -> String {
    let mut out = String::from("viewers:\n  players:\n");
    for p in players {
        out.push_str(&format!("    - id: {p}\n      name: Player {p}\n"));
    }
    if !groups.is_empty() {
        out.push_str("  groups:\n");
        let members = players.join(", ");
        for g in groups {
            out.push_str(&format!(
                "    - id: {g}\n      name: Group {g}\n      members: [{members}]\n"
            ));
        }
    }
    out
}

/// A file map that keeps first-insertion order and overwrites in place, as a JavaScript object does.
struct Files {
    entries: Vec<(String, String)>,
    index: HashMap<String, usize>,
}

impl Files {
    fn set(&mut self, path: String, content: String) {
        match self.index.get(&path) {
            Some(&i) => self.entries[i].1 = content,
            None => {
                self.index.insert(path.clone(), self.entries.len());
                self.entries.push((path, content));
            }
        }
    }
}

/// Deterministic synthetic world for tests and benchmarks. Reuses the sample world's settings and
/// templates; names come from neutral invented syllables. About 5 wikilinks per entry (1% unresolved,
/// 1% ambiguous via duplicate titles), relations, aliases, tags, cycling visibility, 20% nested
/// visibility blocks, 0.5% invalid YAML and 0.5% missing ids.
pub fn generate_world(opts: GenerateOptions) -> Vec<(String, String)> {
    let mut rng = Mulberry32 { state: opts.seed };
    let mut settings = sample_text("purana.yaml").unwrap_or_default().to_string();
    let mut players = vec!["ana".to_string(), "bo".to_string()];
    let mut groups = vec!["party".to_string()];
    if opts.players.is_some() || opts.groups.is_some() {
        let np = opts.players.unwrap_or(2).max(1);
        let ng = opts.groups.unwrap_or(1);
        players = (1..=np).map(|i| format!("p{i}")).collect();
        groups = (1..=ng).map(|i| format!("g{i}")).collect();
        settings = replace_viewers(&settings, &viewers_block(&players, &groups));
    }
    let mut visibilities: Vec<String> =
        vec!["dm".into(), "everyone".into(), format!("[{}]", players[0])];
    if let Some(g) = groups.first() {
        visibilities.push(format!("[{g}]"));
    }

    let n = opts.entries as usize;
    let regions: Vec<String> = (0..4.max(n.div_ceil(250)))
        .map(|i| syllable_word(i * 7 + 1, 2))
        .collect();

    // Kinds: 0 npc, 1 culture, 2 plain place/lore. Titles are unique except the deliberate twins.
    let mut kind: Vec<u8> = Vec::with_capacity(n);
    let mut title: Vec<String> = Vec::with_capacity(n);
    let mut dir: Vec<String> = Vec::with_capacity(n);
    let mut ids: Vec<String> = Vec::with_capacity(n);
    let mut cultures: Vec<usize> = Vec::new();
    let mut npcs: Vec<usize> = Vec::new();
    for i in 0..n {
        let r = rng.unit();
        let k: u8 = if r < 0.4 {
            0
        } else if r < 0.5 {
            1
        } else {
            2
        };
        kind.push(k);
        // ids.push(ulid(i))
        let mut tail = ['0'; 8];
        let mut rest = i;
        for slot in tail.iter_mut().rev() {
            *slot = crockford(rest % 32);
            rest /= 32;
        }
        let mut id = String::from("01JC9X4ZQ6");
        id.extend(tail);
        for _ in 0..8 {
            id.push(crockford(rng.int(32)));
        }
        ids.push(id);
        let given = syllable_word(rng.int(4096), 2);
        title.push(format!("{given} {}", syllable_word(i, 3)));
        let region = rng.pick(&regions).clone();
        dir.push(match k {
            0 => format!("People/{region}/{}", rng.pick(&["North", "South"])),
            1 => format!("Cultures/{region}"),
            _ => format!(
                "Places/{region}/{}",
                rng.pick(&["Coast", "Inland", "Hills"])
            ),
        });
        if k == 1 {
            cultures.push(i);
        }
        if k == 0 {
            npcs.push(i);
        }
    }
    // 1% twins: same title as the previous entry, different folder, so links to it are ambiguous.
    let mut twins: Vec<usize> = Vec::new();
    let mut i = 1;
    while i < n {
        title[i] = title[i - 1].clone();
        dir[i] = format!(
            "Twins/{}/{}",
            regions[i % regions.len()],
            if i % 2 == 0 { "East" } else { "West" }
        );
        twins.push(i);
        i += 100;
    }

    let mut files = Files {
        entries: Vec::with_capacity(n + 3),
        index: HashMap::with_capacity(n + 3),
    };
    files.set("purana.yaml".to_string(), settings);
    for p in ["templates/npc.yaml", "templates/culture.yaml"] {
        files.set(
            p.to_string(),
            sample_text(p).unwrap_or_default().to_string(),
        );
    }

    for i in 0..n {
        let roll = rng.unit();
        let invalid = roll < 0.005;
        let missing_id = !invalid && roll < 0.01;
        let mut fm: Vec<String> = Vec::new();
        if invalid {
            fm.push("id: [".to_string());
        } else if !missing_id {
            fm.push(format!("id: {}", ids[i]));
        }
        if !invalid {
            if kind[i] == 0 {
                fm.push("template: npc".to_string());
                fm.push("template_version: 2".to_string());
            } else if kind[i] == 1 {
                fm.push("template: culture".to_string());
                fm.push("template_version: 1".to_string());
            }
            fm.push(format!(
                "visibility: {}",
                visibilities[i % visibilities.len()]
            ));
            fm.push(format!("aliases: [Called {}]", syllable_word(i, 4)));
            let region_tag = rng.pick(&regions).to_lowercase();
            let topic = *rng.pick(&["trade", "war", "faith", "craft"]);
            fm.push(format!("tags: [{region_tag}, {topic}]"));
            if kind[i] == 0 {
                if !cultures.is_empty() {
                    let c = *rng.pick(&cultures);
                    fm.push(format!("culture: {}", ids[c]));
                }
                let status = *rng.pick(&["alive", "dead", "missing"]);
                fm.push(format!("status: {status}"));
                fm.push(format!("age: {}", rng.int(90)));
                let first = *rng.pick(&npcs);
                let second = *rng.pick(&npcs);
                let mut allies: Vec<usize> = Vec::new();
                for j in [first, second] {
                    if j != i && !allies.contains(&j) {
                        allies.push(j);
                    }
                }
                if !allies.is_empty() {
                    let list: Vec<&str> = allies.iter().map(|&j| ids[j].as_str()).collect();
                    fm.push(format!("allies: [{}]", list.join(", ")));
                }
            }
        }

        let mut links: Vec<String> = Vec::with_capacity(5);
        for _ in 0..5 {
            let r = rng.unit();
            if r < 0.01 {
                links.push(format!("[[Nowhere {}]]", syllable_word(rng.int(4096), 2)));
            } else if r < 0.02 && !twins.is_empty() {
                let t = *rng.pick(&twins);
                links.push(format!("[[{}]]", title[t]));
            } else {
                let t = rng.int(n);
                links.push(format!("[[{}]]", title[t]));
            }
        }
        let mut body: Vec<String> = vec![
            format!("# {}", title[i]),
            String::new(),
            format!("Notes on {}. See {}.", title[i], links[..3].join(", ")),
            String::new(),
            format!("Also {}.", links[3..].join(" and ")),
        ];
        if rng.unit() < 0.2 {
            let inner = groups.first().unwrap_or(&players[0]);
            body.extend([
                String::new(),
                format!("%% purana:visible {inner} %%"),
                "A secret known to few.".to_string(),
                String::new(),
                "%% purana:visible dm %%".to_string(),
                "Known only to the narrator.".to_string(),
                "%% /purana:visible %%".to_string(),
                String::new(),
                "%% /purana:visible %%".to_string(),
            ]);
        }
        files.set(
            format!("{}/{}.md", dir[i], title[i]),
            format!("---\n{}\n---\n\n{}\n", fm.join("\n"), body.join("\n")),
        );
    }
    files.entries
}
