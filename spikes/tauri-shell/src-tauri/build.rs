// SPDX-License-Identifier: AGPL-3.0-or-later
fn main() {
    // Listing the app commands here makes each one need an explicit permission
    // (`allow-fs-list`, ...) granted in capabilities/default.json.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "fs_list",
            "fs_read",
            "fs_write_atomic",
            "fs_rename",
            "fs_remove",
            "fs_mkdirp",
            "fs_stat",
            "db_open",
            "db_begin",
            "db_commit",
            "db_rollback",
            "db_exec",
            "db_run",
            "db_run_many",
            "db_all",
            "db_close",
            "watch_start",
            "watch_stop",
            "spike_config",
            "spike_report",
            "spike_exit",
            "spike_reset_temp_world",
        ]),
    ))
    .expect("failed to run tauri-build");
}
