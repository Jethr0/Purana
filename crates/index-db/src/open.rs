// SPDX-License-Identifier: AGPL-3.0-or-later
//! Opening connections. Connections are opened only in this file, in named functions.

use rusqlite::config::DbConfig;
use rusqlite::limits::Limit;
use rusqlite::{Connection, OpenFlags};

use crate::error::{DbError, sql_err};

/// Per-connection setup that needs no file: no attached databases, defensive mode on, and no
/// trusted schema, so a tampered schema cannot run unexpected code. Opens nothing.
pub(crate) fn apply_setup(conn: &Connection) -> Result<(), DbError> {
    conn.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)
        .map_err(|e| sql_err(&e))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(|e| sql_err(&e))?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)
        .map_err(|e| sql_err(&e))?;
    conn.execute_batch("PRAGMA trusted_schema = OFF")
        .map_err(|e| sql_err(&e))
}

/// Opens an in-memory database with the setup applied.
#[allow(
    clippy::disallowed_methods,
    reason = "the one place a memory connection is opened; setup follows at once"
)]
pub(crate) fn open_memory_handle() -> Result<Connection, DbError> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
        | OpenFlags::SQLITE_OPEN_CREATE
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_in_memory_with_flags(flags).map_err(|e| sql_err(&e))?;
    apply_setup(&conn)?;
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use crate::IndexDb;
    use serde_json::json;

    fn text(db: &IndexDb, h: u32, sql: &str) -> serde_json::Value {
        db.all_rows(h, sql, &[], None, None, None).unwrap().rows[0][0].clone()
    }

    #[test]
    fn sqlite_version_is_pinned() {
        let db = IndexDb::new(None);
        let h = db.open_memory().unwrap();
        assert_eq!(text(&db, h, "SELECT sqlite_version()"), json!("3.54.1"));
    }

    #[test]
    fn memory_setup_has_no_attach_and_is_defensive() {
        let db = IndexDb::new(None);
        let h = db.open_memory().unwrap();
        let err = db.exec(h, "ATTACH DATABASE ':memory:' AS a").unwrap_err();
        assert!(
            err.to_string().contains("too many attached databases"),
            "{err}"
        );
        assert_eq!(text(&db, h, "PRAGMA trusted_schema"), json!(0));
        // DEFENSIVE blocks writable_schema: the pragma is accepted but has no effect.
        let _ = db.exec(h, "PRAGMA writable_schema = ON");
        assert_eq!(text(&db, h, "PRAGMA writable_schema"), json!(0));
    }

    #[test]
    fn memory_handles_work_with_no_world() {
        let db = IndexDb::new(None);
        let a = db.open_memory().unwrap();
        let b = db.open_memory().unwrap();
        db.exec(a, "CREATE TABLE t(x)").unwrap();
        assert!(
            db.exec(b, "SELECT * FROM t").is_err(),
            "memory handles are independent"
        );
    }
}
