// SPDX-License-Identifier: AGPL-3.0-or-later
//! Tauri shell spike: hosts Purana's TypeScript core in the system web view.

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
        .invoke_handler(tauri::generate_handler![
            fs_cmds::fs_list,
            fs_cmds::fs_read,
            fs_cmds::fs_write_atomic,
            fs_cmds::fs_rename,
            fs_cmds::fs_remove,
            fs_cmds::fs_mkdirp,
            fs_cmds::fs_stat,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri shell spike");
}
