// SPDX-License-Identifier: AGPL-3.0-or-later
//! Tauri shell spike: hosts Purana's TypeScript core in the system web view.

pub mod asset;
pub mod db;
pub mod fs_cmds;
pub mod spike;
pub mod watch;
pub mod world;

use std::sync::Mutex;

use world::{ShellError, WorldScope};

/// Shell state shared by every command: the open world, if any.
#[derive(Default)]
pub struct AppState {
    pub world: Mutex<Option<WorldScope>>,
    pub watch: watch::Watch,
    /// The temp world made by `spike_reset_temp_world`, removed when replaced and on exit.
    pub temp: Mutex<Option<tempfile::TempDir>>,
}

impl AppState {
    /// A snapshot of the open world's scope, or `NoWorld`.
    pub fn scope(&self) -> Result<WorldScope, ShellError> {
        let guard = self.world.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone().ok_or(ShellError::NoWorld)
    }
}

impl AppState {
    /// Makes `scope` the open world and moves a running watcher onto it.
    pub fn open_world(&self, scope: WorldScope) -> Result<(), ShellError> {
        let root = scope.resolve_dir("")?;
        *self.world.lock().unwrap_or_else(|e| e.into_inner()) = Some(scope);
        self.watch.retarget(&root)
    }

    /// Stops the watcher and deletes the temp world, if any. Called on exit.
    pub fn cleanup(&self) {
        self.watch.stop();
        *self.world.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self.temp.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .manage(std::sync::Arc::new(db::Db::default()))
        .register_asynchronous_uri_scheme_protocol("purana-asset", |ctx, request, responder| {
            use tauri::Manager;
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let scope = app.state::<AppState>().scope().ok();
                let served = asset::serve(scope.as_ref(), &path);
                let resp = tauri::http::Response::builder()
                    .status(served.status)
                    .header("Content-Type", served.content_type)
                    .header("X-Content-Type-Options", "nosniff")
                    .body(served.body)
                    .expect("static response parts are valid");
                responder.respond(resp);
            });
        })
        .setup(|app| {
            use tauri::Manager;
            // Automation: a failure to open the requested world must stop the run loudly.
            spike::open_env_world(&app.state::<AppState>()).map_err(|e| format!("{e:?}"))?;
            Ok(())
        })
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
            watch::watch_start,
            watch::watch_stop,
            spike::spike_config,
            spike::spike_report,
            spike::spike_exit,
            spike::spike_reset_temp_world,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Tauri shell spike")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<std::sync::Arc<db::Db>>().close_all();
                app.state::<AppState>().cleanup();
            }
        });
}
