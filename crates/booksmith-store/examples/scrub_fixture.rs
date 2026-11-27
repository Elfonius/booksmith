//! Rewrites **all** absolute paths in a v1 fixture to a synthetic root.
//!
//! Usage (only `scripts/smoke/scrub-v1-fixture.mjs` calls it; the raw database
//! is always processed in the OS temp directory, on a COPY):
//!
//! ```text
//! cargo run -p booksmith-store --example scrub_fixture -- <booksmith.db>
//! ```
//!
//! What it does:
//! 1. The schema version must be 1 (the fixture is deliberately v1; it is not migrated).
//! 2. In every `books` row `file_path` = `C:\bs-fixture\<file_name>` (the file name
//!    must consist of safe characters), `path_key` is recomputed with the **real**
//!    `booksmith_import::path_key`, and `file_id` (the Windows
//!    volume serial number/file index: machine-specific) becomes `NULL`.
//! 3. `cover_path`, `status_detail`, `metadata_json` and ALL other text
//!    columns (including the FTS shadow tables) are scanned for absolute-path patterns;
//!    on a single match it exits with an error **without writing anything** (it is not silently
//!    "fixed": a human must look).
//! 4. `wal_checkpoint(TRUNCATE)` + `VACUUM`: old bytes in free pages
//!    are gone too; no WAL/SHM residue is left.
//!
//! No data values are printed to the output, only table.column locations and counts.

use std::error::Error;
use std::path::Path;

use booksmith_import::path_key;
use rusqlite::Connection;

/// Synthetic root: a name that exists on no real machine and contains no path.
const SYNTHETIC_ROOT: &str = r"C:\bs-fixture";

/// Absolute path / user profile traces (searched in lowercased text).
const FORBIDDEN: [&str; 6] = [":\\", ":/", "users", "appdata", "\\temp", "/temp"];

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args().skip(1);
    let db = args
        .next()
        .ok_or("usage: scrub_fixture <booksmith.db> (a COPY of the raw database)")?;
    if args.next().is_some() {
        return Err("exactly one argument expected".into());
    }
    scrub(Path::new(&db))
}

fn scrub(db: &Path) -> Result<(), Box<dyn Error>> {
    let mut conn = Connection::open(db)?;
    let version: u32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != 1 {
        return Err(format!("fixture must be schema v1, found v{version}").into());
    }
    // We write only the path columns; foreign keys do not change.
    conn.pragma_update(None, "foreign_keys", false)?;

    let tx = conn.transaction()?;
    let rows: Vec<(String, String)> = {
        let mut stmt = tx.prepare("SELECT id, file_name FROM books ORDER BY rowid")?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?
    };
    for (id, file_name) in &rows {
        if file_name.is_empty()
            || !file_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        {
            return Err(format!(
                "book {id}: file_name is not a plain synthetic name; refusing to guess"
            )
            .into());
        }
        let file_path = format!("{SYNTHETIC_ROOT}\\{file_name}");
        tx.execute(
            "UPDATE books SET file_path = ?1, path_key = ?2, file_id = NULL WHERE id = ?3",
            rusqlite::params![file_path, path_key(&file_path), id],
        )?;
    }

    // Scan all text columns (except the two we rewrite).
    let tables: Vec<String> = {
        let mut stmt = tx.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
        stmt.query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?
    };
    let mut scanned = 0_usize;
    let mut hits: Vec<String> = Vec::new();
    for table in &tables {
        let columns: Vec<String> = {
            let mut stmt = tx.prepare(&format!("PRAGMA table_info(\"{table}\")"))?;
            stmt.query_map([], |row| row.get(1))?
                .collect::<Result<_, _>>()?
        };
        for column in &columns {
            if table == "books" && (column == "file_path" || column == "path_key") {
                continue;
            }
            let mut stmt = tx.prepare(&format!(
                "SELECT lower(CAST(\"{column}\" AS TEXT)) FROM \"{table}\" WHERE typeof(\"{column}\") IN ('text')"
            ))?;
            let values = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for value in values {
                scanned += 1;
                let value = value?;
                if FORBIDDEN.iter().any(|needle| value.contains(needle)) {
                    hits.push(format!("{table}.{column}"));
                }
            }
        }
    }
    if !hits.is_empty() {
        hits.sort();
        hits.dedup();
        return Err(format!(
            "absolute-path or user-profile patterns remain in: {} (nothing was written)",
            hits.join(", ")
        )
        .into());
    }
    tx.commit()?;

    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    conn.execute_batch("VACUUM;")?;
    drop(conn);
    println!(
        "scrubbed {} book row(s); scanned {scanned} text value(s); no forbidden pattern remains",
        rows.len()
    );
    Ok(())
}
