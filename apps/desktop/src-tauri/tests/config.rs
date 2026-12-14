// SPDX-License-Identifier: AGPL-3.0-or-later
//! Capability and CSP config test (spec D-12 item 4, D-2). Each rule is a function over parsed
//! data, so the negative controls can run it on deliberately bad input.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
// Tests read their own crate files directly (spec D-12 item 2 allows test code under tests/).
#![allow(clippy::disallowed_methods)]

use serde_json::Value;
use std::fs;
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read(rel: &str) -> String {
    fs::read_to_string(root().join(rel)).unwrap()
}

fn json(rel: &str) -> Value {
    serde_json::from_str(&read(rel)).unwrap()
}

fn forbidden_prefixes() -> &'static [&'static str] {
    &[
        "fs:",
        "shell:",
        "http:",
        "sql:",
        "dialog:",
        "opener:",
        "process:",
        "updater:",
        "clipboard-manager:",
        "core:default",
    ]
}

/// `src` with `//` and `/* */` comments blanked, so commented-out code is not read.
fn strip_rust_comments(src: &str) -> String {
    let b = src.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
        } else if b[i] == b'/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i += 2;
        } else {
            let ch = src[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// The command names in `build.rs`'s `.commands(&[...])` call, ignoring commented-out code.
fn commands_in(build_rs: &str) -> Vec<String> {
    let text = strip_rust_comments(build_rs);
    let Some(start) = text.find(".commands(&[") else {
        return Vec::new();
    };
    let rest = &text[start + ".commands(&[".len()..];
    let end = rest.find("])").unwrap();
    rest[..end]
        .split('"')
        .enumerate()
        .filter(|(i, _)| i % 2 == 1)
        .map(|(_, s)| s.to_string())
        .collect()
}

fn build_rs_commands() -> Vec<String> {
    commands_in(&read("build.rs"))
}

fn permissions(cap: &Value) -> Vec<String> {
    cap["permissions"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|p| p.as_str().unwrap_or("<non-string>").to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn capability_files() -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(root().join("capabilities"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files
}

fn rule_permissions_are_own_or_event(cap: &Value, commands: &[String]) -> Result<(), String> {
    for p in permissions(cap) {
        let own = commands
            .iter()
            .any(|c| p == format!("allow-{}", c.replace('_', "-")));
        if !own && p != "core:event:allow-listen" && p != "core:event:allow-unlisten" {
            return Err(format!("permission not allowed: {p}"));
        }
    }
    Ok(())
}

fn rule_no_forbidden_prefix(cap: &Value) -> Result<(), String> {
    for p in permissions(cap) {
        if forbidden_prefixes().iter().any(|f| p.starts_with(f)) {
            return Err(format!("forbidden permission: {p}"));
        }
    }
    Ok(())
}

fn rule_one_window_no_remote(cap: &Value) -> Result<(), String> {
    let windows = cap["windows"].as_array().ok_or("windows is not a list")?;
    if windows.len() != 1 {
        return Err("a capability must name exactly one window".into());
    }
    let label = windows[0].as_str().ok_or("window is not a string")?;
    if label.is_empty() || label.contains(['*', '?', '[', ']', '{', '}']) {
        return Err(format!("window label is a glob: {label}"));
    }
    for key in ["webviews", "platforms", "remote"] {
        if cap.get(key).is_some() {
            return Err(format!("capability has a {key} key"));
        }
    }
    Ok(())
}

fn rule_named_capabilities(conf: &Value, existing: &[String]) -> Result<(), String> {
    let list = conf["app"]["security"]["capabilities"]
        .as_array()
        .ok_or("app.security.capabilities is missing")?;
    if list.is_empty() {
        return Err("app.security.capabilities is empty".into());
    }
    for item in list {
        let id = item
            .as_str()
            .ok_or("capability entries must be identifiers")?;
        if !existing.iter().any(|e| e == id) {
            return Err(format!("no capability file for {id}"));
        }
    }
    Ok(())
}

fn rule_global_tauri_false(conf: &Value) -> Result<(), String> {
    if conf["app"]["withGlobalTauri"] == Value::Bool(false) {
        Ok(())
    } else {
        Err("withGlobalTauri is not false".into())
    }
}

fn rule_drag_drop_disabled(conf: &Value) -> Result<(), String> {
    let windows = conf["app"]["windows"].as_array().ok_or("no windows")?;
    if windows.is_empty()
        || windows
            .iter()
            .any(|w| w["dragDropEnabled"] != Value::Bool(false))
    {
        return Err("a window has dragDropEnabled other than false".into());
    }
    Ok(())
}

/// Directives with names and sources lowercased (CSP names and keywords are case-insensitive).
fn csp_directives(csp: &str) -> Vec<(String, Vec<String>)> {
    csp.to_lowercase()
        .split(';')
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(|d| {
            let mut parts = d.split_whitespace().map(str::to_string);
            let name = parts.next().unwrap_or_default();
            (name, parts.collect())
        })
        .collect()
}

/// The policy must hold exactly the spec D-2 item 3 directives with exactly those sources: no
/// duplicate, no extra directive (`script-src-elem`, ...), no extra source (`*`, `https:`, ...).
fn rule_csp_required(csp: &str) -> Result<(), String> {
    let required: &[(&str, &[&str])] = &[
        ("default-src", &["'self'"]),
        ("script-src", &["'self'"]),
        ("style-src", &["'self'"]),
        (
            "img-src",
            &["'self'", "purana-asset:", "http://purana-asset.localhost"],
        ),
        ("connect-src", &["ipc:", "http://ipc.localhost"]),
        ("worker-src", &["'self'"]),
        ("object-src", &["'none'"]),
        ("base-uri", &["'none'"]),
        ("frame-src", &["'none'"]),
        ("form-action", &["'none'"]),
    ];
    let found = csp_directives(csp);
    for (i, (name, _)) in found.iter().enumerate() {
        if found[..i].iter().any(|(n, _)| n == name) {
            return Err(format!("duplicate CSP directive {name}"));
        }
        if !required.iter().any(|(n, _)| n == name) {
            return Err(format!("extra CSP directive {name}"));
        }
    }
    for (name, values) in required {
        let Some((_, got)) = found.iter().find(|(n, _)| n == name) else {
            return Err(format!("missing CSP directive {name}"));
        };
        let mut want: Vec<&str> = values.to_vec();
        let mut have: Vec<&str> = got.iter().map(String::as_str).collect();
        want.sort_unstable();
        have.sort_unstable();
        if want != have {
            return Err(format!(
                "CSP {name} sources are {have:?}, expected {want:?}"
            ));
        }
    }
    Ok(())
}

fn rule_csp_no_unsafe(csp: &str) -> Result<(), String> {
    let lower = csp.to_lowercase();
    if lower.contains("'unsafe-eval'") || lower.contains("'wasm-unsafe-eval'") {
        return Err("CSP has unsafe-eval".into());
    }
    for (name, values) in csp_directives(csp) {
        if (name.starts_with("script-src") || name == "default-src")
            && values.iter().any(|v| v == "'unsafe-inline'")
        {
            return Err(format!("CSP {name} has unsafe-inline"));
        }
    }
    Ok(())
}

/// `devCsp` must be absent or the same as `csp`.
fn rule_dev_csp_same(conf: &Value) -> Result<(), String> {
    match conf["app"]["security"].get("devCsp") {
        None | Some(Value::Null) => Ok(()),
        Some(dev) if dev == &conf["app"]["security"]["csp"] => Ok(()),
        Some(_) => Err("devCsp differs from csp".into()),
    }
}

/// The asset protocol must be absent or disabled.
fn rule_asset_protocol_off(conf: &Value) -> Result<(), String> {
    match conf["app"]["security"].get("assetProtocol") {
        None | Some(Value::Null) => Ok(()),
        Some(p) if p.get("enable").is_none_or(|e| e == &Value::Bool(false)) => Ok(()),
        Some(_) => Err("assetProtocol is enabled".into()),
    }
}

/// A window `url` must be absent or a relative (local) path: no scheme and no `//` host.
fn rule_window_urls_local(conf: &Value) -> Result<(), String> {
    for w in conf["app"]["windows"].as_array().ok_or("no windows")? {
        let Some(url) = w.get("url") else { continue };
        let u = url.as_str().ok_or("window url is not a string")?;
        let has_scheme = u.split('/').next().is_some_and(|first| first.contains(':'));
        if has_scheme || u.starts_with("//") || u.starts_with('\\') {
            return Err(format!("window url is not local: {u}"));
        }
    }
    Ok(())
}

fn rule_no_disable_asset_csp(conf: &Value) -> Result<(), String> {
    if conf["app"]["security"]
        .get("dangerousDisableAssetCspModification")
        .is_some()
    {
        Err("dangerousDisableAssetCspModification is set".into())
    } else {
        Ok(())
    }
}

fn rule_no_test_capability(conf: &Value, caps: &[(String, Value)]) -> Result<(), String> {
    let list = conf["app"]["security"]["capabilities"]
        .as_array()
        .ok_or("no capabilities")?;
    for item in list {
        let id = item
            .as_str()
            .ok_or("capability entries must be identifiers")?;
        if id.contains("test") {
            return Err(format!("release config enables test capability {id}"));
        }
        if let Some((_, cap)) = caps.iter().find(|(i, _)| i == id) {
            for p in permissions(cap) {
                if p.contains("test") {
                    return Err(format!(
                        "enabled capability {id} grants a test permission {p}"
                    ));
                }
            }
        }
    }
    Ok(())
}

/// The string `devtools` must not appear in any workspace Cargo.toml, in any form.
fn rule_no_devtools(cargo_toml: &str) -> Result<(), String> {
    if cargo_toml.to_lowercase().contains("devtools") {
        return Err("a Cargo.toml mentions devtools".into());
    }
    Ok(())
}

fn workspace_manifests() -> Vec<PathBuf> {
    // The repo root: this crate is apps/desktop/src-tauri.
    let ws = root().join("../../..");
    let mut files = vec![ws.join("Cargo.toml"), root().join("Cargo.toml")];
    for e in fs::read_dir(ws.join("crates")).unwrap() {
        files.push(e.unwrap().path().join("Cargo.toml"));
    }
    files
}

fn capabilities() -> Vec<(String, Value)> {
    capability_files()
        .into_iter()
        .map(|p| {
            let v: Value = serde_json::from_str(&fs::read_to_string(&p).unwrap()).unwrap();
            (v["identifier"].as_str().unwrap().to_string(), v)
        })
        .collect()
}

fn conf() -> Value {
    json("tauri.conf.json")
}

fn csp() -> String {
    conf()["app"]["security"]["csp"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn capability_permissions_are_own_commands_or_event_listen() {
    let commands = build_rs_commands();
    for (_, cap) in capabilities() {
        rule_permissions_are_own_or_event(&cap, &commands).unwrap();
    }
}

#[test]
fn no_forbidden_permission_prefix() {
    for (_, cap) in capabilities() {
        rule_no_forbidden_prefix(&cap).unwrap();
    }
}

#[test]
fn each_capability_names_exactly_one_window_and_no_remote() {
    for (_, cap) in capabilities() {
        rule_one_window_no_remote(&cap).unwrap();
    }
}

#[test]
fn conf_enables_only_named_capabilities() {
    let ids: Vec<String> = capabilities().into_iter().map(|(i, _)| i).collect();
    rule_named_capabilities(&conf(), &ids).unwrap();
}

#[test]
fn with_global_tauri_is_false() {
    rule_global_tauri_false(&conf()).unwrap();
}

#[test]
fn drag_drop_is_disabled_on_the_window() {
    rule_drag_drop_disabled(&conf()).unwrap();
}

#[test]
fn csp_has_every_required_directive() {
    rule_csp_required(&csp()).unwrap();
}

#[test]
fn csp_has_no_unsafe_eval_and_no_unsafe_inline_in_script_src() {
    rule_csp_no_unsafe(&csp()).unwrap();
}

#[test]
fn dangerous_disable_asset_csp_modification_absent() {
    rule_no_disable_asset_csp(&conf()).unwrap();
}

#[test]
fn release_config_enables_no_test_capability() {
    rule_no_test_capability(&conf(), &capabilities()).unwrap();
}

#[test]
fn devtools_is_not_mentioned_in_any_workspace_manifest() {
    for m in workspace_manifests() {
        rule_no_devtools(&fs::read_to_string(&m).unwrap()).unwrap();
    }
}

#[test]
fn dev_csp_asset_protocol_and_window_urls_are_safe() {
    rule_dev_csp_same(&conf()).unwrap();
    rule_asset_protocol_off(&conf()).unwrap();
    rule_window_urls_local(&conf()).unwrap();
}

#[test]
fn the_rules_reject_deliberately_bad_input() {
    let commands = vec!["fs_list".to_string()];
    let bad_perm: Value =
        serde_json::from_str(r#"{"permissions":["fs:default","allow-other"]}"#).unwrap();
    assert!(rule_no_forbidden_prefix(&bad_perm).is_err());
    assert!(rule_permissions_are_own_or_event(&bad_perm, &commands).is_err());
    let core_default: Value = serde_json::from_str(r#"{"permissions":["core:default"]}"#).unwrap();
    assert!(rule_no_forbidden_prefix(&core_default).is_err());
    let good: Value =
        serde_json::from_str(r#"{"permissions":["allow-fs-list","core:event:allow-listen"]}"#)
            .unwrap();
    assert!(rule_permissions_are_own_or_event(&good, &commands).is_ok());

    for bad in [
        r#"{"windows":["*"]}"#,
        r#"{"windows":["a","b"]}"#,
        r#"{"windows":["main*"]}"#,
        r#"{"windows":["main"],"webviews":["x"]}"#,
        r#"{"windows":["main"],"remote":{"urls":["https://x"]}}"#,
        r#"{"windows":["main"],"platforms":["linux"]}"#,
    ] {
        let v: Value = serde_json::from_str(bad).unwrap();
        assert!(rule_one_window_no_remote(&v).is_err(), "{bad}");
    }

    let ids = vec!["main".to_string()];
    for bad in [
        r#"{"app":{"security":{}}}"#,
        r#"{"app":{"security":{"capabilities":[]}}}"#,
        r#"{"app":{"security":{"capabilities":["stray"]}}}"#,
        r#"{"app":{"security":{"capabilities":[{"identifier":"x"}]}}}"#,
    ] {
        let v: Value = serde_json::from_str(bad).unwrap();
        assert!(rule_named_capabilities(&v, &ids).is_err(), "{bad}");
    }

    let global: Value = serde_json::from_str(r#"{"app":{"withGlobalTauri":true}}"#).unwrap();
    assert!(rule_global_tauri_false(&global).is_err());
    let drag: Value = serde_json::from_str(r#"{"app":{"windows":[{"label":"main"}]}}"#).unwrap();
    assert!(rule_drag_drop_disabled(&drag).is_err());

    assert!(rule_csp_required("default-src 'self'").is_err());
    assert!(rule_csp_no_unsafe("script-src 'self' 'unsafe-eval'").is_err());
    assert!(rule_csp_no_unsafe("script-src 'self' 'unsafe-inline'").is_err());
    // The reviewed bypasses: each must fail the rule that owns it.
    let good = csp();
    assert!(rule_csp_required(&good).is_ok());
    assert!(
        rule_csp_required(&good.to_uppercase()).is_ok(),
        "directive names are case-insensitive"
    );
    let mixed = format!("Script-Src 'self' 'unsafe-inline'; {good}");
    assert!(rule_csp_no_unsafe(&mixed).is_err());
    assert!(rule_csp_required(&mixed).is_err(), "duplicate directive");
    let elem = format!("{good}; script-src-elem 'unsafe-inline'");
    assert!(rule_csp_no_unsafe(&elem).is_err());
    assert!(rule_csp_required(&elem).is_err(), "extra directive");
    assert!(rule_csp_required(&format!("{good}; script-src-attr 'self'")).is_err());
    assert!(
        rule_csp_no_unsafe(&good.replace("script-src 'self'", "script-src 'self' 'Unsafe-Eval'"))
            .is_err()
    );
    assert!(rule_csp_required(&good.replace("connect-src ipc:", "connect-src * ipc:")).is_err());
    assert!(
        rule_csp_required(&good.replace("script-src 'self'", "script-src 'self' https: data:"))
            .is_err()
    );

    let dev: Value =
        serde_json::from_str(r#"{"app":{"security":{"csp":"a","devCsp":"b"}}}"#).unwrap();
    assert!(rule_dev_csp_same(&dev).is_err());
    let asset_on: Value = serde_json::from_str(
        r#"{"app":{"security":{"assetProtocol":{"enable":true,"scope":["**"]}}}}"#,
    )
    .unwrap();
    assert!(rule_asset_protocol_off(&asset_on).is_err());
    for bad in [
        r#"https://example.com"#,
        "//example.com",
        "tauri://localhost",
        r#"\\host"#,
    ] {
        let w: Value = serde_json::json!({"app":{"windows":[{"label":"main","url":bad}]}});
        assert!(rule_window_urls_local(&w).is_err(), "{bad}");
    }
    let ok_url: Value =
        serde_json::json!({"app":{"windows":[{"label":"main","url":"index.html"}]}});
    assert!(rule_window_urls_local(&ok_url).is_ok());

    // Commented-out code in build.rs must not count as a command.
    assert!(commands_in("// .commands(&[\"fs_list\"])\nfn main() { x.commands(&[]) }").is_empty());
    assert_eq!(
        commands_in("x.commands(&[\n // \"old\",\n \"fs_list\", /* \"gone\" */\n])"),
        vec!["fs_list"]
    );
    let asset: Value = serde_json::from_str(
        r#"{"app":{"security":{"dangerousDisableAssetCspModification":false}}}"#,
    )
    .unwrap();
    assert!(rule_no_disable_asset_csp(&asset).is_err());

    let test_conf: Value =
        serde_json::from_str(r#"{"app":{"security":{"capabilities":["main","test-driver"]}}}"#)
            .unwrap();
    assert!(rule_no_test_capability(&test_conf, &[]).is_err());
    let test_perm: Value = serde_json::from_str(r#"{"permissions":["allow-test-reset"]}"#).unwrap();
    let release: Value =
        serde_json::from_str(r#"{"app":{"security":{"capabilities":["main"]}}}"#).unwrap();
    assert!(rule_no_test_capability(&release, &[("main".to_string(), test_perm)]).is_err());

    for bad in [
        r#"tauri = { version = "2", features = ["devtools"] }"#,
        "[dependencies.tauri]\nversion = \"2\"\nfeatures = [\"devtools\"]\n",
        "[dependencies.tauri]\nfeatures = [\n  \"x\",\n  \"devtools\",\n]\n",
        "[features]\ndefault = [\"tauri/devtools\"]\n",
    ] {
        assert!(rule_no_devtools(bad).is_err(), "{bad}");
    }
}
