// SPDX-License-Identifier: AGPL-3.0-or-later
//! The `purana-asset://` URI scheme: serves world images to the web view, confined like the file commands.

use std::fs;

use percent_encoding::percent_decode_str;

use crate::world::WorldScope;

pub struct Served {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

fn not_found() -> Served {
    Served { status: 404, content_type: "text/plain", body: Vec::new() }
}

fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map_or("", |(_, e)| e).to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

/// Serves the URL path (`/assets/pic.png`, percent-encoded) from the world. Every failure is an
/// empty 404 so nothing about the file system leaks. Decodes first, then confines.
pub fn serve(scope: Option<&WorldScope>, uri_path: &str) -> Served {
    let Some(scope) = scope else { return not_found() };
    let raw = uri_path.strip_prefix('/').unwrap_or(uri_path);
    let Ok(rel) = percent_decode_str(raw).decode_utf8() else { return not_found() };
    let Ok(abs) = scope.resolve(&rel) else { return not_found() };
    match fs::metadata(&abs) {
        Ok(m) if m.is_file() => match fs::read(&abs) {
            Ok(body) => Served { status: 200, content_type: content_type(&rel), body },
            Err(_) => not_found(),
        },
        _ => not_found(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn world() -> (tempfile::TempDir, WorldScope) {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir(t.path().join("assets")).unwrap();
        fs::write(t.path().join("assets/pic.png"), [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(t.path().join("assets/my pic.JPG"), [1, 2, 3]).unwrap();
        let w = WorldScope::open(t.path().to_path_buf()).unwrap();
        (t, w)
    }

    fn not_found(r: &Served) -> bool {
        r.status == 404 && r.body.is_empty()
    }

    #[test]
    fn asset_resolver_confines() {
        let (t, w) = world();
        let ok = serve(Some(&w), "/assets/pic.png");
        assert_eq!((ok.status, ok.content_type), (200, "image/png"));
        assert_eq!(ok.body, vec![0x89, b'P', b'N', b'G']);
        let spaced = serve(Some(&w), "/assets/my%20pic.JPG");
        assert_eq!((spaced.status, spaced.content_type), (200, "image/jpeg"));
        for bad in [
            "/../x", "/%2e%2e/x", "/assets/%2E%2E/%2e%2e/x", "/assets/..%2Fpic.png", "/assets/missing.png",
            "/assets", "/", "", "/assets%5Cpic.png", "/%00", "/%ff", "//etc/passwd",
        ] {
            assert!(not_found(&serve(Some(&w), bad)), "{bad}");
        }
        assert!(not_found(&serve(None, "/assets/pic.png")));
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("s.png"), "secret").unwrap();
            std::os::unix::fs::symlink(outside.path(), t.path().join("link")).unwrap();
            std::os::unix::fs::symlink(outside.path().join("s.png"), t.path().join("s.png")).unwrap();
            assert!(not_found(&serve(Some(&w), "/link/s.png")));
            assert!(not_found(&serve(Some(&w), "/s.png")));
        }
        let _ = t;
    }

    #[test]
    fn content_types_by_extension() {
        let (t, w) = world();
        for (name, ct) in [("a.svg", "image/svg+xml"), ("a.webp", "image/webp"), ("a.gif", "image/gif"), ("a.bin", "application/octet-stream")] {
            fs::write(t.path().join(name), "x").unwrap();
            assert_eq!(serve(Some(&w), &format!("/{name}")).content_type, ct, "{name}");
        }
    }
}
