// SPDX-License-Identifier: AGPL-3.0-or-later
//! Lexical path rules: no file-system access happens here (spec D-3, D-6 items 4 and 6).

use crate::error::FsError;

fn outside(rel: &str) -> FsError {
    FsError::OutsideWorld(rel.to_string())
}

/// Validates a world-relative POSIX path and returns its segments.
pub fn validate_rel(rel: &str) -> Result<Vec<&str>, FsError> {
    if rel.is_empty() {
        return Err(outside(rel));
    }
    validate_rel_allow_empty(rel)
}

/// Like `validate_rel`, but the empty string (the world root itself) gives no segments.
pub fn validate_rel_allow_empty(rel: &str) -> Result<Vec<&str>, FsError> {
    if rel.is_empty() {
        return Ok(Vec::new());
    }
    if rel.starts_with('/') || rel.contains('\\') || rel.contains('\0') {
        return Err(outside(rel));
    }
    let segments: Vec<&str> = rel.split('/').collect();
    for seg in &segments {
        if seg.is_empty() || *seg == "." || *seg == ".." {
            return Err(outside(rel));
        }
    }
    if cfg!(windows) {
        for (i, seg) in segments.iter().enumerate() {
            if i == 0 && has_drive_prefix(seg) {
                return Err(outside(rel));
            }
            // Win32 normalises a segment of only dots and spaces to ".." or to nothing.
            if seg.chars().all(|c| c == '.' || c == ' ') {
                return Err(outside(rel));
            }
            check_portable_name(seg).map_err(|_| FsError::UnportableName(rel.to_string()))?;
        }
    }
    Ok(segments)
}

fn has_drive_prefix(seg: &str) -> bool {
    let mut chars = seg.chars();
    matches!((chars.next(), chars.next()), (Some(a), Some(':')) if a.is_ascii_alphabetic())
}

// Reserved device names. Source: Microsoft, "Naming Files, Paths, and Namespaces"
// (learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file, checked 2026-12-14).
// The page's reserved list is CON, PRN, AUX, NUL, COM1 to COM9 and LPT1 to LPT9, plus the
// superscript digits 1 to 3 (U+00B9, U+00B2, U+00B3) on COM and LPT. COM0 and LPT0 are not
// in that list (COM0 appears there only as an NT-namespace device example). They are
// rejected on purpose so the check fails closed, which is stricter than spec D-6 item 4.
// CONIN$ and CONOUT$ are a conservative addition: the CreateFile documentation
// ("Consoles" section) names them as console handles.
fn is_device_stem(stem: &str) -> bool {
    let up = stem.to_uppercase();
    if matches!(
        up.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    for prefix in ["COM", "LPT"] {
        if let Some(rest) = up.strip_prefix(prefix) {
            let mut chars = rest.chars();
            if let (Some(d), None) = (chars.next(), chars.next())
                && (d.is_ascii_digit() || matches!(d, '\u{b9}' | '\u{b2}' | '\u{b3}'))
            {
                return true;
            }
        }
    }
    false
}

/// Checks one segment as a new name (D-6 item 4).
pub fn check_portable_name(segment: &str) -> Result<(), FsError> {
    let bad = || FsError::UnportableName(segment.to_string());
    if segment.is_empty() || segment.ends_with('.') || segment.ends_with(' ') {
        return Err(bad());
    }
    if segment.chars().any(|c| {
        c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\')
    }) {
        return Err(bad());
    }
    let stem = segment
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ');
    if is_device_stem(stem) {
        return Err(bad());
    }
    Ok(())
}

/// Full Unicode case folding as the file systems apply it: upper then lower.
pub(crate) fn fold(seg: &str) -> String {
    seg.chars()
        .flat_map(char::to_uppercase)
        .flat_map(char::to_lowercase)
        .collect()
}

/// Folds a segment and drops any `:` stream suffix (`::$DATA`, `:$I30:$INDEX_ALLOCATION`),
/// then trailing dots and spaces, which Win32 strips before NTFS sees the name.
fn normalise(seg: &str) -> String {
    let folded = fold(seg);
    let base = folded.split(':').next().unwrap_or("");
    base.trim_end_matches(['.', ' ']).to_string()
}

fn normalised_segments(rel: &str) -> Vec<String> {
    rel.split('/')
        .filter(|s| !s.is_empty())
        .map(normalise)
        .collect()
}

const INDEX_NAMES: [&str; 4] = [
    "index.sqlite",
    "index.sqlite-wal",
    "index.sqlite-shm",
    "index.sqlite-journal",
];

fn is_short_form(seg: &str, stem: &str, ext: Option<&str>) -> bool {
    let Some(rest) = seg.strip_prefix(stem) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix('~') else {
        return false;
    };
    let (digits, got_ext) = match rest.split_once('.') {
        Some((d, e)) => (d, Some(e)),
        None => (rest, None),
    };
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) && got_ext == ext
}

fn is_dot_purana(seg: &str) -> bool {
    seg == ".purana" || is_short_form(seg, "purana", None)
}

fn is_index_name(seg: &str) -> bool {
    INDEX_NAMES.contains(&seg) || is_short_form(seg, "index", Some("sql"))
}

/// True for the index files and everything under them, under any alias this layer knows.
/// Not matched here: hashed 8.3 short names (for example `PU1A2B~1`) and code points that
/// HFS+ (not APFS) ignores, such as U+200C and U+FEFF. The identity check on the opened
/// file (Task 9) is the backstop for those. Empty segments are dropped, so callers need not
/// run `validate_rel` first.
pub fn is_reserved_index_path(rel: &str) -> bool {
    let segs = normalised_segments(rel);
    segs.len() >= 2 && is_dot_purana(&segs[0]) && is_index_name(&segs[1])
}

/// True for a reserved index path and for `.purana`, which holds them.
pub fn is_reserved_or_prefix(rel: &str) -> bool {
    if is_reserved_index_path(rel) {
        return true;
    }
    let segs = normalised_segments(rel);
    segs.len() == 1 && is_dot_purana(&segs[0])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_rel_rejects() {
        let mut cases = vec![
            "../x",
            "/etc/passwd",
            "a/../../x",
            "a\\b",
            "",
            "a//b",
            "./a",
            "a/\0b",
        ];
        if cfg!(windows) {
            cases.extend(["C:/x", "C:x", ".. /x", "... /x", " /x"]);
        }
        for case in cases {
            let err = validate_rel(case).expect_err(case);
            assert_eq!(err.code(), "fs.outside_world", "{case:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn validate_rel_unportable_carries_full_path() {
        let err = validate_rel("People/CON.md").unwrap_err();
        assert_eq!(err.code(), "fs.unportable_name");
        assert!(err.to_string().contains("People/CON.md"), "{err}");
    }

    #[test]
    fn validate_rel_accepts() {
        let mut cases = vec![
            "People/Maren Vos.md",
            "C\u{f4}te Bris\u{e9}e/Harbour.md",
            "\u{4e16}\u{754c}/\u{1f30a}.md",
        ];
        if cfg!(unix) {
            cases.extend(["a:b.md", "C:/x", "... /x"]);
        }
        for case in cases {
            assert!(validate_rel(case).is_ok(), "{case:?}");
        }
        assert_eq!(
            validate_rel("People/Maren Vos.md").unwrap(),
            vec!["People", "Maren Vos.md"]
        );
    }

    #[test]
    fn allow_empty_gives_no_segments() {
        assert_eq!(validate_rel_allow_empty("").unwrap(), Vec::<&str>::new());
        assert!(validate_rel_allow_empty("../x").is_err());
    }

    #[test]
    fn portable_name_rejects() {
        for name in [
            "CON",
            "con.md",
            "Nul.txt",
            "COM1",
            "LPT9.x",
            "CONIN$",
            "CONOUT$",
            "COM0",
            "LPT0",
            "COM\u{b9}",
            "lpt\u{b3}.txt",
            "notes.",
            "notes ",
            "a:b",
            "a:stream",
            "x|y",
            "a\u{7}b",
        ] {
            let err = check_portable_name(name).expect_err(name);
            assert_eq!(err.code(), "fs.unportable_name", "{name:?}");
        }
    }

    #[test]
    fn portable_name_accepts() {
        for name in ["Maren Vos.md", "CONSTANT.md", "COM10.md", "Console.md"] {
            assert!(check_portable_name(name).is_ok(), "{name:?}");
        }
    }

    #[test]
    fn reserved_index_paths() {
        for rel in [
            ".purana/index.sqlite",
            ".purana/index.sqlite-wal",
            ".purana/index.sqlite-shm",
            ".purana/index.sqlite-journal",
            ".purana/index.sqlite/x",
            ".PURANA/INDEX.SQLITE",
            ".Purana/Index.sqlite-wal",
            ".purana/index.sqlite::$DATA",
            ".purana/index.sqlite::$DATA.",
            ".purana/index.sqlite::$DATA ",
            ".purana::$INDEX_ALLOCATION/index.sqlite",
            ".purana:$I30:$INDEX_ALLOCATION/index.sqlite",
            ".purana//index.sqlite",
            ".purana./index.sqlite.",
            "PURANA~1/INDEX~1.SQL",
            ".purana/index.\u{17f}qlite-wal",
            ".purana/index.\u{17f}qlite",
        ] {
            assert!(is_reserved_index_path(rel), "{rel:?}");
        }
        for rel in [
            ".purana/journal/a.json",
            ".purana/ind\u{212a}ex.sqlite",
            ".purana",
            "People/index.sqlite",
            "",
        ] {
            assert!(!is_reserved_index_path(rel), "{rel:?}");
        }
    }

    #[test]
    fn fold_folds_unicode_case() {
        assert_eq!(fold("\u{17f}"), "s");
        assert_eq!(fold("\u{212a}"), "k");
    }

    #[test]
    fn reserved_or_prefix() {
        for rel in [".purana", ".PURANA", ".purana/", ".purana/index.sqlite"] {
            assert!(is_reserved_or_prefix(rel), "{rel:?}");
        }
        for rel in [".purana/journal", ".purana2", "People"] {
            assert!(!is_reserved_or_prefix(rel), "{rel:?}");
        }
    }
}
