// SPDX-License-Identifier: AGPL-3.0-or-later
#![forbid(unsafe_code)]
//! The Purana core: pure domain logic. It reaches the outside only through the traits of
//! `core-ports`; its modules mirror `packages/core/src` (spec D-16 item 1).

pub mod ids;
pub mod index;
pub mod json_text;
pub mod links;
pub mod markdown;
pub mod parse;
pub mod problems;
pub mod templates;
pub mod text;
pub mod time;
pub mod visibility;
pub mod world;

#[cfg(feature = "testing")]
pub mod testing;
