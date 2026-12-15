// SPDX-License-Identifier: AGPL-3.0-or-later
//! Contract suites that every adapter of a port must pass.
pub mod database;
pub mod file_store;

/// What a contract suite returns beside the store under test; dropping it cleans up.
pub type Guard = Box<dyn std::any::Any>;
