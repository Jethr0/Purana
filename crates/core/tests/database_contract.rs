// SPDX-License-Identifier: AGPL-3.0-or-later
#![cfg(feature = "testing")]
//! Runs the Database contract suite against the in-memory database.
// TS: packages/adapter-node/test/database.test.ts (the checks that apply to the trait)

use core_ports::{CoreError, Database, DbCode, Mode};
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
    use core_ports::DbConnection;
    let db = MemoryDatabase::new();
    let a = db.open_index(Mode::ReadWrite).unwrap();
    a.exec("CREATE TABLE t (a INTEGER)").unwrap();
    let b = db.open_index(Mode::ReadWrite).unwrap();
    assert!(b.exec("SELECT * FROM t").is_err(), "each open is empty");
    db.reset_index().unwrap();
    a.exec("SELECT * FROM t").unwrap();
}
