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

/// The command names listed in `build.rs`'s `.commands(&[...])` call.
fn build_rs_commands() -> Vec<String> {
    let text = read("build.rs");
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

fn csp_directives(csp: &str) -> Vec<(String, Vec<String>)> {
    csp.split(';')
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(|d| {
            let mut parts = d.split_whitespace().map(str::to_string);
            let name = parts.next().unwrap_or_default();
            (name, parts.collect())
        })
        .collect()
}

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
    for (name, values) in required {
        let Some((_, got)) = found.iter().find(|(n, _)| n == name) else {
            return Err(format!("missing CSP directive {name}"));
        };
        for v in *values {
            if !got.iter().any(|g| g == v) {
                return Err(format!("CSP {name} lacks {v}"));
            }
        }
    }
    Ok(())
}

fn rule_csp_no_unsafe(csp: &str) -> Result<(), String> {
    if csp.contains("'unsafe-eval'") {
        return Err("CSP has unsafe-eval".into());
    }
    for (name, values) in csp_directives(csp) {
        if (name == "script-src" || name == "default-src")
            && values.iter().any(|v| v == "'unsafe-inline'")
        {
            return Err(format!("CSP {name} has unsafe-inline"));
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

fn rule_no_devtools(cargo_toml: &str) -> Result<(), String> {
    for line in cargo_toml.lines() {
        let l = line.trim_start();
        if l.starts_with("tauri") && l.contains("devtools") {
            return Err("tauri dependency lists the devtools feature".into());
        }
    }
    Ok(())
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
fn devtools_feature_is_off() {
    rule_no_devtools(&read("Cargo.toml")).unwrap();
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

    assert!(rule_no_devtools(r#"tauri = { version = "2", features = ["devtools"] }"#).is_err());
}
