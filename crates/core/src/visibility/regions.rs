// SPDX-License-Identifier: AGPL-3.0-or-later
//! Visibility regions of a body.

use super::audience::{Audience, ViewerRegistry, normalise_visibility};
use crate::json_text::Value;
use crate::problems::{ProblemCode, Severity};
use crate::text::{JS_SPACE_CLASS, Utf16Index};
use regex::Regex;
use std::sync::LazyLock;

/// Offsets are into the body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Region {
    pub ord: u32,
    pub start: usize,
    pub end: usize,
    pub start16: u32,
    pub end16: u32,
    pub audience: Audience,
    pub is_marker: bool,
}

/// Offsets are into the body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegionProblem {
    pub code: ProblemCode,
    pub severity: Severity,
    pub message: String,
    pub start: usize,
    pub start16: u32,
}

/// Every `\s` is `JS_SPACE_CLASS`; the `i` flag of the TypeScript regex applies to ASCII literals
/// only, so it becomes ASCII-only folding (`(?i-u:...)`).
fn build(pattern: &str) -> Option<Regex> {
    let pattern = pattern.replace("\\s", JS_SPACE_CLASS);
    // The patterns are constants covered by the tests. If one failed to compile, `CANDIDATE`
    // would match every line and the others nothing, so every line would fail closed.
    Regex::new(&pattern).ok()
}

static CANDIDATE: LazyLock<Option<Regex>> = LazyLock::new(|| build(r"%%\s*/?\s*(?i-u:purana):"));
static OPEN: LazyLock<Option<Regex>> = LazyLock::new(|| {
    build(r"^\s*%%\s*purana:visible\s+([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*%%\s*$")
});
static CLOSE: LazyLock<Option<Regex>> =
    LazyLock::new(|| build(r"^\s*%%\s*/purana:visible\s*%%\s*$"));
static VISIBLE: LazyLock<Option<Regex>> = LazyLock::new(|| build(r"(?i-u:visible)"));
static COMMA: LazyLock<Option<Regex>> = LazyLock::new(|| build(r"\s*,\s*"));

fn split_ids(list: &str) -> Vec<&str> {
    match COMMA.as_ref() {
        Some(r) => r.split(list).collect(),
        None => vec![list],
    }
}

struct OpenBlock {
    audience: Audience,
    start: usize,
}

struct Parser<'a> {
    body: &'a str,
    index: Utf16Index,
    regions: Vec<Region>,
    problems: Vec<RegionProblem>,
}

impl Parser<'_> {
    fn add(&mut self, start: usize, end: usize, audience: Audience, is_marker: bool) {
        if end > start {
            self.regions.push(Region {
                ord: self.regions.len() as u32,
                start,
                end,
                start16: self.index.to_utf16(start),
                end16: self.index.to_utf16(end),
                audience,
                is_marker,
            });
        }
    }

    fn problem(&mut self, code: ProblemCode, severity: Severity, message: &str, start: usize) {
        self.problems.push(RegionProblem {
            code,
            severity,
            message: message.to_string(),
            start,
            start16: self.index.to_utf16(start),
        });
    }

    /// Fail closed from the marker line at `ls` to the end of the body.
    fn fail_from(
        &mut self,
        pos: usize,
        ls: usize,
        current: &Audience,
        code: ProblemCode,
        msg: &str,
    ) {
        self.add(pos, ls, current.clone(), false);
        self.add(ls, self.body.len(), Audience::empty(), false);
        self.problem(code, Severity::Error, msg, ls);
    }
}

/// Splits a body into contiguous audience regions. Every malformed, unclosed or unmatched marker
/// fails closed: everything from it to the end is DM-only. Markers apply on every line, including
/// inside fenced code (spec 9.4). Offsets are body-relative; a line ends at `\r\n`, `\n` or a lone
/// `\r`, and the terminator belongs to the line.
pub fn parse_visibility_regions(
    body: &str,
    entry: &Audience,
    reg: &ViewerRegistry,
) -> (Vec<Region>, Vec<RegionProblem>) {
    let mut p = Parser {
        body,
        index: Utf16Index::new(body),
        regions: Vec::new(),
        problems: Vec::new(),
    };
    let bytes = body.as_bytes();
    let mut stack: Vec<OpenBlock> = Vec::new();
    let mut pos = 0; // start of the pending content region
    let mut ls = 0;
    while ls < bytes.len() {
        let mut te = ls;
        while te < bytes.len() && bytes[te] != b'\n' && bytes[te] != b'\r' {
            te += 1;
        }
        let le = if bytes.get(te) == Some(&b'\r') && bytes.get(te + 1) == Some(&b'\n') {
            te + 2
        } else {
            (te + 1).min(bytes.len())
        };
        let text = &body[ls..te];

        if CANDIDATE.as_ref().is_none_or(|r| r.is_match(text)) {
            let current = stack.last().map_or(entry, |b| &b.audience).clone();
            if let Some(open) = OPEN.as_ref().and_then(|r| r.captures(text)) {
                let ids = split_ids(open.get(1).map_or("", |m| m.as_str()));
                let special = ids.len() == 1 && (ids[0] == "dm" || ids[0] == "everyone");
                if !special && ids.iter().any(|id| *id == "dm" || *id == "everyone") {
                    p.fail_from(
                        pos,
                        ls,
                        &current,
                        ProblemCode::VisibilityMalformedMarker,
                        "Visibility marker value cannot combine \"dm\"/\"everyone\" with ids.",
                    );
                    return (p.regions, p.problems);
                }
                let raw = if special {
                    Value::String(ids[0].to_string())
                } else {
                    Value::Array(
                        ids.iter()
                            .map(|id| Value::String((*id).to_string()))
                            .collect(),
                    )
                };
                let (audience, problem) = normalise_visibility(Some(&raw), reg);
                if let Some(problem) = problem {
                    p.problem(
                        ProblemCode::VisibilityUnknownId,
                        Severity::Error,
                        &problem.message,
                        ls,
                    );
                }
                p.add(pos, ls, current.clone(), false);
                p.add(ls, le, Audience::empty(), true);
                stack.push(OpenBlock {
                    audience: current.intersect(&audience),
                    start: ls,
                });
                pos = le;
            } else if CLOSE.as_ref().is_some_and(|r| r.is_match(text)) {
                if stack.is_empty() {
                    p.fail_from(
                        pos,
                        ls,
                        &current,
                        ProblemCode::VisibilityUnmatchedClose,
                        "Closing visibility marker without a matching open.",
                    );
                    return (p.regions, p.problems);
                }
                p.add(pos, ls, current, false);
                p.add(ls, le, Audience::empty(), true);
                stack.pop();
                pos = le;
            } else {
                p.fail_from(
                    pos,
                    ls,
                    &current,
                    ProblemCode::VisibilityMalformedMarker,
                    "Malformed visibility marker; the rest of the entry is DM-only.",
                );
                return (p.regions, p.problems);
            }
        } else if text.contains("%%") && VISIBLE.as_ref().is_some_and(|r| r.is_match(text)) {
            p.problem(
                ProblemCode::VisibilityPossibleTypo,
                Severity::Warning,
                "Comment mentions \"visible\" but is not a purana:visible marker.",
                ls,
            );
        }
        ls = le;
    }

    if let Some(first) = stack.first().map(|b| b.start) {
        while p.regions.last().is_some_and(|r| r.start >= first) {
            p.regions.pop();
        }
        p.add(first, body.len(), Audience::empty(), false);
        for b in &stack {
            p.problem(
                ProblemCode::VisibilityUnclosedMarker,
                Severity::Error,
                "Visibility block is never closed; the rest of the entry is DM-only.",
                b.start,
            );
        }
        return (p.regions, p.problems);
    }
    let current = entry.clone();
    p.add(pos, body.len(), current, false);
    (p.regions, p.problems)
}
