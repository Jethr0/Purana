// SPDX-License-Identifier: AGPL-3.0-or-later
//! Automation commands so a measurement script can drive the app hands-free.

use std::env;
use std::fs;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::AppState;
use crate::world::{ShellError, WorldScope};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Scenario,
    Contract,
    Idle,
}

impl Mode {
    pub fn parse(v: Option<&str>) -> Self {
        match v {
            Some("scenario") => Mode::Scenario,
            Some("contract") => Mode::Contract,
            _ => Mode::Idle,
        }
    }

    pub fn from_env() -> Self {
        Self::parse(env::var("PURANA_SPIKE_MODE").ok().as_deref())
    }
}

#[derive(Debug, Serialize)]
pub struct SpikeConfig {
    pub mode: Mode,
    pub out: Option<String>,
}

/// Replaces the world with a new empty temp dir (removing the previous one). Contract mode only.
pub fn reset_temp_world(state: &AppState, mode: Mode) -> Result<(), ShellError> {
    if mode != Mode::Contract {
        return Err(ShellError::Io { message: "spike_reset_temp_world needs PURANA_SPIKE_MODE=contract".into() });
    }
    let dir = tempfile::Builder::new().prefix("purana-spike-world-").tempdir()?;
    let scope = WorldScope::open(dir.path().to_path_buf())?;
    // Open the new world first; the old directory is removed only when its TempDir drops.
    state.open_world(scope)?;
    *state.temp.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
    Ok(())
}

/// Opens `PURANA_SPIKE_WORLD`, if set. Called once at start.
pub fn open_env_world(state: &AppState) -> Result<(), ShellError> {
    if let Ok(p) = env::var("PURANA_SPIKE_WORLD") {
        state.open_world(WorldScope::open(p.into())?)?;
    }
    Ok(())
}

#[tauri::command]
pub fn spike_config() -> SpikeConfig {
    SpikeConfig { mode: Mode::from_env(), out: env::var("PURANA_SPIKE_OUT").ok() }
}

#[tauri::command]
pub fn spike_report(json: String) -> Result<(), ShellError> {
    let out = env::var("PURANA_SPIKE_OUT")
        .map_err(|_| ShellError::Io { message: "PURANA_SPIKE_OUT is not set".into() })?;
    fs::write(out, json)?;
    Ok(())
}

#[tauri::command]
pub fn spike_exit(app: AppHandle, code: i32) {
    app.exit(code);
}

#[tauri::command]
pub async fn spike_reset_temp_world(state: State<'_, AppState>) -> Result<(), ShellError> {
    reset_temp_world(&state, Mode::from_env())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_parses_and_defaults_to_idle() {
        assert_eq!(Mode::parse(Some("scenario")), Mode::Scenario);
        assert_eq!(Mode::parse(Some("contract")), Mode::Contract);
        assert_eq!(Mode::parse(Some("x")), Mode::Idle);
        assert_eq!(Mode::parse(None), Mode::Idle);
    }

    #[test]
    fn reset_refused_outside_contract_mode() {
        let s = AppState::default();
        assert!(reset_temp_world(&s, Mode::Idle).is_err());
        assert!(reset_temp_world(&s, Mode::Scenario).is_err());
        assert!(matches!(s.scope(), Err(ShellError::NoWorld)));
    }

    #[test]
    fn reset_replaces_and_removes_previous_world() {
        let s = AppState::default();
        reset_temp_world(&s, Mode::Contract).unwrap();
        let first = s.scope().unwrap().root().to_path_buf();
        assert!(first.starts_with(env::temp_dir().canonicalize().unwrap()));
        reset_temp_world(&s, Mode::Contract).unwrap();
        let second = s.scope().unwrap().root().to_path_buf();
        assert_ne!(first, second);
        assert!(!first.exists());
        s.cleanup();
        assert!(!second.exists());
    }
}
