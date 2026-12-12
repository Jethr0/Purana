// SPDX-License-Identifier: AGPL-3.0-or-later
// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> tauri::Result<()> {
    purana_desktop_lib::run()
}
