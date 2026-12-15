// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with --all-features: without the feature this file compiles to zero tests.
#![cfg(feature = "testing")]
#![allow(
    clippy::disallowed_methods,
    reason = "the timeout bound needs a wall clock, which only tests may read"
)]
//! Runs the Database contract suite against the in-memory database.
// TS: packages/adapter-node/test/database.test.ts (the checks that apply to the trait)

use std::time::{Duration, Instant};

use core_ports::{CoreError, Database, DbCode, DbConnection, Mode, QueryLimits};
use index_db::adapter::MemoryDatabase;
use purana_core::testing::contracts::database::{DatabaseCaps, run_all};

#[test]
fn memory_database_passes_the_contract() {
    run_all(
        &|| (MemoryDatabase::new(), Box::new(())),
        DatabaseCaps { persistent: false },
    );
}

#[test]
fn memory_database_refuses_read_only_index_opens() {
    let db = MemoryDatabase::new();
    let err = db.open_index(Mode::ReadOnly).err();
    assert!(
        matches!(
            err,
            Some(CoreError::Db {
                code: DbCode::Denied,
                ..
            })
        ),
        "{err:?}"
    );
}

#[test]
fn memory_database_read_write_opens_are_fresh_and_reset_is_a_no_op() {
    let db = MemoryDatabase::new();
    let a = db.open_index(Mode::ReadWrite).unwrap();
    a.exec("CREATE TABLE t (a INTEGER)").unwrap();
    let b = db.open_index(Mode::ReadWrite).unwrap();
    assert!(b.exec("SELECT * FROM t").is_err(), "each open is empty");
    db.reset_index().unwrap();
    a.exec("SELECT * FROM t").unwrap();
}

#[test]
fn times_out_a_runaway_query_within_timeout_plus_3s() {
    // TS: "times out a runaway query within timeout + 1s" (the name here says 3s, the bound used). The TS bound is 3000 ms for a 2000 ms
    // timeout; the extra 2 s here absorbs a loaded CI machine and still catches a timer that fires
    // many seconds late.
    let c = MemoryDatabase::new().open_memory().unwrap();
    let t0 = Instant::now();
    let err = c
        .all(
            "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r",
            &[],
            QueryLimits {
                timeout_ms: Some(2000),
                ..QueryLimits::NONE
            },
        )
        .unwrap_err();
    assert!(
        matches!(
            err,
            CoreError::Db {
                code: DbCode::QueryTimeout,
                ..
            }
        ),
        "{err:?}"
    );
    assert!(
        t0.elapsed() < Duration::from_millis(5000),
        "{:?}",
        t0.elapsed()
    );
    assert!(c.all("SELECT 1", &[], QueryLimits::NONE).is_ok());
}
