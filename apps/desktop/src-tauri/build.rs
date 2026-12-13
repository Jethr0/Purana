// SPDX-License-Identifier: AGPL-3.0-or-later
fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Listing the app commands here makes each one need an explicit permission
    // (`allow-<name>` with `_` as `-`) granted in capabilities/main.json.
    // `try_build` returns an `anyhow::Error`, which does not coerce to a boxed error by itself.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[])),
    )
    .map_err(Into::into)
}
