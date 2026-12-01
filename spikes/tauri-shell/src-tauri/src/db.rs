// SPDX-License-Identifier: AGPL-3.0-or-later
//! SQLite handles for the TypeScript core's index adapter. Semantics follow Plan 1's Node `DbConnection`.

use std::collections::HashMap;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, ErrorCode, InterruptHandle, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use tauri::State;

use crate::AppState;
use crate::world::{ShellError, WorldScope};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    ReadWrite,
    ReadOnly,
}

#[derive(Debug, Serialize)]
pub struct RunResult {
    pub changes: u64,
}

type Row = Map<String, Value>;

fn sql_err(e: rusqlite::Error) -> ShellError {
    ShellError::Sql { message: e.to_string() }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn to_sql(v: &Value) -> Result<SqlValue, ShellError> {
    Ok(match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().ok_or_else(|| ShellError::Sql { message: format!("unsupported number {n}") })?),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(_) | Value::Object(_) => {
            return Err(ShellError::Sql { message: "parameters must be null, number, boolean or string".into() });
        }
    })
}

fn to_params(vals: &[Value]) -> Result<Vec<SqlValue>, ShellError> {
    vals.iter().map(to_sql).collect()
}

fn from_sql(v: ValueRef<'_>) -> Result<Value, ShellError> {
    Ok(match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => return Err(ShellError::Sql { message: "blob columns are not supported".into() }),
    })
}

struct Handle {
    /// `None` once closed.
    conn: Mutex<Option<Connection>>,
    interrupt: InterruptHandle,
    /// Set by `close`; queries check it before stepping.
    closing: AtomicBool,
}

impl Handle {
    /// Runs `f` on the connection (calls on one handle are serialised by the mutex).
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T, ShellError>) -> Result<T, ShellError> {
        let guard = lock(&self.conn);
        match guard.as_ref() {
            Some(c) => f(c),
            None => Err(ShellError::UnknownHandle { handle: 0 }),
        }
    }
}

/// The handle table. Handle ids are never reused within a process run.
#[derive(Default)]
pub struct Db {
    next: AtomicU32,
    table: Mutex<HashMap<u32, Arc<Handle>>>,
}

impl Db {
    fn get(&self, h: u32) -> Result<Arc<Handle>, ShellError> {
        lock(&self.table).get(&h).cloned().ok_or(ShellError::UnknownHandle { handle: h })
    }

    fn with<T>(&self, h: u32, f: impl FnOnce(&Connection) -> Result<T, ShellError>) -> Result<T, ShellError> {
        self.get(h)?.with(f).map_err(|e| match e {
            ShellError::UnknownHandle { .. } => ShellError::UnknownHandle { handle: h },
            e => e,
        })
    }

    /// `path` is world-relative (resolved through `scope`) or `":memory:"`.
    pub fn open(&self, scope: Option<&WorldScope>, path: &str, mode: Mode) -> Result<u32, ShellError> {
        let conn = if path == ":memory:" {
            Connection::open_in_memory().map_err(sql_err)?
        } else {
            let abs = scope.ok_or(ShellError::NoWorld)?.resolve(path)?;
            let flags = match mode {
                Mode::ReadWrite => OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
                Mode::ReadOnly => OpenFlags::SQLITE_OPEN_READ_ONLY,
            } | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let conn = Connection::open_with_flags(abs, flags).map_err(sql_err)?;
            if mode == Mode::ReadWrite {
                conn.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(())).map_err(sql_err)?;
            }
            conn
        };
        let handle = Arc::new(Handle { interrupt: conn.get_interrupt_handle(), closing: AtomicBool::new(false), conn: Mutex::new(Some(conn)) });
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        lock(&self.table).insert(id, handle);
        Ok(id)
    }

    pub fn exec(&self, h: u32, sql: &str) -> Result<(), ShellError> {
        self.with(h, |c| c.execute_batch(sql).map_err(sql_err))
    }

    pub fn begin(&self, h: u32) -> Result<(), ShellError> {
        self.exec(h, "BEGIN")
    }

    pub fn commit(&self, h: u32) -> Result<(), ShellError> {
        self.exec(h, "COMMIT")
    }

    pub fn rollback(&self, h: u32) -> Result<(), ShellError> {
        self.exec(h, "ROLLBACK")
    }

    pub fn run(&self, h: u32, sql: &str, params: &[Value]) -> Result<u64, ShellError> {
        let params = to_params(params)?;
        self.with(h, |c| {
            let n = c.execute(sql, rusqlite::params_from_iter(params)).map_err(sql_err)?;
            Ok(n as u64)
        })
    }

    /// Runs `sql` once per row inside a SAVEPOINT: all rows apply or none do. Nests in `begin`/`commit`.
    pub fn run_many(&self, h: u32, sql: &str, rows: &[Vec<Value>]) -> Result<u64, ShellError> {
        let rows: Vec<Vec<SqlValue>> = rows.iter().map(|r| to_params(r)).collect::<Result<_, _>>()?;
        self.with(h, |c| {
            c.execute_batch("SAVEPOINT purana_run_many").map_err(sql_err)?;
            let result = (|| {
                let mut stmt = c.prepare(sql).map_err(sql_err)?;
                let mut changes = 0u64;
                for r in rows {
                    changes += stmt.execute(rusqlite::params_from_iter(r)).map_err(sql_err)? as u64;
                }
                Ok(changes)
            })();
            match result {
                Ok(n) => c.execute_batch("RELEASE purana_run_many").map(|()| n).map_err(sql_err),
                Err(e) => {
                    let _ = c.execute_batch("ROLLBACK TO purana_run_many; RELEASE purana_run_many");
                    Err(e)
                }
            }
        })
    }

    /// Runs a query. `timeout_ms` interrupts it when it elapses (`QueryTimeout`); the handle stays usable.
    pub fn all(
        &self,
        h: u32,
        sql: &str,
        params: &[Value],
        timeout_ms: Option<u64>,
        max_rows: Option<usize>,
    ) -> Result<Vec<Row>, ShellError> {
        let params = to_params(params)?;
        let handle = self.get(h)?;
        let interrupted = Cell::new(false);
        let step_err = |e: rusqlite::Error| {
            if matches!(&e, rusqlite::Error::SqliteFailure(f, _) if f.code == ErrorCode::OperationInterrupted) {
                interrupted.set(true);
            }
            sql_err(e)
        };
        let query = |c: &Connection| -> Result<Vec<Row>, ShellError> {
            let mut stmt = c.prepare(sql).map_err(sql_err)?;
            let names: Vec<String> = stmt.column_names().into_iter().map(str::to_owned).collect();
            let mut rows = stmt.query(rusqlite::params_from_iter(params)).map_err(&step_err)?;
            let mut out = Vec::new();
            while max_rows.is_none_or(|m| out.len() < m) {
                if handle.closing.load(Ordering::SeqCst) {
                    return Err(ShellError::Sql { message: "handle closed".into() });
                }
                let Some(row) = rows.next().map_err(&step_err)? else { break };
                let mut m = Map::new();
                for (i, name) in names.iter().enumerate() {
                    m.insert(name.clone(), from_sql(row.get_ref(i).map_err(sql_err)?)?);
                }
                out.push(m);
            }
            Ok(out)
        };
        let Some(ms) = timeout_ms else {
            return handle.with(query).map_err(|e| unknown(e, h));
        };
        let result = handle.with(|c| {
            // Timer thread, started only now that this call holds the connection lock (so the deadline
            // is measured from lock acquisition and cannot interrupt another caller's query). It is
            // joined before the lock is released, so a late interrupt cannot hit a later query.
            let (cancel, cancelled) = mpsc::channel::<()>();
            let timer = {
                let handle = Arc::clone(&handle);
                std::thread::spawn(move || {
                    if cancelled.recv_timeout(Duration::from_millis(ms)) == Err(mpsc::RecvTimeoutError::Timeout) {
                        handle.interrupt.interrupt();
                        true
                    } else {
                        false
                    }
                })
            };
            let r = query(c);
            let _ = cancel.send(());
            let fired = timer.join().unwrap_or(false);
            match r {
                Err(ShellError::Sql { .. }) if fired && interrupted.get() => Err(ShellError::QueryTimeout),
                r => r,
            }
        });
        result.map_err(|e| unknown(e, h))
    }

    /// Interrupts any running query on the handle, then closes it. Unknown handle: `UnknownHandle`.
    pub fn close(&self, h: u32) -> Result<(), ShellError> {
        let handle = lock(&self.table).remove(&h).ok_or(ShellError::UnknownHandle { handle: h })?;
        handle.closing.store(true, Ordering::SeqCst);
        // `interrupt` does nothing while a query is still preparing/binding, so keep interrupting until
        // the lock is ours.
        loop {
            handle.interrupt.interrupt();
            match handle.conn.try_lock() {
                Ok(mut g) => break drop(g.take()),
                Err(std::sync::TryLockError::Poisoned(e)) => break drop(e.into_inner().take()),
                Err(std::sync::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(10)),
            }
        }
        Ok(())
    }

    /// App exit: interrupt and close every handle.
    pub fn close_all(&self) {
        let ids: Vec<u32> = lock(&self.table).keys().copied().collect();
        for id in ids {
            let _ = self.close(id);
        }
    }
}

fn unknown(e: ShellError, h: u32) -> ShellError {
    match e {
        ShellError::UnknownHandle { .. } => ShellError::UnknownHandle { handle: h },
        e => e,
    }
}

// ---- Tauri commands: blocking work runs off the async runtime.

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ShellError> + Send + 'static,
) -> Result<T, ShellError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| ShellError::Io { message: e.to_string() })?
}

#[tauri::command]
pub async fn db_open(
    app: State<'_, AppState>,
    db: State<'_, Arc<Db>>,
    path: String,
    mode: Mode,
) -> Result<u32, ShellError> {
    let scope = app.scope().ok();
    let db = Arc::clone(&db);
    blocking(move || db.open(scope.as_ref(), &path, mode)).await
}

#[tauri::command]
pub async fn db_begin(db: State<'_, Arc<Db>>, h: u32) -> Result<(), ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.begin(h)).await
}

#[tauri::command]
pub async fn db_commit(db: State<'_, Arc<Db>>, h: u32) -> Result<(), ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.commit(h)).await
}

#[tauri::command]
pub async fn db_rollback(db: State<'_, Arc<Db>>, h: u32) -> Result<(), ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.rollback(h)).await
}

#[tauri::command]
pub async fn db_exec(db: State<'_, Arc<Db>>, h: u32, sql: String) -> Result<(), ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.exec(h, &sql)).await
}

#[tauri::command]
pub async fn db_run(db: State<'_, Arc<Db>>, h: u32, sql: String, params: Vec<Value>) -> Result<RunResult, ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.run(h, &sql, &params).map(|changes| RunResult { changes })).await
}

#[tauri::command]
pub async fn db_run_many(
    db: State<'_, Arc<Db>>,
    h: u32,
    sql: String,
    rows: Vec<Vec<Value>>,
) -> Result<RunResult, ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.run_many(h, &sql, &rows).map(|changes| RunResult { changes })).await
}

#[tauri::command]
pub async fn db_all(
    db: State<'_, Arc<Db>>,
    h: u32,
    sql: String,
    params: Vec<Value>,
    timeout_ms: Option<u64>,
    max_rows: Option<usize>,
) -> Result<Vec<Row>, ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.all(h, &sql, &params, timeout_ms, max_rows)).await
}

#[tauri::command]
pub async fn db_close(db: State<'_, Arc<Db>>, h: u32) -> Result<(), ShellError> {
    let db = Arc::clone(&db);
    blocking(move || db.close(h)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{ShellError, WorldScope};
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    fn mem() -> (Db, u32) {
        let db = Db::default();
        let h = db.open(None, ":memory:", Mode::ReadWrite).unwrap();
        (db, h)
    }

    fn count(db: &Db, h: u32) -> i64 {
        db.all(h, "SELECT count(*) AS n FROM t", &[], None, None).unwrap()[0]["n"].as_i64().unwrap()
    }

    // Takes roughly one second or more; bounded so it always finishes.
    const SLOW: &str =
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 5000000) SELECT count(*) AS n FROM c";

    const RUNAWAY: &str =
        "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) AS n FROM c";

    #[test]
    fn fts5_unicode61_and_trigram() {
        let (db, h) = mem();
        db.exec(h, "CREATE VIRTUAL TABLE a USING fts5(body, tokenize='unicode61 remove_diacritics 2')").unwrap();
        db.exec(h, "CREATE VIRTUAL TABLE b USING fts5(body, tokenize='trigram')").unwrap();
        db.run(h, "INSERT INTO a(body) VALUES (?)", &[json!("Café harbour")]).unwrap();
        db.run(h, "INSERT INTO b(body) VALUES (?)", &[json!("潮見の港町")]).unwrap();
        let r = db.all(h, "SELECT body FROM a WHERE a MATCH 'cafe'", &[], None, None).unwrap();
        assert_eq!(r[0]["body"], json!("Café harbour"));
        let r = db.all(h, "SELECT body FROM b WHERE b MATCH '見の港'", &[], None, None).unwrap();
        assert_eq!(r[0]["body"], json!("潮見の港町"));
    }

    #[test]
    fn json1() {
        let (db, h) = mem();
        let r = db.all(h, "SELECT json_extract('{\"a\":2}','$.a') AS v", &[], None, None).unwrap();
        assert_eq!(r[0]["v"], json!(2));
    }

    #[test]
    fn readwrite_file_uses_wal() {
        let dir = tempfile::tempdir().unwrap();
        let scope = WorldScope::open(dir.path().to_path_buf()).unwrap();
        let db = Db::default();
        let h = db.open(Some(&scope), "index.db", Mode::ReadWrite).unwrap();
        let r = db.all(h, "PRAGMA journal_mode", &[], None, None).unwrap();
        assert_eq!(r[0]["journal_mode"], json!("wal"));
    }

    #[test]
    fn readonly_rejects_writes() {
        let dir = tempfile::tempdir().unwrap();
        let scope = WorldScope::open(dir.path().to_path_buf()).unwrap();
        let db = Db::default();
        let w = db.open(Some(&scope), "index.db", Mode::ReadWrite).unwrap();
        db.exec(w, "CREATE TABLE t(a)").unwrap();
        db.run(w, "INSERT INTO t VALUES (1)", &[]).unwrap();
        let r = db.open(Some(&scope), "index.db", Mode::ReadOnly).unwrap();
        let err = db.all(r, "INSERT INTO t VALUES (2) RETURNING 1", &[], None, None).unwrap_err();
        assert!(matches!(err, ShellError::Sql { .. }), "{err:?}");
        assert_eq!(count(&db, w), 1);
    }

    #[test]
    fn timeout_interrupts_runaway_query() {
        let (db, h) = mem();
        let t = Instant::now();
        let err = db.all(h, RUNAWAY, &[], Some(500), None).unwrap_err();
        assert!(matches!(err, ShellError::QueryTimeout), "{err:?}");
        assert!(t.elapsed() >= Duration::from_millis(400), "{:?}", t.elapsed());
        assert!(t.elapsed() < Duration::from_millis(1500), "{:?}", t.elapsed());
        let r = db.all(h, "SELECT 1 AS one", &[], None, None).unwrap();
        assert_eq!(r[0]["one"], json!(1));
    }

    #[test]
    fn max_rows_caps_results() {
        let (db, h) = mem();
        let sql = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 5000) SELECT x FROM c";
        assert_eq!(db.all(h, sql, &[], None, Some(1000)).unwrap().len(), 1000);
        assert_eq!(db.all(h, sql, &[], None, None).unwrap().len(), 5000);
    }

    #[test]
    fn run_many_is_atomic() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER UNIQUE)").unwrap();
        let rows = vec![vec![json!(1)], vec![json!(1)], vec![json!(3)]];
        assert!(db.run_many(h, "INSERT INTO t VALUES (?)", &rows).is_err());
        assert_eq!(count(&db, h), 0);
        let ok = db.run_many(h, "INSERT INTO t VALUES (?)", &[vec![json!(1)], vec![json!(2)]]).unwrap();
        assert_eq!(ok, 2);
        assert_eq!(count(&db, h), 2);
    }

    #[test]
    fn run_many_nests_in_explicit_transaction() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a INTEGER UNIQUE)").unwrap();
        db.begin(h).unwrap();
        db.run_many(h, "INSERT INTO t VALUES (?)", &[vec![json!(1)]]).unwrap();
        assert!(db.run_many(h, "INSERT INTO t VALUES (?)", &[vec![json!(2)], vec![json!(1)]]).is_err());
        db.commit(h).unwrap();
        assert_eq!(count(&db, h), 1);
    }

    #[test]
    fn rollback_discards() {
        let (db, h) = mem();
        db.exec(h, "CREATE TABLE t(a)").unwrap();
        db.begin(h).unwrap();
        db.run(h, "INSERT INTO t VALUES (?)", &[json!(1)]).unwrap();
        db.rollback(h).unwrap();
        assert_eq!(count(&db, h), 0);
    }

    #[test]
    fn value_mapping_round_trips() {
        let (db, h) = mem();
        let r = db.all(h, "SELECT ? AS a, ? AS b, ? AS c, ? AS d", &[json!(null), json!(7), json!(1.5), json!("x")], None, None).unwrap();
        assert_eq!(Value::Object(r[0].clone()), json!({"a": null, "b": 7, "c": 1.5, "d": "x"}));
        assert!(db.all(h, "SELECT ?", &[json!({"o": 1})], None, None).is_err());
    }

    #[test]
    fn handles_are_unique_and_unknown_handle_errors() {
        let db = Db::default();
        let a = db.open(None, ":memory:", Mode::ReadWrite).unwrap();
        db.close(a).unwrap();
        let b = db.open(None, ":memory:", Mode::ReadWrite).unwrap();
        assert_ne!(a, b);
        assert!(matches!(db.close(a), Err(ShellError::UnknownHandle { .. })));
        assert!(matches!(db.exec(a, "SELECT 1"), Err(ShellError::UnknownHandle { .. })));
    }

    #[test]
    fn open_without_world_fails_unless_memory() {
        let db = Db::default();
        assert!(matches!(db.open(None, ".purana/index.db", Mode::ReadWrite), Err(ShellError::NoWorld)));
        let dir = tempfile::tempdir().unwrap();
        let scope = WorldScope::open(dir.path().to_path_buf()).unwrap();
        assert!(matches!(db.open(Some(&scope), "../x.db", Mode::ReadWrite), Err(ShellError::OutsideWorld { .. })));
    }

    #[test]
    fn close_during_query_returns_promptly() {
        let (db, h) = mem();
        let db = Arc::new(db);
        let d2 = Arc::clone(&db);
        let t = Instant::now();
        let q = std::thread::spawn(move || d2.all(h, RUNAWAY, &[], None, None));
        std::thread::sleep(Duration::from_millis(300)); // let the query start
        db.close(h).unwrap();
        let res = q.join().unwrap(); // join proves the query thread stopped
        assert!(res.is_err(), "interrupted query must fail");
        assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
        assert!(matches!(db.exec(h, "SELECT 1"), Err(ShellError::UnknownHandle { .. })));
    }

    #[test]
    fn close_all_closes_every_handle() {
        let db = Db::default();
        let a = db.open(None, ":memory:", Mode::ReadWrite).unwrap();
        db.close_all();
        assert!(matches!(db.exec(a, "SELECT 1"), Err(ShellError::UnknownHandle { .. })));
    }

    #[test]
    fn timeout_does_not_start_while_waiting_for_the_lock() {
        let (db, h) = mem();
        let db = Arc::new(db);
        let d2 = Arc::clone(&db);
        let a = std::thread::spawn(move || {
            let t = Instant::now();
            let r = d2.all(h, SLOW, &[], None, None);
            (r, t.elapsed())
        });
        std::thread::sleep(Duration::from_millis(100)); // A holds the lock now
        let b = db.all(h, RUNAWAY, &[], Some(300), None);
        let (ra, took) = a.join().unwrap();
        assert!(took > Duration::from_millis(600), "A must outlast B's timeout: {took:?}");
        assert!(ra.is_ok(), "A must not be interrupted by B's timer: {ra:?}");
        assert!(matches!(b, Err(ShellError::QueryTimeout)), "{b:?}");
    }

    #[test]
    fn close_immediately_after_query_start_never_hangs() {
        for i in 0..50 {
            let (db, h) = mem();
            let db = Arc::new(db);
            let d2 = Arc::clone(&db);
            let t = Instant::now();
            let q = std::thread::spawn(move || d2.all(h, RUNAWAY, &[], None, None));
            db.close(h).unwrap(); // no sleep: may land while the query is still preparing
            assert!(q.join().unwrap().is_err(), "iteration {i}");
            assert!(t.elapsed() < Duration::from_secs(2), "iteration {i}: {:?}", t.elapsed());
        }
    }
}
