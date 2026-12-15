// SPDX-License-Identifier: AGPL-3.0-or-later
//! The query surface on a handle: statements, transactions, capped queries.

use std::cell::Cell;
use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, ErrorCode};
use serde_json::{Map, Number, Value};

use crate::error::sql_err;
use crate::{DbError, HandleId, IndexDb};

/// Largest integer a JavaScript number holds exactly: 2^53 - 1.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Rows with their column names, in order, duplicates kept.
#[derive(Debug, Clone, PartialEq)]
pub struct RowSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

fn to_sql(v: &Value) -> Result<SqlValue, DbError> {
    Ok(match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if n.is_u64() {
                // An unsigned value above i64::MAX has no exact SQLite integer.
                return Err(DbError::IntegerOutOfRange);
            } else {
                SqlValue::Real(
                    n.as_f64()
                        .ok_or_else(|| DbError::Sql(format!("unsupported number {n}")))?,
                )
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(_) | Value::Object(_) => {
            return Err(DbError::Sql(
                "parameters must be null, number, boolean or string".into(),
            ));
        }
    })
}

fn to_params(vals: &[Value]) -> Result<Vec<SqlValue>, DbError> {
    vals.iter().map(to_sql).collect()
}

/// Maps a result value. A non-finite REAL becomes null, and text that is not valid UTF-8 is
/// converted lossily (invalid bytes become U+FFFD).
fn from_sql(v: ValueRef<'_>) -> Result<Value, DbError> {
    Ok(match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => {
            if i.unsigned_abs() > MAX_SAFE_INTEGER {
                return Err(DbError::IntegerOutOfRange);
            }
            Value::from(i)
        }
        ValueRef::Real(f) => Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => return Err(DbError::Sql("blob columns are not supported".into())),
    })
}

/// The size a value counts for against `max_bytes`: its JSON text length (strings escaped).
fn value_bytes(v: &Value) -> usize {
    serde_json::to_string(v).map_or(0, |s| s.len())
}

impl IndexDb {
    /// Runs one or more statements with no parameters and no result.
    ///
    /// # Errors
    /// `db.unknown_handle` or `db.sql`.
    pub fn exec(&self, h: HandleId, sql: &str) -> Result<(), DbError> {
        self.get(h)?
            .with(|c| c.execute_batch(sql).map_err(|e| sql_err(&e)))
    }

    /// `BEGIN`.
    ///
    /// # Errors
    /// `db.unknown_handle` or `db.sql`.
    pub fn begin(&self, h: HandleId) -> Result<(), DbError> {
        self.exec(h, "BEGIN")
    }

    /// `COMMIT`.
    ///
    /// # Errors
    /// `db.unknown_handle` or `db.sql`.
    pub fn commit(&self, h: HandleId) -> Result<(), DbError> {
        self.exec(h, "COMMIT")
    }

    /// `ROLLBACK`.
    ///
    /// # Errors
    /// `db.unknown_handle` or `db.sql`.
    pub fn rollback(&self, h: HandleId) -> Result<(), DbError> {
        self.exec(h, "ROLLBACK")
    }

    /// Runs one statement with parameters and returns the number of changed rows.
    ///
    /// # Errors
    /// `db.unknown_handle`, `db.integer_out_of_range` or `db.sql`.
    pub fn run(&self, h: HandleId, sql: &str, params: &[Value]) -> Result<u64, DbError> {
        let params = to_params(params)?;
        self.get(h)?.with(|c| {
            let n = c
                .execute(sql, rusqlite::params_from_iter(params))
                .map_err(|e| sql_err(&e))?;
            Ok(n as u64)
        })
    }

    /// Runs `sql` once per row inside a savepoint: all rows apply or none do. Nests in
    /// `begin`/`commit`. Returns the summed changes.
    ///
    /// # Errors
    /// `db.unknown_handle`, `db.integer_out_of_range` or `db.sql`.
    pub fn run_many(&self, h: HandleId, sql: &str, rows: &[Vec<Value>]) -> Result<u64, DbError> {
        let rows: Vec<Vec<SqlValue>> = rows
            .iter()
            .map(|r| to_params(r))
            .collect::<Result<_, _>>()?;
        self.get(h)?.with(|c| {
            c.execute_batch("SAVEPOINT purana_run_many")
                .map_err(|e| sql_err(&e))?;
            let result = (|| {
                let mut stmt = c.prepare(sql).map_err(|e| sql_err(&e))?;
                let mut changes = 0u64;
                for r in rows {
                    changes += stmt
                        .execute(rusqlite::params_from_iter(r))
                        .map_err(|e| sql_err(&e))? as u64;
                }
                Ok(changes)
            })();
            match result {
                Ok(n) => c
                    .execute_batch("RELEASE purana_run_many")
                    .map(|()| n)
                    .map_err(|e| sql_err(&e)),
                Err(e) => {
                    let _ = c.execute_batch("ROLLBACK TO purana_run_many; RELEASE purana_run_many");
                    Err(e)
                }
            }
        })
    }

    /// Runs a query and returns rows as maps keyed by column name (a repeated name keeps the last
    /// value; use `all_rows` to keep every column). `None` means no cap. `timeout_ms` interrupts
    /// the query and returns `db.query_timeout`; the handle stays usable. A result over `max_rows`
    /// or `max_bytes` is cut at the cap, not an error.
    ///
    /// # Errors
    /// `db.unknown_handle`, `db.query_timeout`, `db.integer_out_of_range` or `db.sql`.
    pub fn all(
        &self,
        h: HandleId,
        sql: &str,
        params: &[Value],
        timeout_ms: Option<u64>,
        max_rows: Option<usize>,
        max_bytes: Option<usize>,
    ) -> Result<Vec<Map<String, Value>>, DbError> {
        let set = self.all_rows(h, sql, params, timeout_ms, max_rows, max_bytes)?;
        Ok(set
            .rows
            .into_iter()
            .map(|row| {
                set.columns
                    .iter()
                    .cloned()
                    .zip(row)
                    .collect::<Map<String, Value>>()
            })
            .collect())
    }

    /// Like `all`, but keeps column order and duplicate column names.
    ///
    /// # Errors
    /// As `all`.
    pub fn all_rows(
        &self,
        h: HandleId,
        sql: &str,
        params: &[Value],
        timeout_ms: Option<u64>,
        max_rows: Option<usize>,
        max_bytes: Option<usize>,
    ) -> Result<RowSet, DbError> {
        let params = to_params(params)?;
        let handle = self.get(h)?;
        let interrupted = Cell::new(false);
        let step_err = |e: rusqlite::Error| {
            if matches!(&e, rusqlite::Error::SqliteFailure(f, _) if f.code == ErrorCode::OperationInterrupted)
            {
                interrupted.set(true);
            }
            sql_err(&e)
        };
        let query = |c: &Connection| -> Result<RowSet, DbError> {
            let mut stmt = c.prepare(sql).map_err(&step_err)?;
            let columns: Vec<String> = stmt.column_names().map(str::to_owned).collect();
            let mut rows = stmt
                .query(rusqlite::params_from_iter(params))
                .map_err(&step_err)?;
            let mut out = Vec::new();
            let mut bytes = 0usize;
            while max_rows.is_none_or(|m| out.len() < m) {
                if handle.closing.load(Ordering::SeqCst) {
                    return Err(DbError::Sql("handle closed".into()));
                }
                let Some(row) = rows.next().map_err(&step_err)? else {
                    break;
                };
                let mut values = Vec::with_capacity(columns.len());
                for i in 0..columns.len() {
                    values.push(from_sql(row.get_ref(i).map_err(|e| sql_err(&e))?)?);
                }
                if let Some(cap) = max_bytes {
                    bytes += values.iter().map(value_bytes).sum::<usize>();
                    if bytes > cap {
                        break;
                    }
                }
                out.push(values);
            }
            Ok(RowSet { columns, rows: out })
        };
        let Some(ms) = timeout_ms else {
            return handle.with(query);
        };
        handle.with(|c| {
            // Timer thread, started only now that this call holds the connection lock (so the
            // deadline is measured from lock acquisition and cannot interrupt another caller's
            // query). It is joined before the lock is released, so a late interrupt cannot hit a
            // later query.
            let (cancel, cancelled) = mpsc::channel::<()>();
            let timer = {
                let handle = Arc::clone(&handle);
                std::thread::Builder::new()
                    .spawn(move || {
                        if cancelled.recv_timeout(Duration::from_millis(ms))
                            != Err(mpsc::RecvTimeoutError::Timeout)
                        {
                            return false;
                        }
                        // SQLite clears the interrupt flag when no statement is active (at parse
                        // and step start), so one interrupt can be lost. Keep interrupting until
                        // the query call finishes and cancels us.
                        while cancelled.recv_timeout(Duration::from_millis(5))
                            == Err(mpsc::RecvTimeoutError::Timeout)
                        {
                            handle.interrupt.interrupt();
                        }
                        true
                    })
                    .map_err(|e| DbError::Sql(format!("cannot start the timeout timer: {e}")))?
            };
            let r = query(c);
            let _ = cancel.send(());
            let fired = timer.join().unwrap_or(false);
            match r {
                Err(DbError::Sql(_)) if fired && interrupted.get() => Err(DbError::QueryTimeout),
                r => r,
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn mem() -> (IndexDb, HandleId) {
        let db = IndexDb::new(None);
        let h = db.open_memory().unwrap();
        (db, h)
    }

    fn count(db: &IndexDb, h: HandleId) -> i64 {
        db.all(h, "SELECT count(*) AS n FROM t", &[], None, None, None)
            .unwrap()[0]["n"]
            .as_i64()
            .unwrap()
    }

    fn one(db: &IndexDb, h: HandleId, sql: &str, params: &[Value]) -> Result<Value, DbError> {
        Ok(db.all_rows(h, sql, params, None, None, None)?.rows[0][0].clone())
    }

    const RUNAWAY: &str =
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) AS n FROM c";
    // Takes roughly one second or more; bounded so it always finishes.
    const SLOW: &str = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 30000000) SELECT count(*) AS n FROM c";
    const CTE_5000: &str = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 5000) SELECT x FROM c";

    #[test]
    fn run_many_is_atomic() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER UNIQUE)").unwrap();
        let rows = vec![vec![json!(1)], vec![json!(1)], vec![json!(3)]];
        assert!(db.run_many(h, "INSERT INTO t VALUES (?)", &rows).is_err());
        assert_eq!(count(&db, h), 0);
        let ok = db
            .run_many(
                h,
                "INSERT INTO t VALUES (?)",
                &[vec![json!(1)], vec![json!(2)]],
            )
            .unwrap();
        assert_eq!(ok, 2);
        assert_eq!(count(&db, h), 2);
    }

    #[test]
    fn run_many_sums_changes() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER)").unwrap();
        let rows: Vec<Vec<Value>> = (0..1000).map(|i| vec![json!(i)]).collect();
        assert_eq!(
            db.run_many(h, "INSERT INTO t VALUES (?)", &rows).unwrap(),
            1000
        );
        assert_eq!(count(&db, h), 1000);
    }

    #[test]
    fn rollback_discards() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a)").unwrap();
        db.begin(h).unwrap();
        assert_eq!(
            db.run(h, "INSERT INTO t VALUES (?)", &[json!(1)]).unwrap(),
            1
        );
        db.rollback(h).unwrap();
        assert_eq!(count(&db, h), 0);
    }

    #[test]
    fn commit_keeps() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a)").unwrap();
        db.begin(h).unwrap();
        db.run(h, "INSERT INTO t VALUES (?)", &[json!(1)]).unwrap();
        db.commit(h).unwrap();
        assert_eq!(count(&db, h), 1);
    }

    #[test]
    fn run_many_inside_a_transaction_nests() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER UNIQUE)").unwrap();
        db.begin(h).unwrap();
        db.run_many(h, "INSERT INTO t VALUES (?)", &[vec![json!(1)]])
            .unwrap();
        assert!(
            db.run_many(
                h,
                "INSERT INTO t VALUES (?)",
                &[vec![json!(2)], vec![json!(1)]]
            )
            .is_err()
        );
        db.commit(h).unwrap();
        assert_eq!(count(&db, h), 1);
    }

    #[test]
    fn timeout_interrupts_runaway_query() {
        let (db, h) = mem();
        let t = Instant::now();
        let err = db.all(h, RUNAWAY, &[], Some(500), None, None).unwrap_err();
        assert_eq!(err, DbError::QueryTimeout);
        assert!(
            t.elapsed() >= Duration::from_millis(400),
            "{:?}",
            t.elapsed()
        );
        assert!(
            t.elapsed() < Duration::from_millis(1500),
            "{:?}",
            t.elapsed()
        );
        assert_eq!(one(&db, h, "SELECT 1", &[]).unwrap(), json!(1));
    }

    #[test]
    fn timeout_zero_still_times_out() {
        let (db, h) = mem();
        for i in 0..50 {
            let t = Instant::now();
            let err = db.all(h, RUNAWAY, &[], Some(0), None, None).unwrap_err();
            assert_eq!(err, DbError::QueryTimeout, "iteration {i}");
            assert!(
                t.elapsed() < Duration::from_secs(1),
                "iteration {i}: {:?}",
                t.elapsed()
            );
        }
        assert_eq!(one(&db, h, "SELECT 1", &[]).unwrap(), json!(1));
    }

    #[test]
    fn max_rows_caps_results() {
        let (db, h) = mem();
        assert_eq!(
            db.all(h, CTE_5000, &[], None, Some(1000), None)
                .unwrap()
                .len(),
            1000
        );
    }

    #[test]
    fn max_bytes_caps_results() {
        let (db, h) = mem();
        let capped = db.all(h, CTE_5000, &[], None, None, Some(1000)).unwrap();
        assert!(
            !capped.is_empty() && capped.len() < 5000,
            "{}",
            capped.len()
        );
        let bytes: usize = capped.iter().map(|r| r["x"].to_string().len()).sum();
        assert!(bytes <= 1000, "{bytes}");
    }

    #[test]
    fn none_means_no_cap() {
        let (db, h) = mem();
        assert_eq!(
            db.all(h, CTE_5000, &[], None, None, None).unwrap().len(),
            5000
        );
    }

    #[test]
    fn value_mapping_round_trips() {
        let (db, h) = mem();
        let r = db
            .all(
                h,
                "SELECT ? AS a, ? AS b, ? AS c, ? AS d",
                &[json!(null), json!(7), json!(1.5), json!("x")],
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(
            Value::Object(r[0].clone()),
            json!({"a": null, "b": 7, "c": 1.5, "d": "x"})
        );
        assert!(
            db.all(h, "SELECT ?", &[json!({"o": 1})], None, None, None)
                .is_err()
        );
        let blob = db
            .all(h, "SELECT x'00ff' AS b", &[], None, None, None)
            .unwrap_err();
        assert_eq!(blob.code(), "db.sql");
        assert!(blob.to_string().contains("blob"), "{blob}");
    }

    #[test]
    fn handles_are_unique_and_unknown_handle_errors() {
        let db = IndexDb::new(None);
        let a = db.open_memory().unwrap();
        db.close(a).unwrap();
        let b = db.open_memory().unwrap();
        assert_ne!(a, b);
        assert_eq!(db.close(a), Err(DbError::UnknownHandle));
        assert_eq!(db.exec(a, "SELECT 1"), Err(DbError::UnknownHandle));
    }

    #[test]
    fn close_during_query_returns_promptly() {
        let (db, h) = mem();
        let db = Arc::new(db);
        let d2 = Arc::clone(&db);
        let t = Instant::now();
        let q = std::thread::spawn(move || d2.all(h, RUNAWAY, &[], None, None, None));
        std::thread::sleep(Duration::from_millis(300)); // let the query start
        db.close(h).unwrap();
        let res = q.join().unwrap(); // join proves the query thread stopped
        assert!(res.is_err(), "interrupted query must fail");
        assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
        assert_eq!(db.exec(h, "SELECT 1"), Err(DbError::UnknownHandle));
    }

    #[test]
    fn close_all_closes_every_handle() {
        let db = IndexDb::new(None);
        let a = db.open_memory().unwrap();
        let b = db.open_memory().unwrap();
        db.close_all();
        assert_eq!(db.exec(a, "SELECT 1"), Err(DbError::UnknownHandle));
        assert_eq!(db.exec(b, "SELECT 1"), Err(DbError::UnknownHandle));
    }

    #[test]
    fn calls_after_close_are_unknown_handle() {
        let (db, h) = mem();
        db.close(h).unwrap();
        assert_eq!(db.begin(h), Err(DbError::UnknownHandle));
        assert_eq!(db.run(h, "SELECT 1", &[]), Err(DbError::UnknownHandle));
        assert_eq!(db.run_many(h, "SELECT 1", &[]), Err(DbError::UnknownHandle));
        assert_eq!(
            db.all(h, "SELECT 1", &[], None, None, None),
            Err(DbError::UnknownHandle)
        );
        assert!(matches!(
            db.interrupt_handle(h),
            Err(DbError::UnknownHandle)
        ));
    }

    #[test]
    fn timeout_does_not_start_while_waiting_for_the_lock() {
        let (db, h) = mem();
        let db = Arc::new(db);
        let d2 = Arc::clone(&db);
        let a = std::thread::spawn(move || d2.all(h, SLOW, &[], None, None, None));
        std::thread::sleep(Duration::from_millis(100)); // A holds the lock now
        let b = db.all(h, RUNAWAY, &[], Some(300), None, None);
        let ra = a.join().unwrap();
        assert!(ra.is_ok(), "A must not be interrupted by B's timer: {ra:?}");
        assert_eq!(b, Err(DbError::QueryTimeout));
    }

    #[test]
    fn close_immediately_after_query_start_never_hangs() {
        for i in 0..50 {
            let (db, h) = mem();
            let db = Arc::new(db);
            let d2 = Arc::clone(&db);
            let t = Instant::now();
            let q = std::thread::spawn(move || d2.all(h, RUNAWAY, &[], None, None, None));
            db.close(h).unwrap(); // no sleep: may land while the query is still preparing
            assert!(q.join().unwrap().is_err(), "iteration {i}");
            assert!(
                t.elapsed() < Duration::from_secs(2),
                "iteration {i}: {:?}",
                t.elapsed()
            );
        }
    }

    #[test]
    fn integer_above_2_pow_53_is_an_error() {
        let (db, h) = mem();
        let err = one(&db, h, "SELECT 9007199254740993", &[]).unwrap_err();
        assert_eq!(err.code(), "db.integer_out_of_range");
    }

    #[test]
    fn integer_at_the_limit_is_returned() {
        let (db, h) = mem();
        assert_eq!(
            one(&db, h, "SELECT 9007199254740991", &[]).unwrap(),
            json!(9_007_199_254_740_991_i64)
        );
    }

    #[test]
    fn negative_limit_is_an_error() {
        let (db, h) = mem();
        assert_eq!(
            one(&db, h, "SELECT -9007199254740991", &[]).unwrap(),
            json!(-9_007_199_254_740_991_i64)
        );
        let err = one(&db, h, "SELECT -9007199254740993", &[]).unwrap_err();
        assert_eq!(err.code(), "db.integer_out_of_range");
    }

    #[test]
    fn parameter_u64_above_i64_max_is_an_error() {
        let (db, h) = mem();
        let big: Value = serde_json::from_str("18446744073709551615").unwrap();
        let err = db.run(h, "SELECT ?", &[big]).unwrap_err();
        assert_eq!(err.code(), "db.integer_out_of_range");
    }

    #[test]
    fn parameter_i64_max_binds_exactly() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER)").unwrap();
        db.run(h, "INSERT INTO t VALUES (?)", &[json!(i64::MAX)])
            .unwrap();
        // Read back as text: a result above 2^53 is an error by policy.
        assert_eq!(
            one(&db, h, "SELECT CAST(a AS TEXT) FROM t", &[]).unwrap(),
            json!("9223372036854775807")
        );
    }

    #[test]
    fn parameter_bool_binds_as_integer() {
        let (db, h) = mem();
        let r = db
            .all(
                h,
                "SELECT ? AS t, ? AS f, typeof(?) AS ty",
                &[json!(true), json!(false), json!(true)],
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(
            Value::Object(r[0].clone()),
            json!({"t": 1, "f": 0, "ty": "integer"})
        );
    }

    #[test]
    fn calls_on_one_handle_are_serialised() {
        // A's batches each fail on their last row and roll back to their savepoint. If B's inserts
        // could land inside one of those savepoints, the rollback would remove them.
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER UNIQUE)").unwrap();
        db.run(h, "INSERT INTO t VALUES (-1)", &[]).unwrap();
        let db = Arc::new(db);
        let a = {
            let db = Arc::clone(&db);
            std::thread::spawn(move || {
                for i in 0..200 {
                    let rows: Vec<Vec<Value>> = (0..50)
                        .map(|k| vec![json!(1_000_000 + i * 100 + k)])
                        .chain([vec![json!(-1)]])
                        .collect();
                    assert!(db.run_many(h, "INSERT INTO t VALUES (?)", &rows).is_err());
                }
            })
        };
        let b = {
            let db = Arc::clone(&db);
            std::thread::spawn(move || {
                for i in 0..200 {
                    db.run(h, "INSERT INTO t VALUES (?)", &[json!(i)]).unwrap();
                }
            })
        };
        a.join().unwrap();
        b.join().unwrap();
        assert_eq!(count(&db, h), 201);
    }

    #[test]
    fn interrupt_handle_stops_a_running_query() {
        let (db, h) = mem();
        let db = Arc::new(db);
        let d2 = Arc::clone(&db);
        let q = std::thread::spawn(move || d2.all(h, RUNAWAY, &[], None, None, None));
        let stop = db.interrupt_handle(h).unwrap();
        let t = Instant::now();
        let res = loop {
            std::thread::sleep(Duration::from_millis(50));
            stop.interrupt();
            if q.is_finished() {
                break q.join().unwrap();
            }
            assert!(
                t.elapsed() < Duration::from_secs(3),
                "query was not interrupted"
            );
        };
        assert_eq!(res.unwrap_err().code(), "db.sql");
        assert_eq!(one(&db, h, "SELECT 1", &[]).unwrap(), json!(1));
    }

    #[test]
    fn all_rows_keeps_column_order_and_duplicates() {
        let (db, h) = mem();
        let rs = db
            .all_rows(h, "SELECT 2 AS b, 1 AS a, 3 AS a", &[], None, None, None)
            .unwrap();
        assert_eq!(rs.columns, vec!["b", "a", "a"]);
        assert_eq!(rs.rows, vec![vec![json!(2), json!(1), json!(3)]]);
    }

    #[test]
    fn fts5_unicode61_and_trigram() {
        let (db, h) = mem();
        db.exec(
            h,
            "CREATE VIRTUAL TABLE a USING fts5(body, tokenize='unicode61 remove_diacritics 2')",
        )
        .unwrap();
        db.exec(
            h,
            "CREATE VIRTUAL TABLE b USING fts5(body, tokenize='trigram')",
        )
        .unwrap();
        db.run(
            h,
            "INSERT INTO a(body) VALUES (?)",
            &[json!("Caf\u{e9} harbour")],
        )
        .unwrap();
        db.run(
            h,
            "INSERT INTO b(body) VALUES (?)",
            &[json!("\u{6f6e}\u{898b}\u{306e}\u{6e2f}\u{753a}")],
        )
        .unwrap();
        let r = db
            .all(
                h,
                "SELECT body FROM a WHERE a MATCH 'cafe'",
                &[],
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(r[0]["body"], json!("Caf\u{e9} harbour"));
        let r = db
            .all(
                h,
                "SELECT body FROM b WHERE b MATCH '\u{898b}\u{306e}\u{6e2f}'",
                &[],
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(
            r[0]["body"],
            json!("\u{6f6e}\u{898b}\u{306e}\u{6e2f}\u{753a}")
        );
    }

    #[test]
    fn json1() {
        let (db, h) = mem();
        assert_eq!(
            one(&db, h, "SELECT json_extract('{\"a\":2}','$.a')", &[]).unwrap(),
            json!(2)
        );
    }

    #[test]
    fn like_finds_one_and_two_character_cjk_terms() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(body TEXT)").unwrap();
        db.run(
            h,
            "INSERT INTO t VALUES (?)",
            &[json!("\u{6f6e}\u{898b}\u{306e}\u{6e2f}\u{753a}")],
        )
        .unwrap();
        for term in ["%\u{6e2f}%", "%\u{6e2f}\u{753a}%"] {
            let r = db
                .all(
                    h,
                    "SELECT body FROM t WHERE body LIKE ?",
                    &[json!(term)],
                    None,
                    None,
                    None,
                )
                .unwrap();
            assert_eq!(r.len(), 1, "{term}");
        }
    }
}
