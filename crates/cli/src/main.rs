// SPDX-License-Identifier: AGPL-3.0-or-later
#![forbid(unsafe_code)]
//! The `purana` command line. Its commands arrive in a later task; until then it exits with code 2.

fn main() -> std::process::ExitCode {
    std::process::ExitCode::from(2)
}
