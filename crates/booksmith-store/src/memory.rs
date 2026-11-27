//! Apprentice notebook store: pages, lines, citations, links, FTS,
//! suggestion queue and forward-only `furthest_read`.
//!
//! Rules:
//! - The body is the single authority; `mem_lines`/`mem_citations`/`mem_links`/FTS are
//!   derived from it and rebuilt inside the same transaction on **every** write.
//! - A user line is locked. `add_user_line`/`edit_user_line` are the user path
//!   only; an Apprentice line is born only from `proposals::accept_*`.
//!   This module **offers no** general write path for the `apprentice` author.
//! - Writing the file mirror is not in this crate; on the DB side
//!   `sync_state='db_ahead'` is set first, and after the file is written the caller
//!   seals it with [`mark_in_sync`].
//! - FTS is always filled with `booksmith_core::fold()`; search goes through
//!   the same gate.
//! - Every write leaves `sync_state='db_ahead'`; reconciliation regenerates the file.
//!   So a crash at step 2 does not cause data loss.

use booksmith_core::fold::fold;
use booksmith_core::memory::{
    Citation, CitationSource, LineAuthor, MemoryLine, PageDocument, PageKind, default_rel_path,
    parse_page, sha256_hex, short_hash, slug, validate_rel_path,
};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::StoreError;

/// A `mem_pages` row (including the file-mirror fields).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryPage {
    pub id: String,
    pub kind: String,
    pub slug: String,
    pub title: String,
    pub body_md: String,
    pub abstract_text: Option<String>,
    pub book_id: Option<String>,
    pub rev: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub subkind: Option<String>,
    pub rel_path: Option<String>,
    pub file_hash: Option<String>,
    pub file_mtime_ns: Option<i64>,
    pub sync_state: String,
}

/// A lightweight page row for lists/the side panel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryPageSummary {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub slug: String,
    pub rev: i64,
    pub updated_at: String,
    pub book_id: Option<String>,
    pub sync_state: String,
}

/// A new page. `id`, `created_at` and `updated_at` come from the caller (the store
/// pattern); `slug` and `rel_path` are produced here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMemoryPage {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub subkind: Option<String>,
    pub book_id: Option<String>,
    pub aliases: Vec<String>,
    pub produced_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A new user line. `citations` may be empty (the user's own
/// sentence); if a source is present it is validated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMemoryLine {
    pub text: String,
    pub citations: Vec<Citation>,
}

/// Search result: a page + the best matching line (if any).
#[derive(Debug, Clone, PartialEq)]
pub struct MemorySearchHit {
    pub page_id: String,
    pub title: String,
    pub kind: String,
    pub line_id: Option<String>,
    pub line_text: Option<String>,
    pub rank: f64,
}

const PAGE_COLUMNS: &str = concat!(
    "id, kind, slug, title, body_md, abstract, book_id, rev, created_at, ",
    "updated_at, deleted_at, subkind, rel_path, file_hash, file_mtime_ns, sync_state"
);

/// Creates a new page; empty body, rev 1, `db_ahead`.
pub fn create_page(conn: &mut Connection, page: &NewMemoryPage) -> Result<MemoryPage, StoreError> {
    let tx = conn.transaction()?;
    create_page_in_tx(&tx, page)?;
    tx.commit()?;
    get_page(conn, &page.id)?.ok_or_else(|| StoreError::NotFound(format!("page {}", page.id)))
}

/// Creates a page inside a transaction (suggestion acceptance uses it in the same
/// transaction; the commit belongs to the caller).
pub(crate) fn create_page_in_tx(tx: &Connection, page: &NewMemoryPage) -> Result<(), StoreError> {
    let kind = PageKind::parse(&page.kind)
        .ok_or_else(|| StoreError::Conflict("unknown memory page kind".to_owned()))?;
    let title = page.title.trim();
    if title.is_empty() || title.chars().count() > 300 {
        return Err(StoreError::Conflict(
            "memory page title must be 1..=300 characters".to_owned(),
        ));
    }
    if page.subkind.is_some() && !kind.allows_subkind() {
        return Err(StoreError::Conflict(
            "subkind is only valid for concept pages".to_owned(),
        ));
    }
    if page
        .subkind
        .as_deref()
        .is_some_and(|subkind| subkind.trim().is_empty())
    {
        return Err(StoreError::Conflict("subkind must not be empty".to_owned()));
    }
    if kind == PageKind::Profile {
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM mem_pages WHERE kind = 'profile' AND deleted_at IS NULL)",
            [],
            |row| row.get(0),
        )?;
        if exists {
            return Err(StoreError::Conflict(
                "the profile page already exists".to_owned(),
            ));
        }
    }
    let page_count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM mem_pages WHERE deleted_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    if page_count >= booksmith_core::memory::PAGE_COUNT_LIMIT as i64 {
        return Err(StoreError::Conflict("memory page limit reached".to_owned()));
    }
    let (slug, rel_path) = unique_slug_and_path(tx, kind, title)?;
    let mut document = PageDocument::new(&page.id, kind, title, &page.updated_at);
    document.subkind = page.subkind.clone();
    document.aliases = page.aliases.clone();
    document.produced_by = page.produced_by.clone();
    if let Some(book_id) = &page.book_id {
        require_book(tx, book_id)?;
        document.book_ids.push(book_id.clone());
    }
    let body = document.to_markdown();
    tx.execute(
        "INSERT INTO mem_pages (
            id, kind, slug, title, body_md, abstract, book_id, rev, created_at,
            updated_at, deleted_at, subkind, rel_path, file_hash, file_mtime_ns, sync_state
         ) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, 1, ?7, ?8, NULL, ?9, ?10, NULL, NULL, 'db_ahead')",
        params![
            page.id,
            kind.as_str(),
            slug,
            title,
            body,
            page.book_id,
            page.created_at,
            page.updated_at,
            page.subkind,
            rel_path,
        ],
    )?;
    record_revision(
        tx,
        &page.id,
        1,
        &body,
        "user",
        None,
        page.produced_by.as_deref(),
        &page.created_at,
    )?;
    refresh_fts(tx, &page.id, &document)?;
    refresh_links(tx, &page.id, &document)?;
    repair_all_links(tx)?;
    Ok(())
}

/// Imports a `.md` file added externally by the user as a page
/// (the "file exists, no bs_id" case). `body_md` is the canonical body with front matter
/// added by the caller; `rel_path` is the file's real safe
/// relative path.
pub fn import_external_page(
    conn: &mut Connection,
    id: &str,
    rel_path: &str,
    body_md: &str,
    now: &str,
) -> Result<MemoryPage, StoreError> {
    validate_rel_path(rel_path)
        .map_err(|reason| StoreError::Conflict(format!("unsafe page path: {reason}")))?;
    let mut document = parse_page(body_md)
        .map_err(|error| StoreError::Conflict(format!("external page is invalid: {error}")))?;
    if document.bs_id != id {
        return Err(StoreError::Conflict(
            "external page id does not match".to_owned(),
        ));
    }
    if document.title.trim().is_empty() {
        return Err(StoreError::Conflict(
            "external page has no title".to_owned(),
        ));
    }
    let kind = document.kind;
    let mut slug = slug(&document.title);
    let tx = conn.transaction()?;
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM mem_pages WHERE deleted_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    if count >= booksmith_core::memory::PAGE_COUNT_LIMIT as i64 {
        return Err(StoreError::Conflict("memory page limit reached".to_owned()));
    }
    let taken: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM mem_pages WHERE slug = ?1 OR rel_path = ?2)",
        params![slug, rel_path],
        |row| row.get(0),
    )?;
    if taken {
        let mut suffix = 2;
        loop {
            let candidate = format!("{slug}-{suffix}");
            let taken: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM mem_pages WHERE slug = ?1 OR rel_path = ?2)",
                params![candidate, rel_path],
                |row| row.get(0),
            )?;
            if !taken {
                slug = candidate;
                break;
            }
            suffix += 1;
            if suffix > 500 {
                return Err(StoreError::Conflict("could not allocate slug".to_owned()));
            }
        }
    }
    document.rev = 1;
    document.updated = now.to_owned();
    demote_external_lines(&mut document);
    let body = document.to_markdown();
    if body.len() > booksmith_core::memory::PAGE_SOFT_LIMIT {
        return Err(StoreError::Conflict(
            "external memory page exceeds the 64 KiB limit".to_owned(),
        ));
    }
    tx.execute(
        "INSERT INTO mem_pages (
            id, kind, slug, title, body_md, abstract, book_id, rev, created_at,
            updated_at, deleted_at, subkind, rel_path, file_hash, file_mtime_ns, sync_state
         ) VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, 1, ?6, ?6, NULL, ?7, ?8, NULL, NULL, 'db_ahead')",
        params![
            id,
            kind.as_str(),
            slug,
            document.title,
            body,
            now,
            document.subkind,
            rel_path,
        ],
    )?;
    record_revision(&tx, id, 1, &body, "user", None, None, now)?;
    let indexed = parse_page(&body)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    refresh_fts(&tx, id, &indexed)?;
    refresh_links(&tx, id, &indexed)?;
    repair_all_links(&tx)?;
    tx.commit()?;
    get_page(conn, id)?.ok_or_else(|| StoreError::NotFound(format!("page {id}")))
}

/// **All** lines of an externally supplied file become user lines. Even a seemingly valid
/// `<!--bs a ...-->` marker cannot give birth to an Apprentice line; an outside
/// edit counts as the user anyway (the "fake author marker" threat).
fn demote_external_lines(document: &mut PageDocument) {
    for line in &mut document.lines {
        if line.author != LineAuthor::User || line.user_edited {
            line.author = LineAuthor::User;
            line.user_edited = true;
        }
    }
}

/// Imports a valid page edited externally as a user revision.
/// Title/kind/slug are tied to the file path and so are preserved;
/// lines, aliases and book_ids come from the file. Pending suggestions become `stale`.
/// The write leaves `db_ahead`; the caller regenerates the mirror.
pub fn replace_page_from_external(
    conn: &mut Connection,
    page_id: &str,
    document: &PageDocument,
    now: &str,
) -> Result<MemoryPage, StoreError> {
    let tx = conn.transaction()?;
    let mut page = require_page(&tx, page_id)?;
    if document.bs_id != page.id {
        return Err(StoreError::Conflict(
            "external page id does not match the database".to_owned(),
        ));
    }
    let mut document = document.clone();
    document.kind = PageKind::parse(&page.kind)
        .ok_or_else(|| StoreError::Conflict("stored page kind is invalid".to_owned()))?;
    document.title = page.title.clone();
    document.rev = page.rev;
    document.updated = now.to_owned();
    demote_external_lines(&mut document);
    tx.execute(
        "UPDATE mem_proposals SET status = 'stale', decided_at = ?2
         WHERE status = 'pending' AND page_id = ?1",
        params![page_id, now],
    )?;
    store_document(&tx, &mut page, &document, "user", None, None, now)?;
    tx.commit()?;
    get_page(conn, page_id)?.ok_or_else(|| StoreError::NotFound(format!("page {page_id}")))
}

/// Reads the page (if not deleted).
pub fn get_page(conn: &Connection, id: &str) -> Result<Option<MemoryPage>, StoreError> {
    let sql = format!("SELECT {PAGE_COLUMNS} FROM mem_pages WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_page).optional()?)
}

/// The parsed body; a corrupted DB body gives an explicit error.
pub fn page_document(conn: &Connection, id: &str) -> Result<PageDocument, StoreError> {
    let page = get_page(conn, id)?.ok_or_else(|| StoreError::NotFound(format!("page {id}")))?;
    parse_page(&page.body_md)
        .map_err(|error| StoreError::Conflict(format!("memory page body is invalid: {error}")))
}

/// Non-deleted pages; by kind, then update time (newest first), then id.
pub fn list_pages(
    conn: &Connection,
    kind: Option<&str>,
) -> Result<Vec<MemoryPageSummary>, StoreError> {
    let mut rows = if let Some(kind) = kind {
        let mut stmt = conn.prepare(
            "SELECT id, kind, title, slug, rev, updated_at, book_id, sync_state
             FROM mem_pages WHERE deleted_at IS NULL AND kind = ?1
             ORDER BY updated_at DESC, id",
        )?;
        stmt.query_map(params![kind], row_to_summary)?
            .collect::<Result<Vec<_>, _>>()?
    } else {
        let mut stmt = conn.prepare(
            "SELECT id, kind, title, slug, rev, updated_at, book_id, sync_state
             FROM mem_pages WHERE deleted_at IS NULL
             ORDER BY updated_at DESC, id",
        )?;
        stmt.query_map([], row_to_summary)?
            .collect::<Result<Vec<_>, _>>()?
    };
    rows.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(rows)
}

/// FTS search with `fold()`. At most 200 results; for each result the first line
/// containing the folded terms is chosen.
pub fn search_pages(conn: &Connection, query: &str) -> Result<Vec<MemorySearchHit>, StoreError> {
    let Some(expression) = fts_expression(query) else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT p.id, p.title, p.kind, p.body_md, bm25(mem_pages_fts) AS rank
         FROM mem_pages_fts
         JOIN mem_pages p ON p.id = mem_pages_fts.id
         WHERE mem_pages_fts MATCH ?1 AND p.deleted_at IS NULL
         ORDER BY rank, p.id
         LIMIT 200",
    )?;
    let terms: Vec<String> = fold(query)
        .split(' ')
        .filter(|term| !term.is_empty())
        .map(str::to_owned)
        .collect();
    let rows = stmt
        .query_map(params![expression], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, f64>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut hits = Vec::new();
    for (page_id, title, kind, body, rank) in rows {
        let (line_id, line_text) = parse_page(&body)
            .ok()
            .and_then(|document| {
                document.lines.into_iter().find_map(|line| {
                    let folded = fold(&line.text);
                    terms
                        .iter()
                        .all(|term| folded.contains(term))
                        .then_some((Some(line.line_id), Some(line.text)))
                })
            })
            .unwrap_or((None, None));
        hits.push(MemorySearchHit {
            page_id,
            title,
            kind,
            line_id,
            line_text,
            rank,
        });
    }
    Ok(hits)
}

/// Adds a user line to the page. The Apprentice/stat author **cannot be written** via this path.
pub fn add_user_line(
    conn: &mut Connection,
    page_id: &str,
    line: &NewMemoryLine,
    now: &str,
) -> Result<MemoryLine, StoreError> {
    validate_user_text(&line.text)?;
    let tx = conn.transaction()?;
    let mut page = require_page(&tx, page_id)?;
    let mut document = parse_page(&page.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    for citation in &line.citations {
        validate_citation(&tx, citation)?;
    }
    let line_id = format!(
        "ul_{}",
        short_hash(&format!("{page_id}\0{now}\0{}", line.text))
    );
    let appended = MemoryLine {
        line_id,
        ord: document.lines.len() as i64,
        author: LineAuthor::User,
        user_edited: false,
        text: normalize_line_text(&line.text),
        citations: line.citations.clone(),
    };
    document.lines.push(appended.clone());
    document.renumber();
    page.rev += 1;
    page.updated_at = now.to_owned();
    write_page_document(&tx, &page, &document, "user", None, None, now)?;
    let updated = require_page(&tx, page_id)?;
    let document = parse_page(&updated.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    let saved = document
        .lines
        .last()
        .cloned()
        .ok_or_else(|| StoreError::Conflict("memory line was not written".to_owned()))?;
    tx.commit()?;
    Ok(saved)
}

/// Edits a user line. Editing an Apprentice line hands it to the user
/// and locks it; the Apprentice's own path
/// cannot call this function.
pub fn edit_user_line(
    conn: &mut Connection,
    page_id: &str,
    line_id: &str,
    text: &str,
    citations: Option<Vec<Citation>>,
    now: &str,
) -> Result<MemoryLine, StoreError> {
    validate_user_text(text)?;
    let tx = conn.transaction()?;
    let mut page = require_page(&tx, page_id)?;
    let mut document = parse_page(&page.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    let Some(index) = document
        .lines
        .iter()
        .position(|line| line.line_id == line_id)
    else {
        return Err(StoreError::NotFound(format!("line {line_id}")));
    };
    if let Some(citations) = &citations {
        for citation in citations {
            validate_citation(&tx, citation)?;
        }
    }
    let line = &mut document.lines[index];
    line.text = normalize_line_text(text);
    line.author = LineAuthor::User;
    line.user_edited = false;
    if let Some(citations) = citations {
        line.citations = citations;
    }
    document.renumber();
    page.rev += 1;
    page.updated_at = now.to_owned();
    write_page_document(&tx, &page, &document, "user", None, None, now)?;
    let updated = require_page(&tx, page_id)?;
    let document = parse_page(&updated.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    let saved = document
        .lines
        .get(index)
        .cloned()
        .ok_or_else(|| StoreError::Conflict("memory line was not written".to_owned()))?;
    tx.commit()?;
    Ok(saved)
}

/// Deletes a user line; `not-found` if the line is absent.
pub fn delete_user_line(
    conn: &mut Connection,
    page_id: &str,
    line_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    let mut page = require_page(&tx, page_id)?;
    let mut document = parse_page(&page.body_md)
        .map_err(|error| StoreError::Conflict(format!("page body is invalid: {error}")))?;
    let before = document.lines.len();
    document.lines.retain(|line| line.line_id != line_id);
    if document.lines.len() == before {
        return Err(StoreError::NotFound(format!("line {line_id}")));
    }
    document.renumber();
    page.rev += 1;
    page.updated_at = now.to_owned();
    write_page_document(&tx, &page, &document, "user", None, None, now)?;
    tx.commit()?;
    Ok(())
}

/// The page's backlinks (live pages that link to this page with `[[...]]`).
pub fn backlinks(conn: &Connection, page_id: &str) -> Result<Vec<MemoryPageSummary>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT p.id, p.kind, p.title, p.slug, p.rev, p.updated_at, p.book_id, p.sync_state
         FROM mem_links l
         JOIN mem_pages p ON p.id = l.src_page
         WHERE l.dst_page = ?1 AND p.deleted_at IS NULL
         ORDER BY p.updated_at DESC, p.id",
    )?;
    let rows = stmt
        .query_map(params![page_id], row_to_summary)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The page's outgoing link targets (unresolved ones not included).
pub fn outgoing_links(conn: &Connection, page_id: &str) -> Result<Vec<String>, StoreError> {
    let mut stmt =
        conn.prepare("SELECT dst_page FROM mem_links WHERE src_page = ?1 ORDER BY dst_page, kind")?;
    let rows = stmt
        .query_map(params![page_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Sets the file state to `in_sync`; the hash and mtime are written.
pub fn mark_in_sync(
    conn: &Connection,
    page_id: &str,
    file_hash: &str,
    file_mtime_ns: i64,
) -> Result<(), StoreError> {
    let changed = conn.execute(
        "UPDATE mem_pages SET file_hash = ?2, file_mtime_ns = ?3, sync_state = 'in_sync'
         WHERE id = ?1",
        params![page_id, file_hash, file_mtime_ns],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("page {page_id}")));
    }
    Ok(())
}

/// Writes the reconciliation state (one of 6 states).
pub fn set_sync_state(conn: &Connection, page_id: &str, state: &str) -> Result<(), StoreError> {
    if !booksmith_core::memory::SYNC_STATES.contains(&state) {
        return Err(StoreError::Conflict("unknown sync state".to_owned()));
    }
    let changed = conn.execute(
        "UPDATE mem_pages SET sync_state = ?2 WHERE id = ?1",
        params![page_id, state],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("page {page_id}")));
    }
    Ok(())
}

/// `furthest_read` only moves forward. It writes if there is no current bound;
/// a smaller/equal `ord` changes nothing.
pub fn update_furthest_read(
    conn: &Connection,
    book_id: &str,
    locator_json: &str,
    ord: i64,
) -> Result<bool, StoreError> {
    require_book(conn, book_id)?;
    if ord < 0 {
        return Err(StoreError::Conflict(
            "furthest_read ord must not be negative".to_owned(),
        ));
    }
    let changed = conn.execute(
        "UPDATE reading_progress
            SET furthest_locator_json = ?2, furthest_ord = ?3
          WHERE book_id = ?1 AND (furthest_ord IS NULL OR ?3 > furthest_ord)",
        params![book_id, locator_json, ord],
    )?;
    Ok(changed > 0)
}

/// The `furthest_read` pair; `None` if absent.
pub fn get_furthest_read(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<(String, i64)>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT furthest_locator_json, furthest_ord FROM reading_progress
             WHERE book_id = ?1 AND furthest_ord IS NOT NULL",
            params![book_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                ))
            },
        )
        .optional()?
        .and_then(|(locator, ord)| locator.zip(ord)))
}

/// Does a citation's source really exist and is it within the spoiler limit?
pub fn validate_citation(conn: &Connection, citation: &Citation) -> Result<(), StoreError> {
    match &citation.source {
        CitationSource::Book {
            book_id,
            locator,
            quote_hash,
        } => {
            require_book(conn, book_id)?;
            if locator.is_empty() {
                return Err(StoreError::Conflict(
                    "book citation needs a locator".to_owned(),
                ));
            }
            if quote_hash.len() > 128 {
                return Err(StoreError::Conflict("quote hash is too long".to_owned()));
            }
            if let Some(reveals) = citation.reveals_ord {
                if reveals < 0 {
                    return Err(StoreError::Conflict(
                        "reveals_ord must not be negative".to_owned(),
                    ));
                }
                if let Some((_, furthest)) = get_furthest_read(conn, book_id)?
                    && reveals > furthest
                {
                    return Err(StoreError::Conflict(
                        "citation is beyond furthest_read".to_owned(),
                    ));
                }
            }
        }
        CitationSource::Annotation { annotation_id } => {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM annotations WHERE id = ?1 AND deleted_at IS NULL)",
                params![annotation_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(StoreError::Conflict(format!(
                    "citation annotation {annotation_id} does not exist"
                )));
            }
        }
        CitationSource::Stat { day } => {
            if day.len() < 10 || day.len() > 32 {
                return Err(StoreError::Conflict("invalid stat citation day".to_owned()));
            }
        }
        CitationSource::User => {}
    }
    Ok(())
}

/// The shared path that writes the page and body. Suggestion acceptance and external file import
/// use the same gate.
pub(crate) fn store_document(
    tx: &Connection,
    page: &mut MemoryPage,
    document: &PageDocument,
    author: &str,
    proposal_id: Option<&str>,
    produced_by: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    page.rev += 1;
    page.updated_at = now.to_owned();
    write_page_document(tx, page, document, author, proposal_id, produced_by, now)
}

fn write_page_document(
    tx: &Connection,
    page: &MemoryPage,
    document: &PageDocument,
    author: &str,
    proposal_id: Option<&str>,
    produced_by: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    if !matches!(author, "user" | "apprentice" | "system") {
        return Err(StoreError::Conflict("unknown revision author".to_owned()));
    }
    let mut document = document.clone();
    document.renumber();
    document.renumber_citations();
    let body = document.to_markdown();
    if body.len() > booksmith_core::memory::PAGE_SOFT_LIMIT {
        return Err(StoreError::Conflict(
            "memory page exceeds the 64 KiB limit".to_owned(),
        ));
    }
    // User lines have no marker; the parser derives their id
    // from the text. The index is therefore built **from the canonical body that is written**
    // (so the line id is the same between the DB and the file).
    let indexed = parse_page(&body)
        .map_err(|error| StoreError::Conflict(format!("memory page body is invalid: {error}")))?;
    tx.execute(
        "UPDATE mem_pages SET body_md = ?2, rev = ?3, updated_at = ?4,
            sync_state = 'db_ahead'
         WHERE id = ?1",
        params![page.id, body, page.rev, page.updated_at],
    )?;
    record_revision(
        tx,
        &page.id,
        page.rev,
        &body,
        author,
        proposal_id,
        produced_by,
        now,
    )?;
    tx.execute("DELETE FROM mem_lines WHERE page_id = ?1", params![page.id])?;
    for line in &indexed.lines {
        tx.execute(
            "INSERT INTO mem_lines (page_id, line_id, ord, author, user_edited, text_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                page.id,
                line.line_id,
                line.ord,
                if line.user_edited {
                    "user"
                } else {
                    line.author.as_str()
                },
                i64::from(line.user_edited),
                line.text_hash(),
            ],
        )?;
    }
    tx.execute(
        "DELETE FROM mem_citations WHERE page_id = ?1",
        params![page.id],
    )?;
    for line in &indexed.lines {
        for citation in &line.citations {
            insert_citation(tx, &page.id, citation)?;
        }
    }
    refresh_fts(tx, &page.id, &indexed)?;
    refresh_links(tx, &page.id, &indexed)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn record_revision(
    tx: &Connection,
    page_id: &str,
    rev: i64,
    body: &str,
    author: &str,
    proposal_id: Option<&str>,
    produced_by: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    let id = format!(
        "rv_{}",
        &sha256_hex(format!("{page_id}\0{rev}\0{body}").as_bytes())[..24]
    );
    tx.execute(
        "INSERT OR REPLACE INTO mem_revisions (
            id, page_id, rev, body_md, author, proposal_id, produced_by_json, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            page_id,
            rev,
            body,
            author,
            proposal_id,
            produced_by,
            now
        ],
    )?;
    Ok(())
}

fn insert_citation(tx: &Connection, page_id: &str, citation: &Citation) -> Result<(), StoreError> {
    let (source_kind, book_id, annotation_id, locator_json) = match &citation.source {
        CitationSource::Book {
            book_id, locator, ..
        } => (
            "book",
            Some(book_id.as_str()),
            None,
            citation
                .locator_json
                .clone()
                .or_else(|| Some(format!("{{\"short\":\"{}\"}}", json_escape(locator)))),
        ),
        CitationSource::Annotation { annotation_id } => (
            "annotation",
            None,
            Some(annotation_id.as_str()),
            citation.locator_json.clone(),
        ),
        CitationSource::Stat { .. } => ("stat", None, None, citation.locator_json.clone()),
        CitationSource::User => ("user", None, None, citation.locator_json.clone()),
    };
    let id = format!(
        "ct_{}",
        &sha256_hex(format!("{page_id}\0{}", citation.key).as_bytes())[..24]
    );
    tx.execute(
        "INSERT INTO mem_citations (
            id, page_id, key, source_kind, book_id, annotation_id, locator_json,
            quote, quote_hash, anchored_hash, reveals_ord, verified
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            page_id,
            citation.key,
            source_kind,
            book_id,
            annotation_id,
            locator_json,
            citation.quote,
            citation.quote_hash,
            citation.anchored_hash,
            citation.reveals_ord,
            i64::from(citation.verified),
        ],
    )?;
    Ok(())
}

fn refresh_fts(tx: &Connection, page_id: &str, document: &PageDocument) -> Result<(), StoreError> {
    tx.execute("DELETE FROM mem_pages_fts WHERE id = ?1", params![page_id])?;
    let body = document
        .lines
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    tx.execute(
        "INSERT INTO mem_pages_fts (id, title_f, body_f) VALUES (?1, ?2, ?3)",
        params![page_id, fold(&document.title), fold(&body)],
    )?;
    Ok(())
}

/// When a new page is added, `[[...]]` links that previously could not be resolved
/// are resolved again; the backlink list is consistent after page creation.
fn repair_all_links(tx: &Connection) -> Result<(), StoreError> {
    let mut stmt = tx.prepare("SELECT id, body_md FROM mem_pages WHERE deleted_at IS NULL")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    for (id, body) in rows {
        if let Ok(document) = parse_page(&body) {
            refresh_links(tx, &id, &document)?;
        }
    }
    Ok(())
}

fn refresh_links(
    tx: &Connection,
    page_id: &str,
    document: &PageDocument,
) -> Result<(), StoreError> {
    tx.execute(
        "DELETE FROM mem_links WHERE src_page = ?1",
        params![page_id],
    )?;
    let targets = resolve_targets(tx)?;
    for link in document.wikilinks() {
        let folded = fold(&link.target);
        let by_slug = slug(&link.target);
        let resolved = targets
            .get(&folded)
            .or_else(|| targets.get(&fold(&by_slug)))
            .cloned();
        if let Some(dst) = resolved
            && dst != page_id
        {
            tx.execute(
                "INSERT OR IGNORE INTO mem_links (src_page, dst_page, kind)
                 VALUES (?1, ?2, 'wikilink')",
                params![page_id, dst],
            )?;
        }
    }
    Ok(())
}

/// `fold(slug)`, `fold(title)` and `fold(alias)` -> page id.
fn resolve_targets(
    tx: &Connection,
) -> Result<std::collections::BTreeMap<String, String>, StoreError> {
    let mut stmt =
        tx.prepare("SELECT id, slug, title, body_md FROM mem_pages WHERE deleted_at IS NULL")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut targets = std::collections::BTreeMap::new();
    for (id, page_slug, title, body) in rows {
        targets
            .entry(fold(&page_slug))
            .or_insert_with(|| id.clone());
        targets.entry(fold(&title)).or_insert_with(|| id.clone());
        if let Ok(document) = parse_page(&body) {
            for alias in document.aliases {
                targets.entry(fold(&alias)).or_insert_with(|| id.clone());
            }
        }
    }
    Ok(targets)
}

fn unique_slug_and_path(
    tx: &Connection,
    kind: PageKind,
    title: &str,
) -> Result<(String, String), StoreError> {
    let base = slug(title);
    for attempt in 1..=500 {
        let candidate = if attempt == 1 {
            base.clone()
        } else {
            format!("{base}-{attempt}")
        };
        let rel_path = default_rel_path(kind, &candidate);
        validate_rel_path(&rel_path)
            .map_err(|reason| StoreError::Conflict(format!("unsafe page path: {reason}")))?;
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM mem_pages WHERE slug = ?1 OR rel_path = ?2)",
            params![candidate, rel_path],
            |row| row.get(0),
        )?;
        if !taken {
            return Ok((candidate, rel_path));
        }
    }
    Err(StoreError::Conflict(
        "could not allocate a unique page slug".to_owned(),
    ))
}

pub(crate) fn require_page(conn: &Connection, page_id: &str) -> Result<MemoryPage, StoreError> {
    get_page(conn, page_id)?.ok_or_else(|| StoreError::NotFound(format!("page {page_id}")))
}

fn require_book(conn: &Connection, book_id: &str) -> Result<(), StoreError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
        params![book_id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(StoreError::NotFound(format!("book {book_id}")))
    }
}

fn validate_user_text(text: &str) -> Result<(), StoreError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(StoreError::Conflict(
            "memory line must not be empty".to_owned(),
        ));
    }
    if text.len() > booksmith_core::memory::PAGE_SOFT_LIMIT {
        return Err(StoreError::Conflict("memory line is too large".to_owned()));
    }
    if text.contains(['\n', '\r']) {
        return Err(StoreError::Conflict(
            "memory line must be a single line".to_owned(),
        ));
    }
    Ok(())
}

fn normalize_line_text(text: &str) -> String {
    text.trim().replace(['\r', '\n'], " ")
}

fn fts_expression(query: &str) -> Option<String> {
    let folded = fold(query);
    let terms: Vec<String> = folded
        .split(' ')
        .filter(|term| !term.is_empty())
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

fn row_to_page(row: &Row<'_>) -> rusqlite::Result<MemoryPage> {
    Ok(MemoryPage {
        id: row.get(0)?,
        kind: row.get(1)?,
        slug: row.get(2)?,
        title: row.get(3)?,
        body_md: row.get(4)?,
        abstract_text: row.get(5)?,
        book_id: row.get(6)?,
        rev: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        deleted_at: row.get(10)?,
        subkind: row.get(11)?,
        rel_path: row.get(12)?,
        file_hash: row.get(13)?,
        file_mtime_ns: row.get(14)?,
        sync_state: row.get(15)?,
    })
}

fn row_to_summary(row: &Row<'_>) -> rusqlite::Result<MemoryPageSummary> {
    Ok(MemoryPageSummary {
        id: row.get(0)?,
        kind: row.get(1)?,
        title: row.get(2)?,
        slug: row.get(3)?,
        rev: row.get(4)?,
        updated_at: row.get(5)?,
        book_id: row.get(6)?,
        sync_state: row.get(7)?,
    })
}

fn json_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("memory.db");
        let mut conn = crate::open(&path).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn page(conn: &mut Connection, title: &str) -> MemoryPage {
        create_page(
            conn,
            &NewMemoryPage {
                id: format!("mp_{}", short_hash(title)),
                kind: "concept".to_owned(),
                title: title.to_owned(),
                subkind: Some("idea".to_owned()),
                book_id: None,
                aliases: Vec::new(),
                produced_by: None,
                created_at: "2026-11-11T10:00:00Z".to_owned(),
                updated_at: "2026-11-11T10:00:00Z".to_owned(),
            },
        )
        .expect("create page")
    }

    #[test]
    fn create_add_edit_delete_round_trip_and_db_ahead() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Ahab");
        assert_eq!(page.sync_state, "db_ahead");
        assert_eq!(page.rel_path.as_deref(), Some("kavramlar/ahab.md"));

        let line = add_user_line(
            &mut conn,
            &page.id,
            &NewMemoryLine {
                text: "Kaptan [[Beyaz Balina]] peşinde.".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        assert_eq!(line.author, LineAuthor::User);
        assert_eq!(
            search_pages(&conn, "beyaz").expect("search")[0].page_id,
            page.id
        );

        let edited = edit_user_line(
            &mut conn,
            &page.id,
            &line.line_id,
            "Kaptan intikam peşinde.",
            Some(Vec::new()),
            "2026-11-11T10:02:00Z",
        )
        .expect("edit");
        assert_eq!(edited.author, LineAuthor::User);
        assert!(search_pages(&conn, "intikam").expect("search").len() == 1);
        delete_user_line(&mut conn, &page.id, &edited.line_id, "2026-11-11T10:03:00Z")
            .expect("delete");
        assert!(search_pages(&conn, "intikam").expect("search").is_empty());
        let revisions: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mem_revisions WHERE page_id = ?1",
                params![page.id],
                |row| row.get(0),
            )
            .expect("revisions");
        assert_eq!(revisions, 4, "create + add + edit + delete");
    }

    #[test]
    fn slug_collision_gets_suffix_and_links_resolve() {
        let (_dir, mut conn) = db();
        let first = page(&mut conn, "Işık");
        let second = page(&mut conn, "IŞIK");
        assert_eq!(first.slug, "isik");
        assert_eq!(second.slug, "isik-2");
        add_user_line(
            &mut conn,
            &second.id,
            &NewMemoryLine {
                text: "[[isik]] üzerine".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        assert_eq!(backlinks(&conn, &first.id).expect("backlinks").len(), 1);
    }

    #[test]
    fn turkish_fold_search_matches_all_i_variants() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Işık");
        add_user_line(
            &mut conn,
            &page.id,
            &NewMemoryLine {
                text: "IŞIK, ışık ve İstanbul".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        for query in ["IŞIK", "ışık", "İstanbul", "istanbul", "ISIK"] {
            assert_eq!(
                search_pages(&conn, query).expect("search").len(),
                1,
                "query {query:?}"
            );
        }
    }

    #[test]
    fn future_wikilinks_resolve_when_the_target_page_is_created() {
        let (_dir, mut conn) = db();
        let source = page(&mut conn, "Kaynak");
        add_user_line(
            &mut conn,
            &source.id,
            &NewMemoryLine {
                text: "[[Sonra]] sayfasına bak".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        let target = page(&mut conn, "Sonra");
        assert_eq!(backlinks(&conn, &target.id).expect("backlinks").len(), 1);
    }

    #[test]
    fn external_file_cannot_create_an_apprentice_line() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Dış");
        let mut document = page_document(&conn, &page.id).expect("doc");
        document.lines.push(MemoryLine {
            line_id: "ln_external".to_owned(),
            ord: 0,
            author: LineAuthor::Apprentice,
            user_edited: false,
            text: "dosyadan gelen iddia".to_owned(),
            citations: Vec::new(),
        });
        document.renumber();
        let parsed = parse_page(&document.to_markdown()).expect("parse external");
        assert_eq!(parsed.lines[0].author, LineAuthor::Apprentice);
        replace_page_from_external(&mut conn, &page.id, &parsed, "2026-11-11T10:05:00Z")
            .expect("import");
        let saved = page_document(&conn, &page.id).expect("saved");
        assert_eq!(saved.lines[0].author, LineAuthor::User);
        assert!(!saved.to_markdown().contains("<!--bs a"));
    }

    #[test]
    fn furthest_read_only_moves_forward() {
        let (_dir, conn) = db();
        conn.execute(
            "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status)
             VALUES ('b1', 'C:\\x.pdf', 'c:\\x.pdf', 'x.pdf', 'pdf', 1, 'q', 'X', 'x', 't', 't', 'ok')",
            [],
        )
        .expect("book");
        conn.execute(
            "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, updated_at)
             VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":5}', 'q', 0.1, 't')",
            [],
        )
        .expect("progress");
        assert!(update_furthest_read(&conn, "b1", "p10", 10).expect("forward"));
        assert!(!update_furthest_read(&conn, "b1", "p3", 3).expect("backward ignored"));
        assert_eq!(
            get_furthest_read(&conn, "b1").expect("get"),
            Some(("p10".to_owned(), 10))
        );
    }

    #[test]
    fn search_treats_fts_operators_as_literal_terms() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Arama");
        add_user_line(
            &mut conn,
            &page.id,
            &NewMemoryLine {
                text: "c++ ve \" alıntı".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        assert_eq!(search_pages(&conn, "c++").expect("search").len(), 1);
        assert!(search_pages(&conn, "\"").expect("search").is_empty());
    }

    #[test]
    fn arbitrary_text_cannot_come_from_an_apprentice_path() {
        // The public API has no `author` parameter; this test proves that a user
        // line is always born as `user`.
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Kilit");
        let line = add_user_line(
            &mut conn,
            &page.id,
            &NewMemoryLine {
                text: "benim cümlem".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        assert_eq!(line.author, LineAuthor::User);
        let document = page_document(&conn, &page.id).expect("doc");
        assert_eq!(document.lines[0].author, LineAuthor::User);
    }

    #[test]
    fn citation_is_validated_against_the_library_and_reveals() {
        let (_dir, mut conn) = db();
        conn.execute(
            "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status)
             VALUES ('b1', 'C:\\x.pdf', 'c:\\x.pdf', 'x.pdf', 'pdf', 1, 'q', 'X', 'x', 't', 't', 'ok')",
            [],
        )
        .expect("book");
        let page = page(&mut conn, "Atıf");
        let bad = Citation {
            key: "c1".to_owned(),
            source: CitationSource::Book {
                book_id: "missing".to_owned(),
                locator: "p1".to_owned(),
                quote_hash: String::new(),
            },
            locator_json: None,
            quote: None,
            quote_hash: None,
            anchored_hash: None,
            reveals_ord: None,
            verified: true,
        };
        assert!(validate_citation(&conn, &bad).is_err());
        let page_id = page.id.clone();
        let mut bad_line = NewMemoryLine {
            text: "kaynak".to_owned(),
            citations: vec![bad],
        };
        assert!(add_user_line(&mut conn, &page_id, &bad_line, "t").is_err());
        bad_line.citations[0].source = CitationSource::Book {
            book_id: "b1".to_owned(),
            locator: "p2".to_owned(),
            quote_hash: "q".to_owned(),
        };
        add_user_line(&mut conn, &page_id, &bad_line, "t").expect("valid citation");
    }
}
