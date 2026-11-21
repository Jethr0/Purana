// SPDX-License-Identifier: AGPL-3.0-or-later
//! Tauri shell spike: hosts Purana's TypeScript core in the system web view.

pub mod db;
pub mod fs_cmds;
pub mod world;

use std::sync::Mutex;

use world::{ShellError, WorldScope};

/// Shell state shared by every command: the open world, if any.
#[derive(Default)]
pub struct AppState {
    pub world: Mutex<Option<WorldScope>>,
}

impl AppState {
    /// A snapshot of the open world's scope, or `NoWorld`.
    pub fn scope(&self) -> Result<WorldScope, ShellError> {
        let guard = self.world.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone().ok_or(ShellError::NoWorld)
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .manage(std::sync::Arc::new(db::Db::default()))
        .invoke_handler(tauri::generate_handler![
            fs_cmds::fs_list,
            fs_cmds::fs_read,
            fs_cmds::fs_write_atomic,
            fs_cmds::fs_rename,
            fs_cmds::fs_remove,
            fs_cmds::fs_mkdirp,
            fs_cmds::fs_stat,
            db::db_open,
            db::db_begin,
            db::db_commit,
            db::db_rollback,
            db::db_exec,
            db::db_run,
            db::db_run_many,
            db::db_all,
            db::db_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Tauri shell spike")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<std::sync::Arc<db::Db>>().close_all();
            }
        });
}
