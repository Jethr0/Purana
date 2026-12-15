// SPDX-License-Identifier: AGPL-3.0-or-later
//! In-memory `FileStore`, `Watcher` and `Platform` for tests (spec D-16 item 2).

mod file_store;
mod platform;
mod watcher;

pub use file_store::MemoryFileStore;
pub use platform::TestPlatform;
pub use watcher::MemoryWatcher;
