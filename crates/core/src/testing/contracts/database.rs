// SPDX-License-Identifier: AGPL-3.0-or-later
//! The Database contract suite.
//!
//! Translates the checks of `packages/adapter-node/test/database.test.ts` that apply to the
//! trait. Every check runs on `open_memory`, so any adapter passes it. The checks that need a
//! file on disk run only when `caps.persistent` is true (the real adapter on a temporary world).
//! No check issues a PRAGMA, so a SQL authorizer cannot deny one. The WAL check (the `-wal` file
//! exists after a write) needs the world folder, which `Guard` hides and this crate may not touch.
//! It is owned by C0: `crates/core-api/tests/contracts.rs` asserts that `.purana/index.sqlite-wal`
//! exists after a write (TS: "uses WAL for file databases").
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a contract suite reports a broken contract by panicking"
)]

use std::sync::atomic::{AtomicBool, Ordering};

use core_ports::{CoreError, Database, DbCode, DbConnection, Mode, QueryLimits, Value};

use super::Guard;

/// What the adapter under test can do beyond the common checks.
#[derive(Debug, Clone, Copy)]
pub struct DatabaseCaps {
    /// Opens of the index persist, read-only opens exist and `reset_index` deletes the files.
    pub persistent: bool,
}

const RECURSIVE_FOREVER: &str =
    "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r";

fn int(v: i64) -> Value {
    Value::Integer(v)
}

fn text(v: &str) -> Value {
    Value::Text(v.to_owned())
}

fn first(c: &impl DbConnection, sql: &str) -> Value {
    let rows = c.all(sql, &[], QueryLimits::NONE).unwrap();
    rows.rows[0][0].clone()
}

fn count(c: &impl DbConnection, sql: &str) -> usize {
    c.all(sql, &[], QueryLimits::NONE).unwrap().rows.len()
}

fn is_sql_error(e: &CoreError) -> bool {
    matches!(
        e,
        CoreError::Db {
            code: DbCode::Sql | DbCode::Denied,
            ..
        }
    )
}

/// Runs every check. `make` returns a fresh adapter and a guard that cleans up when dropped.
pub fn run_all<D: Database>(make: &dyn Fn() -> (D, Guard), caps: DatabaseCaps) {
    // TS: "has FTS5 unicode61 and trigram"
    with(make, fts5_unicode61_and_trigram);
    // TS: "has JSON1"
    with(make, json1);
    // TS: "times out a runaway query within timeout + 1s" (the elapsed bound is checked in
    // tests/database_contract.rs: this crate has no clock)
    with(make, times_out_a_runaway_query);
    // TS: "caps rows at maxRows"
    with(make, caps_rows_at_max_rows);
    // TS: "transactions commit and roll back"
    with(make, transactions_commit_and_roll_back);
    // TS: "runMany inserts every row and sums changes"
    with(make, run_many_inserts_every_row_and_sums_changes);
    // TS: "runMany is all-or-nothing, also inside an outer transaction"
    with(
        make,
        run_many_is_all_or_nothing_also_inside_an_outer_transaction,
    );
    // TS: "runMany rethrows the original error when its savepoint cleanup fails"
    with(
        make,
        run_many_rethrows_the_original_error_when_its_savepoint_cleanup_fails,
    );
    with(make, parameters_and_value_kinds_round_trip);
    with(
        make,
        interrupt_handle_stops_a_running_query_and_leaves_the_connection_usable,
    );
    if caps.persistent {
        persistent_checks(make);
    }
}

fn with<D: Database>(make: &dyn Fn() -> (D, Guard), check: fn(&D)) {
    let (db, _guard) = make();
    check(&db);
}

fn fts5_unicode61_and_trigram<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    c.exec(
        "CREATE VIRTUAL TABLE w USING fts5(t, tokenize='unicode61 remove_diacritics 2');
         CREATE VIRTUAL TABLE g USING fts5(t, tokenize='trigram');
         INSERT INTO w VALUES ('Caf\u{e9} harbour');
         INSERT INTO g VALUES ('\u{6f6e}\u{898b}\u{306e}\u{6e2f}\u{753a}');",
    )
    .unwrap();
    assert_eq!(count(&c, "SELECT t FROM w WHERE w MATCH 'cafe'"), 1);
    // Trigram MATCH needs at least 3 characters; a shorter term matches nothing and uses LIKE.
    assert_eq!(
        count(
            &c,
            "SELECT t FROM g WHERE g MATCH '\u{898b}\u{306e}\u{6e2f}'"
        ),
        1
    );
    assert_eq!(
        count(&c, "SELECT t FROM g WHERE g MATCH '\u{6e2f}\u{753a}'"),
        0
    );
    assert_eq!(
        count(&c, "SELECT t FROM g WHERE t LIKE '%\u{6e2f}\u{753a}%'"),
        1
    );
    c.close().unwrap();
}

fn json1<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    assert_eq!(
        first(&c, "SELECT json_extract('{\"a\":2}','$.a') AS v"),
        int(2)
    );
    c.close().unwrap();
}

fn times_out_a_runaway_query<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    let limits = QueryLimits {
        timeout_ms: Some(300),
        ..QueryLimits::NONE
    };
    let err = c.all(RECURSIVE_FOREVER, &[], limits).unwrap_err();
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
    assert_eq!(first(&c, "SELECT 1 AS x"), int(1), "usable after a timeout");
    c.close().unwrap();
}

fn caps_rows_at_max_rows<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    let cte = "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n < 5000) SELECT n FROM r";
    let limits = QueryLimits {
        max_rows: Some(1000),
        ..QueryLimits::NONE
    };
    assert_eq!(c.all(cte, &[], limits).unwrap().rows.len(), 1000);
    assert_eq!(c.all(cte, &[], QueryLimits::NONE).unwrap().rows.len(), 5000);
    c.close().unwrap();
}

fn transactions_commit_and_roll_back<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    c.exec("CREATE TABLE t (a INTEGER)").unwrap();
    c.transaction(|c| c.run("INSERT INTO t VALUES (?)", &[int(1)]))
        .unwrap();
    let err = c
        .transaction(|c| {
            c.run("INSERT INTO t VALUES (?)", &[int(2)])?;
            Err::<(), _>(CoreError::Io {
                detail: "boom".into(),
            })
        })
        .unwrap_err();
    assert_eq!(
        err,
        CoreError::Io {
            detail: "boom".into()
        },
        "the closure's error comes back unchanged"
    );
    let rows = c
        .all("SELECT a FROM t", &[], QueryLimits::NONE)
        .unwrap()
        .rows;
    assert_eq!(rows, vec![vec![int(1)]]);
    c.close().unwrap();
}

fn run_many_inserts_every_row_and_sums_changes<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    c.exec("CREATE TABLE t (a INTEGER, b TEXT)").unwrap();
    let rows: Vec<Vec<Value>> = (0..1000)
        .map(|i| vec![int(i), text(&format!("r{i}"))])
        .collect();
    assert_eq!(
        c.run_many("INSERT INTO t VALUES (?, ?)", &rows).unwrap(),
        1000
    );
    assert_eq!(first(&c, "SELECT count(*) AS n FROM t"), int(1000));
    c.close().unwrap();
}

fn run_many_is_all_or_nothing_also_inside_an_outer_transaction<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    c.exec("CREATE TABLE u (a INTEGER UNIQUE)").unwrap();
    let err = c
        .run_many("INSERT INTO u VALUES (?)", &[vec![int(1)], vec![int(1)]])
        .unwrap_err();
    assert!(is_sql_error(&err), "{err:?}");
    assert_eq!(first(&c, "SELECT count(*) AS n FROM u"), int(0));
    c.transaction(|c| {
        c.run("INSERT INTO u VALUES (10)", &[])?;
        let err = c
            .run_many("INSERT INTO u VALUES (?)", &[vec![int(2)], vec![int(10)]])
            .unwrap_err();
        assert!(is_sql_error(&err), "{err:?}");
        c.run_many("INSERT INTO u VALUES (?)", &[vec![int(3)]])?;
        Ok(())
    })
    .unwrap();
    let rows = c
        .all("SELECT a FROM u ORDER BY a", &[], QueryLimits::NONE)
        .unwrap()
        .rows;
    assert_eq!(rows, vec![vec![int(3)], vec![int(10)]]);
    c.close().unwrap();
}

fn run_many_rethrows_the_original_error_when_its_savepoint_cleanup_fails<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    c.exec("CREATE TABLE v (a INTEGER)").unwrap();
    // RAISE(ROLLBACK) ends the whole transaction, so the savepoint cleanup fails afterwards.
    c.exec(
        "CREATE TRIGGER v_boom BEFORE INSERT ON v BEGIN SELECT RAISE(ROLLBACK, 'original-boom'); END",
    )
    .unwrap();
    let err = c
        .run_many("INSERT INTO v VALUES (?)", &[vec![int(1)], vec![int(2)]])
        .unwrap_err();
    assert!(err.to_string().contains("original-boom"), "{err}");
    c.close().unwrap();
}

fn parameters_and_value_kinds_round_trip<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    let rows = c
        .all(
            "SELECT ? AS i, ? AS r, ? AS s, ? AS n",
            &[
                int(7),
                Value::Real(2.5),
                text("Shattered Coast"),
                Value::Null,
            ],
            QueryLimits::NONE,
        )
        .unwrap();
    assert_eq!(rows.columns, ["i", "r", "s", "n"]);
    assert_eq!(
        rows.rows,
        vec![vec![
            int(7),
            Value::Real(2.5),
            text("Shattered Coast"),
            Value::Null
        ]]
    );
    assert_eq!(rows.get(0, "s"), Some(&text("Shattered Coast")));
    // An integral double must stay REAL (the REAL-binding porting rule).
    let real = c
        .all(
            "SELECT typeof(?) AS t, ? AS v",
            &[Value::Real(3.0), Value::Real(3.0)],
            QueryLimits::NONE,
        )
        .unwrap();
    assert_eq!(real.rows, vec![vec![text("real"), Value::Real(3.0)]]);
    let err = c
        .all("SELECT ?", &[Value::Blob(vec![1])], QueryLimits::NONE)
        .unwrap_err();
    assert!(
        matches!(
            err,
            CoreError::Db {
                code: DbCode::Sql,
                ..
            }
        ),
        "{err:?}"
    );
    c.close().unwrap();
}

/// If `interrupt_handle` regresses this check hangs instead of failing; a stuck CI job points here.
fn interrupt_handle_stops_a_running_query_and_leaves_the_connection_usable<D: Database>(db: &D) {
    let c = db.open_memory().unwrap();
    let handle = c.interrupt_handle();
    let done = AtomicBool::new(false);
    // Another thread interrupts until the runaway query ends, so no clock is needed and a working
    // handle cannot hang the check.
    let err = std::thread::scope(|s| {
        s.spawn(|| {
            while !done.load(Ordering::SeqCst) {
                handle.interrupt();
                std::thread::yield_now();
            }
        });
        let r = c.all(RECURSIVE_FOREVER, &[], QueryLimits::NONE);
        done.store(true, Ordering::SeqCst);
        r.unwrap_err()
    });
    assert!(
        matches!(
            err,
            CoreError::Db {
                code: DbCode::Sql,
                ..
            }
        ),
        "{err:?}"
    );
    assert_eq!(first(&c, "SELECT 1"), int(1), "usable after an interrupt");
    c.close().unwrap();
}

/// Checks that need a file on disk: only the real adapter on a temporary world runs them.
fn persistent_checks<D: Database>(make: &dyn Fn() -> (D, Guard)) {
    // Persistence across opens; a read-only open sees the writer's commits through a plain SELECT.
    {
        let (db, _guard) = make();
        let w = db.open_index(Mode::ReadWrite).unwrap();
        w.exec("CREATE TABLE t (a INTEGER)").unwrap();
        w.run("INSERT INTO t VALUES (1)", &[]).unwrap();
        let ro = db.open_index(Mode::ReadOnly).unwrap();
        assert_eq!(first(&ro, "SELECT count(*) FROM t"), int(1));
        w.run("INSERT INTO t VALUES (2)", &[]).unwrap();
        assert_eq!(first(&ro, "SELECT count(*) FROM t"), int(2));
        // TS: "readonly connections reject writes"
        let err = ro.run("INSERT INTO t VALUES (3)", &[]).unwrap_err();
        assert!(is_sql_error(&err), "{err:?}");
        // TS: "caps rows at maxRows" on a read-only connection
        let cte = "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n < 5000) SELECT n FROM r";
        let limits = QueryLimits {
            max_rows: Some(1000),
            ..QueryLimits::NONE
        };
        assert_eq!(ro.all(cte, &[], limits).unwrap().rows.len(), 1000);
        // TS: "runMany rejects on a readonly connection"
        let err = ro
            .run_many("INSERT INTO t VALUES (?)", &[vec![int(4)]])
            .unwrap_err();
        assert!(is_sql_error(&err), "{err:?}");
        ro.close().unwrap();
        w.close().unwrap();
        let again = db.open_index(Mode::ReadWrite).unwrap();
        assert_eq!(first(&again, "SELECT count(*) FROM t"), int(2), "persists");
        again.close().unwrap();
        // reset_index deletes the index so core can rebuild.
        db.reset_index().unwrap();
        let fresh = db.open_index(Mode::ReadWrite).unwrap();
        assert!(
            fresh
                .all("SELECT * FROM t", &[], QueryLimits::NONE)
                .is_err()
        );
        fresh.close().unwrap();
    }
    // TS: "rejects a readonly open of an unopenable file instead of hanging" (the missing file;
    // C0 adds the garbage file with a real folder and pins the code).
    readonly_open_of_missing_index_fails(make);
}

fn readonly_open_of_missing_index_fails<D: Database>(make: &dyn Fn() -> (D, Guard)) {
    let (db, _guard) = make();
    // Only `is_err()` here: C0 pins the code against the real adapter.
    assert!(db.open_index(Mode::ReadOnly).is_err());
}
