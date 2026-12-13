// SPDX-License-Identifier: AGPL-3.0-or-later
//! The Purana desktop shell. This skeleton registers no commands yet.

/// Starts the app.
///
/// # Errors
/// Returns the Tauri error if the app cannot be built or run.
pub fn run() -> tauri::Result<()> {
    tauri::Builder::default().run(tauri::generate_context!())
}
