//! The "Forget" core and backup scan/cleanup.
//!
//! - Forget a page: `mem_pages/lines/revisions/citations/links/fts`, related
//!   suggestions and the mirror file are cleaned; a content-free
//!   `forgotten` digest is written to `mem_suppress`. The user's text on other pages
//!   does not change; the `[[link]]` text stays.
//! - Forget a line: only that line goes; the page and other lines stay.
//! - On both paths `secure_delete`, a WAL checkpoint and `VACUUM` run
//!   best-effort.
//! - Backups are scanned read-only first; cleanup, **if chosen**, is done on a copy of the backup in the same
//!   directory and put in place with `fsync` + rename.
//!   The user's notes in the backup are not touched.

use std::io::Write;
use std::path::{Path, PathBuf};

use booksmith_core::memory::{parse_page, sha256_hex};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use crate::StoreError;
use crate::memory::{require_page, store_document};

/// Forget receipt; carries no content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForgetReport {
    pub page_id: String,
    pub title: String,
    pub slug: String,
    pub rel_path: Option<String>,
    pub lines: u32,
    pub citations: u32,
    pub revisions: u32,
    pub proposals: u32,
    /// Path (relative) in the file mirror that must be zeroed and deleted.
    pub file_to_remove: bool,
}

/// Trace left in a backup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupTrace {
    pub name: String,
    pub created_at: String,
    pub rows: u32,
}

/// Result of backup cleanup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PurgeReport {
    pub purged: u32,
    pub failed: Vec<String>,
}

/// Forgets the page irreversibly.
pub fn forget_page(
    conn: &mut Connection,
    page_id: &str,
    now: &str,
) -> Result<ForgetReport, StoreError> {
    let _ = now;
    let _ = conn.pragma_update(None, "secure_delete", true);
    let tx = conn.transaction()?;
    let page = require_page(&tx, page_id)?;
    let count = |sql: &str| -> Result<u32, StoreError> {
        let value: i64 = tx.query_row(sql, params![page_id], |row| row.get(0))?;
        Ok(u32::try_from(value).unwrap_or(u32::MAX))
    };
    let report = ForgetReport {
        page_id: page.id.clone(),
        title: page.title.clone(),
        slug: page.slug.clone(),
        rel_path: page.rel_path.clone(),
        lines: count("SELECT COUNT(*) FROM mem_lines WHERE page_id = ?1")?,
        citations: count("SELECT COUNT(*) FROM mem_citations WHERE page_id = ?1")?,
        revisions: count("SELECT COUNT(*) FROM mem_revisions WHERE page_id = ?1")?,
        proposals: count("SELECT COUNT(*) FROM mem_proposals WHERE page_id = ?1")?,
        file_to_remove: page.rel_path.is_some(),
    };
    // Suggestions targeting the same operation may carry content; also clean those that mention the id.
    // The text of other pages does not change.
    tx.execute(
        "DELETE FROM mem_proposals WHERE page_id = ?1 OR ops_json LIKE '%' || ?1 || '%'",
        params![page_id],
    )?;
    tx.execute(
        "DELETE FROM mem_links WHERE src_page = ?1 OR dst_page = ?1",
        params![page_id],
    )?;
    tx.execute("DELETE FROM mem_pages_fts WHERE id = ?1", params![page_id])?;
    tx.execute(
        "UPDATE ai_messages SET content_md = '[unutuldu]', sent_text = NULL,
                citations_json = NULL
         WHERE content_md LIKE '%' || ?1 || '%' OR sent_text LIKE '%' || ?1 || '%'",
        params![page_id],
    )?;
    // CASCADE takes the child rows; for old backups where FKs were off
    // they are also deleted explicitly.
    tx.execute("DELETE FROM mem_lines WHERE page_id = ?1", params![page_id])?;
    tx.execute(
        "DELETE FROM mem_revisions WHERE page_id = ?1",
        params![page_id],
    )?;
    tx.execute(
        "DELETE FROM mem_citations WHERE page_id = ?1",
        params![page_id],
    )?;
    let suppress = format!("forgotten:page:{}", sha256_hex(page.id.as_bytes()));
    let title_key = format!(
        "forgotten:title:{}",
        sha256_hex(booksmith_core::fold::fold(&page.title).as_bytes())
    );
    tx.execute(
        "INSERT INTO mem_suppress (key_hash, reason, until) VALUES (?1, 'forgotten', NULL)
         ON CONFLICT(key_hash) DO UPDATE SET reason = 'forgotten', until = NULL",
        params![suppress],
    )?;
    tx.execute(
        "INSERT INTO mem_suppress (key_hash, reason, until) VALUES (?1, 'forgotten', NULL)
         ON CONFLICT(key_hash) DO UPDATE SET reason = 'forgotten', until = NULL",
        params![title_key],
    )?;
    tx.execute("DELETE FROM mem_pages WHERE id = ?1", params![page_id])?;
    tx.commit()?;
    secure_erase(conn);
    Ok(report)
}

/// Forgets a single line irreversibly. The page stays.
pub fn forget_line(
    conn: &mut Connection,
    page_id: &str,
    line_id: &str,
    now: &str,
) -> Result<ForgetReport, StoreError> {
    let _ = conn.pragma_update(None, "secure_delete", true);
    let tx = conn.transaction()?;
    let mut page = require_page(&tx, page_id)?;
    let mut document = parse_page(&page.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    let before = document.lines.len();
    let Some(index) = document
        .lines
        .iter()
        .position(|line| line.line_id == line_id)
    else {
        return Err(StoreError::NotFound(format!("line {line_id}")));
    };
    let forgotten = document.lines.remove(index);
    let suppress = format!(
        "forgotten:line:{}:{}",
        sha256_hex(page_id.as_bytes()),
        forgotten.text_hash()
    );
    let citations = u32::try_from(forgotten.citations.len()).unwrap_or(u32::MAX);
    document.renumber();
    store_document(&tx, &mut page, &document, "user", None, None, now)?;
    tx.execute(
        "INSERT INTO mem_suppress (key_hash, reason, until) VALUES (?1, 'forgotten', NULL)
         ON CONFLICT(key_hash) DO UPDATE SET reason = 'forgotten', until = NULL",
        params![suppress],
    )?;
    tx.execute(
        "UPDATE mem_proposals SET status = 'stale', decided_at = ?2
         WHERE status = 'pending' AND page_id = ?1",
        params![page_id, now],
    )?;
    tx.commit()?;
    secure_erase(conn);
    Ok(ForgetReport {
        page_id: page_id.to_owned(),
        title: page.title,
        slug: page.slug,
        rel_path: page.rel_path,
        lines: u32::try_from(before.saturating_sub(1)).unwrap_or(u32::MAX),
        citations,
        revisions: 0,
        proposals: 0,
        file_to_remove: false,
    })
}

/// `secure_delete`, WAL checkpoint and VACUUM. A failure does not undo the forgetting;
/// the caller returns the successful report (an honest limit: operating system/SSD
/// remnants are out of scope).
fn secure_erase(conn: &Connection) {
    let _ = conn.pragma_update(None, "secure_delete", true);
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let _ = conn.execute_batch("VACUUM;");
}

/// Scans backups **read-only**. If `token` is given it is also searched in the raw body;
/// the returned row count leaks no content.
pub fn scan_backups(
    backups_dir: &Path,
    page_id: &str,
    token: Option<&str>,
) -> Result<Vec<BackupTrace>, StoreError> {
    let mut traces = Vec::new();
    for file in crate::list_backup_files(backups_dir)? {
        let path = backups_dir.join(&file.name);
        if !safe_backup_name(&file.name) {
            continue;
        }
        let Ok(conn) = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
            continue;
        };
        if !table_exists(&conn, "mem_pages")? {
            continue;
        }
        let rows: i64 = if let Some(token) = token.filter(|value| !value.is_empty()) {
            conn.query_row(
                "SELECT COUNT(*) FROM mem_pages
                 WHERE id = ?1 OR body_md LIKE '%' || ?2 || '%' OR title LIKE '%' || ?2 || '%'",
                params![page_id, token],
                |row| row.get(0),
            )?
        } else {
            conn.query_row(
                "SELECT COUNT(*) FROM mem_pages WHERE id = ?1",
                params![page_id],
                |row| row.get(0),
            )?
        };
        if rows > 0 {
            traces.push(BackupTrace {
                name: file.name,
                created_at: file.created_at,
                rows: u32::try_from(rows).unwrap_or(u32::MAX),
            });
        }
    }
    Ok(traces)
}

/// Cleans a copy of the backups that have traces; the original backup is touched only after a successful
/// `fsync` + rename. The error list carries names, not paths.
pub fn purge_backups(
    backups_dir: &Path,
    page_id: &str,
    token: Option<&str>,
) -> Result<PurgeReport, StoreError> {
    let traces = scan_backups(backups_dir, page_id, token)?;
    let mut purged = 0u32;
    let mut failed = Vec::new();
    for trace in traces {
        if !safe_backup_name(&trace.name) {
            failed.push(trace.name);
            continue;
        }
        match purge_one(backups_dir, &trace.name, page_id, token) {
            Ok(()) => purged += 1,
            Err(_) => failed.push(trace.name),
        }
    }
    Ok(PurgeReport { purged, failed })
}

fn purge_one(
    backups_dir: &Path,
    name: &str,
    page_id: &str,
    token: Option<&str>,
) -> Result<(), StoreError> {
    let original = backups_dir.join(name);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let temp = backups_dir.join(format!(".booksmith-purge-{stamp}.db"));
    let outcome = (|| -> Result<(), StoreError> {
        std::fs::copy(&original, &temp)?;
        let conn = Connection::open(&temp)?;
        conn.pragma_update(None, "secure_delete", true)?;
        if table_exists(&conn, "mem_pages")? {
            conn.execute(
                "DELETE FROM mem_pages_fts WHERE id IN
                    (SELECT id FROM mem_pages WHERE id = ?1
                     OR (?2 IS NOT NULL AND (body_md LIKE '%' || ?2 || '%'
                         OR title LIKE '%' || ?2 || '%')))",
                params![page_id, token],
            )?;
            conn.execute(
                "DELETE FROM mem_lines WHERE page_id IN
                    (SELECT id FROM mem_pages WHERE id = ?1
                     OR (?2 IS NOT NULL AND (body_md LIKE '%' || ?2 || '%'
                         OR title LIKE '%' || ?2 || '%')))",
                params![page_id, token],
            )?;
            conn.execute(
                "DELETE FROM mem_citations WHERE page_id IN
                    (SELECT id FROM mem_pages WHERE id = ?1
                     OR (?2 IS NOT NULL AND (body_md LIKE '%' || ?2 || '%'
                         OR title LIKE '%' || ?2 || '%')))",
                params![page_id, token],
            )?;
            conn.execute(
                "DELETE FROM mem_revisions WHERE page_id IN
                    (SELECT id FROM mem_pages WHERE id = ?1
                     OR (?2 IS NOT NULL AND (body_md LIKE '%' || ?2 || '%'
                         OR title LIKE '%' || ?2 || '%')))",
                params![page_id, token],
            )?;
            conn.execute(
                "DELETE FROM mem_links WHERE src_page = ?1 OR dst_page = ?1",
                params![page_id],
            )?;
            conn.execute(
                "DELETE FROM mem_proposals WHERE page_id = ?1
                 OR (?2 IS NOT NULL AND ops_json LIKE '%' || ?2 || '%')
                 OR ops_json LIKE '%' || ?1 || '%'",
                params![page_id, token],
            )?;
            conn.execute(
                "DELETE FROM mem_pages WHERE id = ?1
                 OR (?2 IS NOT NULL AND (body_md LIKE '%' || ?2 || '%'
                     OR title LIKE '%' || ?2 || '%'))",
                params![page_id, token],
            )?;
        }
        conn.execute_batch("VACUUM;")?;
        drop(conn);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&temp)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, &original)?;
        Ok(())
    })();
    if outcome.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    outcome
}

fn safe_backup_name(name: &str) -> bool {
    name.ends_with(".db")
        && !name.contains(['/', '\\', ':'])
        && !name.contains("..")
        && !name.starts_with('.')
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, StoreError> {
    Ok(conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?1)",
            params![table],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(false))
}

/// Test helper: searches the raw bytes of a file for UTF-8 and UTF-16LE strings.
pub fn raw_bytes_contain(path: &Path, needle: &str) -> std::io::Result<bool> {
    let bytes = std::fs::read(path)?;
    Ok(contains_utf8(&bytes, needle) || contains_utf16le(&bytes, needle))
}

fn contains_utf8(haystack: &[u8], needle: &str) -> bool {
    !needle.is_empty()
        && haystack
            .windows(needle.len())
            .any(|window| window == needle.as_bytes())
}

fn contains_utf16le(haystack: &[u8], needle: &str) -> bool {
    let encoded: Vec<u8> = needle.encode_utf16().flat_map(u16::to_le_bytes).collect();
    !encoded.is_empty()
        && haystack
            .windows(encoded.len())
            .any(|window| window == encoded)
}

/// For zeroing a file in tests: zero the file at the same size, then delete it.
pub fn zero_and_remove(path: &Path) -> std::io::Result<()> {
    if path.is_file() {
        let len = std::fs::metadata(path)?.len();
        let mut file = std::fs::OpenOptions::new().write(true).open(path)?;
        let zeros = vec![0u8; 64 * 1024];
        let mut written = 0u64;
        while written < len {
            let chunk = (len - written).min(zeros.len() as u64) as usize;
            file.write_all(&zeros[..chunk])?;
            written += chunk as u64;
        }
        file.sync_all()?;
        drop(file);
        std::fs::remove_file(path)?;
    }
    Ok(())
}

/// Reads the row count in a backup directly in a test.
pub fn backup_page_rows(path: &Path, page_id: &str) -> Result<u32, StoreError> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !table_exists(&conn, "mem_pages")? {
        return Ok(0);
    }
    let rows: i64 = conn.query_row(
        "SELECT COUNT(*) FROM mem_pages WHERE id = ?1",
        params![page_id],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(rows).unwrap_or(u32::MAX))
}

/// Returns the path of the live DB connection file in a test.
pub fn database_path(conn: &Connection) -> Option<PathBuf> {
    conn.path().map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::get_page;
    use crate::memory::{NewMemoryLine, NewMemoryPage, add_user_line};

    const CANARY: &str = "KANARYA-7f3a-unique";

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = crate::open(&path).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn canary_page(conn: &mut Connection) -> String {
        let page = crate::memory::create_page(
            conn,
            &NewMemoryPage {
                id: "mp_canary0123456789".to_owned(),
                kind: "concept".to_owned(),
                title: "Kanarya".to_owned(),
                subkind: None,
                book_id: None,
                aliases: Vec::new(),
                produced_by: None,
                created_at: "2026-11-11T10:00:00Z".to_owned(),
                updated_at: "2026-11-11T10:00:00Z".to_owned(),
            },
        )
        .expect("page");
        add_user_line(
            conn,
            &page.id,
            &NewMemoryLine {
                text: CANARY.to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("line");
        page.id
    }

    #[test]
    fn forget_page_removes_rows_fts_and_free_pages() {
        let (dir, mut conn) = db();
        let page_id = canary_page(&mut conn);
        let db_path = database_path(&conn).expect("path");
        let report = forget_page(&mut conn, &page_id, "2026-11-11T10:02:00Z").expect("forget");
        assert_eq!(report.lines, 1);
        assert!(report.file_to_remove);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mem_pages WHERE id = ?1",
                params![page_id],
                |row| row.get::<_, i64>(0)
            )
            .expect("count"),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mem_pages_fts WHERE id = ?1",
                params![page_id],
                |row| row.get::<_, i64>(0)
            )
            .expect("fts"),
            0
        );
        for name in ["booksmith.db", "booksmith.db-wal", "booksmith.db-shm"] {
            let path = dir.path().join(name);
            if path.is_file() {
                assert!(
                    !raw_bytes_contain(&path, CANARY).expect("read"),
                    "canary remained in {name}"
                );
            }
        }
        assert!(!raw_bytes_contain(&db_path, CANARY).expect("read db"));
    }

    #[test]
    fn forget_line_removes_only_that_line() {
        let (_dir, mut conn) = db();
        let page_id = canary_page(&mut conn);
        let line_id: String = conn
            .query_row(
                "SELECT line_id FROM mem_lines WHERE page_id = ?1",
                params![page_id],
                |row| row.get(0),
            )
            .expect("line");
        forget_line(&mut conn, &page_id, &line_id, "2026-11-11T10:02:00Z").expect("forget line");
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mem_lines WHERE page_id = ?1",
                params![page_id],
                |row| row.get::<_, i64>(0)
            )
            .expect("lines"),
            0
        );
        assert!(get_page(&conn, &page_id).expect("page").is_some());
        assert!(
            crate::memory::search_pages(&conn, "KANARYA-7f3a-unique")
                .expect("search")
                .is_empty()
        );
    }

    #[test]
    fn backup_scan_finds_then_purge_removes_the_canary() {
        let (dir, mut conn) = db();
        let page_id = canary_page(&mut conn);
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("backups");
        crate::store::backup_on_start(&conn, &backups, 10).expect("backup");
        let traces = scan_backups(&backups, &page_id, Some(CANARY)).expect("scan");
        assert_eq!(traces.len(), 1);
        assert_eq!(traces[0].rows, 1);
        assert!(
            scan_backups(&backups, "mp_other", Some("bulunmaz-kanarya"))
                .expect("scan")
                .is_empty()
        );
        forget_page(&mut conn, &page_id, "2026-11-11T10:02:00Z").expect("forget");
        let purge = purge_backups(&backups, &page_id, Some(CANARY)).expect("purge");
        assert_eq!(purge.purged, 1);
        assert!(purge.failed.is_empty());
        assert!(
            scan_backups(&backups, &page_id, Some(CANARY))
                .expect("scan")
                .is_empty()
        );
        let backup = backups
            .read_dir()
            .expect("read")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|path| path.extension().is_some_and(|ext| ext == "db"))
            .expect("backup db");
        assert!(!raw_bytes_contain(&backup, CANARY).expect("read"));
    }

    #[test]
    fn purge_refuses_a_path_shaped_name() {
        assert!(!safe_backup_name("../x.db"));
        assert!(!safe_backup_name("C:\\x.db"));
        assert!(!safe_backup_name(".hidden.db"));
        assert!(safe_backup_name("booksmith-20261111-100000.db"));
    }
}
