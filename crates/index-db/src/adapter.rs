// SPDX-License-Identifier: AGPL-3.0-or-later
//! `core_ports::Database` over `IndexDb`, and the in-memory test database.

use std::sync::Arc;

use core_ports::{
    CoreError, Database, DbCode, DbConnection, InterruptHandle, Mode, QueryLimits, Rows, Value,
};
use serde_json::Number;

use crate::{DbError, HandleId, IndexDb, IndexInterrupt};

/// Maps an `index-db` error to a `CoreError` by code.
fn core_err(e: DbError) -> CoreError {
    let detail = e.to_string();
    let code = match e {
        DbError::NoWorld => return CoreError::NoWorld,
        DbError::Io(_) => return CoreError::Io { detail },
        DbError::WriterBusy => DbCode::WriterBusy,
        DbError::Denied => DbCode::Denied,
        DbError::QueryTimeout => DbCode::QueryTimeout,
        DbError::IntegerOutOfRange => DbCode::IntegerOutOfRange,
        DbError::UnknownHandle => DbCode::UnknownHandle,
        DbError::Sql(_) => DbCode::Sql,
    };
    CoreError::Db { code, detail }
}

fn sql_error(detail: &str) -> CoreError {
    CoreError::Db {
        code: DbCode::Sql,
        detail: detail.to_owned(),
    }
}

fn to_json(v: &Value) -> Result<serde_json::Value, CoreError> {
    Ok(match v {
        Value::Null => serde_json::Value::Null,
        Value::Integer(i) => serde_json::Value::from(*i),
        Value::Real(f) => serde_json::Value::Number(
            Number::from_f64(*f).ok_or_else(|| sql_error("a real parameter must be finite"))?,
        ),
        Value::Text(s) => serde_json::Value::String(s.clone()),
        Value::Blob(_) => return Err(sql_error("blob parameters are not supported")),
    })
}

fn to_json_all(vals: &[Value]) -> Result<Vec<serde_json::Value>, CoreError> {
    vals.iter().map(to_json).collect()
}

fn from_json(v: serde_json::Value) -> Result<Value, CoreError> {
    Ok(match v {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Number(n) => match n.as_i64() {
            Some(i) => Value::Integer(i),
            None => Value::Real(n.as_f64().ok_or_else(|| sql_error("unsupported number"))?),
        },
        serde_json::Value::String(s) => Value::Text(s),
        serde_json::Value::Bool(_) | serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
            return Err(sql_error("unsupported result value"));
        }
    })
}

/// The `Database` adapter over a handle table.
pub struct IndexDatabase {
    db: Arc<IndexDb>,
}

impl IndexDatabase {
    #[must_use]
    pub fn new(db: Arc<IndexDb>) -> Self {
        Self { db }
    }

    fn connection(&self, handle: HandleId) -> IndexConnection {
        IndexConnection {
            db: Arc::clone(&self.db),
            handle,
        }
    }
}

impl Database for IndexDatabase {
    type Conn = IndexConnection;

    /// File handles arrive with the index-db open path; until then this adapter has none to give.
    fn open_index(&self, _mode: Mode) -> Result<IndexConnection, CoreError> {
        Err(CoreError::Io {
            detail: "the index file open path is not wired yet".into(),
        })
    }

    fn open_memory(&self) -> Result<IndexConnection, CoreError> {
        let handle = self.db.open_memory().map_err(core_err)?;
        Ok(self.connection(handle))
    }

    fn reset_index(&self) -> Result<(), CoreError> {
        Err(CoreError::Io {
            detail: "the index file open path is not wired yet".into(),
        })
    }
}

/// One open handle. Dropping it closes the handle.
pub struct IndexConnection {
    db: Arc<IndexDb>,
    handle: HandleId,
}

struct Interrupter(IndexInterrupt);

impl InterruptHandle for Interrupter {
    fn interrupt(&self) {
        self.0.interrupt();
    }
}

/// Interrupts nothing: the handle is already gone.
struct Closed;

impl InterruptHandle for Closed {
    fn interrupt(&self) {}
}

impl DbConnection for IndexConnection {
    fn exec(&self, sql: &str) -> Result<(), CoreError> {
        self.db.exec(self.handle, sql).map_err(core_err)
    }

    fn run(&self, sql: &str, params: &[Value]) -> Result<u64, CoreError> {
        let params = to_json_all(params)?;
        self.db.run(self.handle, sql, &params).map_err(core_err)
    }

    fn run_many(&self, sql: &str, rows: &[Vec<Value>]) -> Result<u64, CoreError> {
        // Empty rows succeed before the handle is touched, even on a read-only handle (TS
        // ReadOnlyConnection.runMany always throws).
        if rows.is_empty() {
            return Ok(0);
        }
        let rows = rows
            .iter()
            .map(|r| to_json_all(r))
            .collect::<Result<Vec<_>, _>>()?;
        self.db.run_many(self.handle, sql, &rows).map_err(core_err)
    }

    fn all(&self, sql: &str, params: &[Value], limits: QueryLimits) -> Result<Rows, CoreError> {
        let params = to_json_all(params)?;
        let set = self
            .db
            .all_rows(
                self.handle,
                sql,
                &params,
                limits.timeout_ms.map(u64::from),
                limits
                    .max_rows
                    .map(|n| usize::try_from(n).unwrap_or(usize::MAX)),
                limits
                    .max_bytes
                    .map(|n| usize::try_from(n).unwrap_or(usize::MAX)),
            )
            .map_err(core_err)?;
        let rows = set
            .rows
            .into_iter()
            .map(|row| row.into_iter().map(from_json).collect())
            .collect::<Result<Vec<Vec<Value>>, _>>()?;
        Ok(Rows {
            columns: set.columns,
            rows,
        })
    }

    fn interrupt_handle(&self) -> Box<dyn InterruptHandle> {
        match self.db.interrupt_handle(self.handle) {
            Ok(i) => Box::new(Interrupter(i)),
            Err(_) => Box::new(Closed),
        }
    }

    fn transaction<T>(
        &self,
        f: impl FnOnce(&Self) -> Result<T, CoreError>,
    ) -> Result<T, CoreError> {
        self.db.begin(self.handle).map_err(core_err)?;
        // A panic in `f` unwinds through here: roll back so the connection is not left in BEGIN.
        let mut guard = RollbackOnDrop {
            db: &self.db,
            handle: self.handle,
            armed: true,
        };
        let out = f(self);
        guard.armed = false;
        match out {
            Ok(v) => match self.db.commit(self.handle) {
                Ok(()) => Ok(v),
                Err(e) => {
                    let _ = self.db.rollback(self.handle);
                    Err(core_err(e))
                }
            },
            Err(e) => {
                let _ = self.db.rollback(self.handle);
                Err(e)
            }
        }
    }

    fn close(self) -> Result<(), CoreError> {
        // `Drop` runs next and finds the handle gone, which it ignores.
        self.db.close(self.handle).map_err(core_err)
    }
}

struct RollbackOnDrop<'a> {
    db: &'a Arc<IndexDb>,
    handle: HandleId,
    armed: bool,
}

impl Drop for RollbackOnDrop<'_> {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.db.rollback(self.handle);
        }
    }
}

impl Drop for IndexConnection {
    fn drop(&mut self) {
        let _ = self.db.close(self.handle);
    }
}

/// The in-memory `Database` for tests (spec D-16 item 2). Every read-write `open_index` returns a
/// fresh, empty in-memory database; a read-only `open_index` is refused; `reset_index` does nothing.
#[cfg(feature = "test-support")]
pub struct MemoryDatabase {
    inner: IndexDatabase,
}

#[cfg(feature = "test-support")]
impl MemoryDatabase {
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: IndexDatabase::new(Arc::new(IndexDb::new(None))),
        }
    }
}

#[cfg(feature = "test-support")]
impl Default for MemoryDatabase {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(feature = "test-support")]
impl Database for MemoryDatabase {
    type Conn = IndexConnection;

    fn open_index(&self, mode: Mode) -> Result<IndexConnection, CoreError> {
        match mode {
            Mode::ReadWrite => self.inner.open_memory(),
            Mode::ReadOnly => Err(CoreError::Db {
                code: DbCode::Denied,
                detail: "an in-memory index cannot be opened read-only".into(),
            }),
        }
    }

    fn open_memory(&self) -> Result<IndexConnection, CoreError> {
        self.inner.open_memory()
    }

    fn reset_index(&self) -> Result<(), CoreError> {
        Ok(())
    }
}
