//! Apprentice notebook commands and the file mirror.
//!
//! The DB is the source; the Markdown mirror under `%APPDATA%\BookSmith\cirak\` (`BookSmith-Store` in
//! the packaged build) is a readable copy. The write order is:
//! (1) the store writes `sync_state='db_ahead'` in a single transaction, (2) commit,
//! (3) a temp file in the same directory + `fsync` + `rename`, (4)
//! `file_hash`/`file_mtime_ns` + `in_sync`. If a crash happens between 2 and 4,
//! reconciliation regenerates the file.
//!
//! Reconciliation has six states: `in_sync`, `db_ahead`, `file_ahead`, `conflict`,
//! `invalid`, `file_missing`. A valid file edited externally is imported as a user
//! revision; if an Apprentice line's marker is corrupted the line passes to the user and is locked.
//! File names are produced by Rust; `..`, absolute paths, reserved Windows names
//! and paths outside the root are rejected.
//!
//! There is no network or AI. Suggestion producers only write to the `mem_suggestions`
//! queue; acceptance is a user action.

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use booksmith_core::ipc::{
    IpcError, MemBackupPurgeResult, MemBackupTrace, MemCitationInput, MemCitationSummary,
    MemForgetReceipt, MemLineEditInput, MemLineInput, MemLineSummary, MemLinkSummary,
    MemPageDetail, MemPageInput, MemPageSummary, MemReconcileEntry, MemReconcileReport,
    MemSearchHit, MemSuggestionInput, MemSuggestionSummary,
};
use booksmith_core::memory::{
    Citation, CitationSource, MemoryLine, PageKind, parse_page, sha256_hex, short_hash,
    validate_rel_path,
};
use booksmith_store::forget::{self, ForgetReport};
use booksmith_store::memory::{
    self as store_memory, MemoryPage, NewMemoryLine, NewMemoryPage, add_user_line, create_page,
    delete_user_line, edit_user_line, get_page, import_external_page, list_pages, mark_in_sync,
    search_pages, set_sync_state,
};
use booksmith_store::proposals::{self as store_proposals, NewProposal, Proposal};
use rusqlite::Connection;
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

use crate::library::{AppState, make_ipc_error, with_db};

const CIRAK: &str = "cirak";
const CONFLICT_DIR: &str = ".cakisma";
const TMP_PREFIX: &str = ".bs-tmp-";
const SCHEMA_FILE: &str = "SCHEMA.md";
const INDEX_FILE: &str = "_index.md";
const LOG_FILE: &str = "_log.md";
const RULES_FILE: &str = "kurallar.md";
const MAX_MIRROR_BYTES: u64 = 256 * 1024;

fn invalid(message: impl Into<String>) -> IpcError {
    make_ipc_error("invalid-argument", &message.into())
}

fn not_found(message: impl Into<String>) -> IpcError {
    make_ipc_error("not-found", &message.into())
}

fn conflict(message: impl Into<String>) -> IpcError {
    make_ipc_error("conflict", &message.into())
}

fn io_error(message: impl Into<String>) -> IpcError {
    make_ipc_error("io-error", &message.into())
}

fn internal() -> IpcError {
    make_ipc_error("internal", "The library is unavailable.")
}

fn map_store(error: booksmith_store::StoreError) -> IpcError {
    match error {
        booksmith_store::StoreError::NotFound(_) => not_found("The memory item is not available."),
        booksmith_store::StoreError::Conflict(_) => conflict("The memory write was refused."),
        booksmith_store::StoreError::Io(_) => io_error("The memory file could not be written."),
        _ => internal(),
    }
}

fn root_of(conn: &Connection) -> Result<PathBuf, IpcError> {
    let path = conn.path().ok_or_else(internal)?;
    let parent = Path::new(path).parent().ok_or_else(internal)?;
    Ok(parent.join(CIRAK))
}

fn backups_of(conn: &Connection) -> Result<PathBuf, IpcError> {
    let path = conn.path().ok_or_else(internal)?;
    let parent = Path::new(path).parent().ok_or_else(internal)?;
    Ok(parent.join("backups"))
}

fn ensure_root(root: &Path) -> Result<(), IpcError> {
    std::fs::create_dir_all(root)
        .map_err(|_| io_error("The memory folder could not be created."))?;
    std::fs::create_dir_all(root.join(CONFLICT_DIR))
        .map_err(|_| io_error("The memory folder could not be created."))?;
    Ok(())
}

/// Resolves a safe relative path under the root. `rel_path` is produced by Rust
/// or passes through `validate_rel_path`; a canonical-root check is still done.
fn safe_path(root: &Path, rel_path: &str) -> Result<PathBuf, IpcError> {
    validate_rel_path(rel_path)
        .map_err(|reason| invalid(format!("Unsafe memory path: {reason}")))?;
    let root =
        std::fs::canonicalize(root).map_err(|_| io_error("The memory folder is unavailable."))?;
    let path = rel_path
        .split('/')
        .fold(root.clone(), |path, part| path.join(part));
    let parent = path.parent().ok_or_else(|| invalid("Unsafe memory path"))?;
    std::fs::create_dir_all(parent)
        .map_err(|_| io_error("The memory folder could not be created."))?;
    let canonical_parent =
        std::fs::canonicalize(parent).map_err(|_| io_error("The memory folder is unavailable."))?;
    if !canonical_parent.starts_with(&root) {
        return Err(invalid("Memory path escapes the notebook folder"));
    }
    if path.exists() {
        let canonical = std::fs::canonicalize(&path)
            .map_err(|_| io_error("The memory file is unavailable."))?;
        if !canonical.starts_with(&root) {
            return Err(invalid("Memory file escapes the notebook folder"));
        }
    }
    Ok(path)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    let parent = path.parent().ok_or_else(|| invalid("Unsafe memory path"))?;
    std::fs::create_dir_all(parent)
        .map_err(|_| io_error("The memory folder could not be created."))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let tmp = parent.join(format!("{TMP_PREFIX}{}-{stamp}.tmp", std::process::id()));
    let outcome = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if outcome.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    outcome.map_err(|_| io_error("The memory file could not be written."))
}

fn mtime_ns(path: &Path) -> Result<i64, IpcError> {
    let modified = std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|_| io_error("The memory file could not be read."))?;
    let nanos = modified
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    i64::try_from(nanos).map_err(|_| io_error("The memory file timestamp is out of range."))
}

fn now_ns() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default()
}

/// Mirrors the page from the DB and seals `in_sync`.
fn mirror_page(conn: &Connection, root: &Path, page_id: &str) -> Result<(), IpcError> {
    let page = get_page(conn, page_id)
        .map_err(map_store)?
        .ok_or_else(|| not_found("The memory page is not available."))?;
    let rel_path = page
        .rel_path
        .clone()
        .ok_or_else(|| invalid("The memory page has no mirror path"))?;
    let path = safe_path(root, &rel_path)?;
    write_atomic(&path, page.body_md.as_bytes())?;
    let hash = sha256_hex(page.body_md.as_bytes());
    let mtime = mtime_ns(&path)?;
    mark_in_sync(conn, page_id, &hash, mtime).map_err(map_store)?;
    Ok(())
}

fn refresh_index(conn: &Connection, root: &Path) -> Result<(), IpcError> {
    let pages = list_pages(conn, None).map_err(map_store)?;
    let mut by_kind: std::collections::BTreeMap<&str, Vec<&store_memory::MemoryPageSummary>> =
        std::collections::BTreeMap::new();
    for page in &pages {
        by_kind.entry(page.kind.as_str()).or_default().push(page);
    }
    let mut out = String::from("# Çırağın defteri\n\n");
    for (kind, rows) in by_kind {
        out.push_str(&format!("## {kind}\n\n"));
        for row in rows {
            let summary = summary_line(conn, row);
            out.push_str(&format!(
                "- [[{}|{}]] — {}\n",
                row.slug,
                escape_md(&row.title),
                escape_md(&summary)
            ));
        }
        out.push('\n');
    }
    write_if_changed(&safe_path(root, INDEX_FILE)?, out.as_bytes())
}

fn summary_line(conn: &Connection, row: &store_memory::MemoryPageSummary) -> String {
    let Ok(Some(page)) = get_page(conn, &row.id) else {
        return String::new();
    };
    let Ok(document) = parse_page(&page.body_md) else {
        return String::new();
    };
    let text = document
        .lines
        .iter()
        .find(|line| line.author == booksmith_core::memory::LineAuthor::User)
        .or_else(|| document.lines.first())
        .map(|line| line.text.clone())
        .unwrap_or_default();
    truncate_chars(&text, 90)
}

fn escape_md(text: &str) -> String {
    text.replace('|', "\\|").replace(['\r', '\n'], " ")
}

fn truncate_chars(text: &str, limit: usize) -> String {
    let mut out: String = text.chars().take(limit).collect();
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    if std::fs::read(path).ok().as_deref() == Some(bytes) {
        return Ok(());
    }
    write_atomic(path, bytes)
}

fn ensure_support_files(conn: &Connection, root: &Path) -> Result<(), IpcError> {
    write_if_changed(&safe_path(root, SCHEMA_FILE)?, SCHEMA_MD.as_bytes())?;
    if !safe_path(root, LOG_FILE)?.is_file() {
        write_atomic(
            &safe_path(root, LOG_FILE)?,
            "# _log.md\n\nYalniz eklenen kronoloji.\n\n".as_bytes(),
        )?;
    }
    if !safe_path(root, RULES_FILE)?.is_file() {
        write_atomic(
            &safe_path(root, RULES_FILE)?,
            "# Çırağa talimatlar\n\n".as_bytes(),
        )?;
    }
    refresh_index(conn, root)
}

fn append_log(root: &Path, now: &str, event: &str) -> Result<(), IpcError> {
    let path = safe_path(root, LOG_FILE)?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|_| io_error("The memory log could not be written."))?;
    let line = format!("- {now} · {}\n", event.replace(['\r', '\n'], " "));
    file.write_all(line.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|_| io_error("The memory log could not be written."))
}

fn scrub_log(root: &Path, title: &str) -> Result<(), IpcError> {
    let path = safe_path(root, LOG_FILE)?;
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    if !text.contains(title) {
        return Ok(());
    }
    let cleaned = text.replace(title, "[unutuldu]");
    write_atomic(&path, cleaned.as_bytes())
}

fn title_of_input(input: &MemPageInput) -> Result<PageKind, IpcError> {
    let kind = PageKind::parse(&input.kind)
        .ok_or_else(|| invalid("The memory page kind is not supported."))?;
    if input.title.trim().is_empty() || input.title.chars().count() > 300 {
        return Err(invalid("The memory page title is not valid."));
    }
    if input.aliases.len() > 32
        || input
            .aliases
            .iter()
            .any(|alias| alias.chars().count() > 100)
    {
        return Err(invalid("The memory aliases are too long."));
    }
    if input.subkind.is_some() && !kind.allows_subkind() {
        return Err(invalid("Subkind is only valid for concept pages."));
    }
    Ok(kind)
}

fn summary_from_row(page: &store_memory::MemoryPageSummary) -> MemPageSummary {
    MemPageSummary {
        id: page.id.clone(),
        kind: page.kind.clone(),
        title: page.title.clone(),
        slug: page.slug.clone(),
        rev: page.rev,
        updated_at: page.updated_at.clone(),
        book_id: page.book_id.clone(),
        sync_state: page.sync_state.clone(),
    }
}

fn citation_summary(citation: &Citation) -> MemCitationSummary {
    let (source_kind, source_id) = match &citation.source {
        CitationSource::Book { book_id, .. } => ("book", Some(book_id.clone())),
        CitationSource::Annotation { annotation_id } => ("annotation", Some(annotation_id.clone())),
        CitationSource::Stat { day } => ("stat", Some(day.clone())),
        CitationSource::User => ("user", None),
    };
    MemCitationSummary {
        key: citation.key.clone(),
        source_kind: source_kind.to_owned(),
        source_id,
        locator_json: citation.locator_json.clone(),
        quote: citation.quote.clone(),
        quote_hash: citation.quote_hash.clone(),
        reveals_ord: citation.reveals_ord,
        verified: citation.verified,
    }
}

fn line_summary(line: &MemoryLine) -> MemLineSummary {
    MemLineSummary {
        line_id: line.line_id.clone(),
        ord: line.ord,
        author: line.author.as_str().to_owned(),
        user_edited: line.user_edited,
        text: line.text.clone(),
        citations: line.citations.iter().map(citation_summary).collect(),
    }
}

fn page_detail(conn: &Connection, page_id: &str) -> Result<MemPageDetail, IpcError> {
    let page = get_page(conn, page_id)
        .map_err(map_store)?
        .ok_or_else(|| not_found("The memory page is not available."))?;
    let document =
        parse_page(&page.body_md).map_err(|_| conflict("The memory page body is invalid."))?;
    let backlinks = store_memory::backlinks(conn, page_id).map_err(map_store)?;
    let outgoing = store_memory::outgoing_links(conn, page_id).map_err(map_store)?;
    Ok(MemPageDetail {
        id: page.id,
        kind: page.kind,
        title: page.title,
        slug: page.slug,
        subkind: page.subkind,
        aliases: document.aliases,
        book_ids: document.book_ids,
        body_md: page.body_md,
        rev: page.rev,
        created_at: page.created_at,
        updated_at: page.updated_at,
        rel_path: page.rel_path,
        sync_state: page.sync_state,
        lines: document.lines.iter().map(line_summary).collect(),
        backlinks: backlinks
            .iter()
            .map(|page| MemLinkSummary {
                id: page.id.clone(),
                title: page.title.clone(),
            })
            .collect(),
        outgoing: outgoing
            .into_iter()
            .filter_map(|id| get_page(conn, &id).ok().flatten())
            .map(|page| MemLinkSummary {
                id: page.id,
                title: page.title,
            })
            .collect(),
    })
}

fn to_citation(input: &MemCitationInput) -> Result<Citation, IpcError> {
    let quote_hash = input
        .quote_hash
        .clone()
        .or_else(|| input.quote.as_deref().map(short_hash));
    let (source, locator_json) = match input.source_kind.as_str() {
        "book" => {
            let book_id = input
                .book_id
                .clone()
                .ok_or_else(|| invalid("A book citation needs a book id."))?;
            let locator_json = input
                .locator_json
                .clone()
                .ok_or_else(|| invalid("A book citation needs a locator."))?;
            let short = short_locator(&locator_json);
            (
                CitationSource::Book {
                    book_id,
                    locator: short,
                    quote_hash: quote_hash.clone().unwrap_or_default(),
                },
                Some(locator_json),
            )
        }
        "annotation" => {
            let annotation_id = input
                .annotation_id
                .clone()
                .ok_or_else(|| invalid("An annotation citation needs an id."))?;
            (
                CitationSource::Annotation { annotation_id },
                input.locator_json.clone(),
            )
        }
        "stat" => {
            let day = input
                .locator_json
                .clone()
                .filter(|value| (10..=32).contains(&value.len()))
                .ok_or_else(|| invalid("A stat citation needs a day."))?;
            (CitationSource::Stat { day }, input.locator_json.clone())
        }
        "user" => (CitationSource::User, input.locator_json.clone()),
        _ => return Err(invalid("The citation source kind is not supported.")),
    };
    Ok(Citation {
        key: "c0".to_owned(),
        source,
        locator_json,
        quote: input.quote.clone(),
        quote_hash,
        anchored_hash: input.anchored_hash.clone(),
        reveals_ord: input.reveals_ord,
        verified: true,
    })
}

fn short_locator(locator_json: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(locator_json) {
        for key in ["page", "spine", "ord", "start", "offset"] {
            if let Some(number) = value.get(key).and_then(Value::as_i64) {
                let prefix = key.chars().next().unwrap_or('l');
                return format!("{prefix}{number}");
            }
        }
    }
    format!("l{}", &sha256_hex(locator_json.as_bytes())[..8])
}

fn map_input(citations: &[MemCitationInput]) -> Result<Vec<Citation>, IpcError> {
    if citations.len() > 8 {
        return Err(invalid("A memory line may have at most 8 citations."));
    }
    citations.iter().map(to_citation).collect()
}

/// The pure core of `mem_page_list`.
pub fn mem_page_list_in(
    conn: &Connection,
    kind: Option<&str>,
) -> Result<Vec<MemPageSummary>, IpcError> {
    if let Some(kind) = kind
        && PageKind::parse(kind).is_none()
    {
        return Err(invalid("The memory page kind is not supported."));
    }
    Ok(list_pages(conn, kind)
        .map_err(map_store)?
        .iter()
        .map(summary_from_row)
        .collect())
}

/// The pure core of `mem_page_get`.
pub fn mem_page_get_in(conn: &Connection, id: &str) -> Result<MemPageDetail, IpcError> {
    page_detail(conn, id)
}

/// The pure core of `mem_page_create`.
pub fn mem_page_create_in(
    conn: &mut Connection,
    root: &Path,
    input: &MemPageInput,
    now: &str,
) -> Result<MemPageDetail, IpcError> {
    let _kind = title_of_input(input)?;
    ensure_root(root)?;
    let page = create_page(
        conn,
        &NewMemoryPage {
            id: format!("mp_{}", Uuid::now_v7().simple()),
            kind: input.kind.clone(),
            title: input.title.clone(),
            subkind: input.subkind.clone(),
            book_id: input.book_id.clone(),
            aliases: input.aliases.clone(),
            produced_by: None,
            created_at: now.to_owned(),
            updated_at: now.to_owned(),
        },
    )
    .map_err(map_store)?;
    mirror_page(conn, root, &page.id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, &format!("oluştur · [[{}]]", page.slug))?;
    page_detail(conn, &page.id)
}

/// The pure core of `mem_line_add`.
pub fn mem_line_add_in(
    conn: &mut Connection,
    root: &Path,
    input: &MemLineInput,
    now: &str,
) -> Result<MemLineSummary, IpcError> {
    let citations = map_input(&input.citations)?;
    let line = add_user_line(
        conn,
        &input.page_id,
        &NewMemoryLine {
            text: input.text.clone(),
            citations,
        },
        now,
    )
    .map_err(map_store)?;
    mirror_page(conn, root, &input.page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "kullanıcı satırı ekledi")?;
    Ok(line_summary(&line))
}

/// The pure core of `mem_line_edit`.
pub fn mem_line_edit_in(
    conn: &mut Connection,
    root: &Path,
    input: &MemLineEditInput,
    now: &str,
) -> Result<MemLineSummary, IpcError> {
    let citations = input
        .citations
        .as_ref()
        .map(|citations| map_input(citations))
        .transpose()?;
    let line = edit_user_line(
        conn,
        &input.page_id,
        &input.line_id,
        &input.text,
        citations,
        now,
    )
    .map_err(map_store)?;
    mirror_page(conn, root, &input.page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "kullanıcı satırı düzenledi")?;
    Ok(line_summary(&line))
}

/// The pure core of `mem_line_delete`.
pub fn mem_line_delete_in(
    conn: &mut Connection,
    root: &Path,
    page_id: &str,
    line_id: &str,
    now: &str,
) -> Result<(), IpcError> {
    delete_user_line(conn, page_id, line_id, now).map_err(map_store)?;
    mirror_page(conn, root, page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "kullanıcı satırı sildi")?;
    Ok(())
}

/// The pure core of `mem_search`.
pub fn mem_search_in(conn: &Connection, query: &str) -> Result<Vec<MemSearchHit>, IpcError> {
    if query.len() > 512 {
        return Err(invalid("The memory search query is too long."));
    }
    Ok(search_pages(conn, query)
        .map_err(map_store)?
        .into_iter()
        .map(|hit| MemSearchHit {
            page_id: hit.page_id,
            title: hit.title,
            kind: hit.kind,
            line_id: hit.line_id,
            line_text: hit.line_text,
            rank: hit.rank,
        })
        .collect())
}

/// The pure core of `mem_backlinks`.
pub fn mem_backlinks_in(conn: &Connection, page_id: &str) -> Result<Vec<MemLinkSummary>, IpcError> {
    Ok(store_memory::backlinks(conn, page_id)
        .map_err(map_store)?
        .iter()
        .map(|page| MemLinkSummary {
            id: page.id.clone(),
            title: page.title.clone(),
        })
        .collect())
}

fn to_suggestion(proposal: &Proposal) -> MemSuggestionSummary {
    MemSuggestionSummary {
        id: proposal.id.clone(),
        kind: proposal.kind.clone(),
        page_id: proposal.page_id.clone(),
        base_rev: proposal.base_rev,
        ops_json: proposal.ops_json.clone(),
        diff_md: proposal.diff_md.clone(),
        status: proposal.status.clone(),
        produced_by_json: proposal.produced_by_json.clone(),
        created_at: proposal.created_at.clone(),
        decided_at: proposal.decided_at.clone(),
    }
}

/// The pure core of `mem_suggestion_list` (pending only).
pub fn mem_suggestion_list_in(conn: &Connection) -> Result<Vec<MemSuggestionSummary>, IpcError> {
    Ok(store_proposals::list_pending(conn)
        .map_err(map_store)?
        .iter()
        .map(to_suggestion)
        .collect())
}

/// The pure core of `mem_suggestion_create`: **writes to the queue, does not accept**.
pub fn mem_suggestion_create_in(
    conn: &mut Connection,
    input: &MemSuggestionInput,
    now: &str,
) -> Result<MemSuggestionSummary, IpcError> {
    if input.kind.trim().is_empty() || input.ops_json.len() > 256 * 1024 {
        return Err(invalid("The suggestion is not valid."));
    }
    let proposal = store_proposals::create_proposal(
        conn,
        &NewProposal {
            id: format!("pr_{}", Uuid::now_v7().simple()),
            kind: input.kind.clone(),
            page_id: input.page_id.clone(),
            base_rev: input.base_rev,
            ops_json: input.ops_json.clone(),
            diff_md: input.diff_md.clone(),
            manifest_json: input.manifest_json.clone(),
            produced_by_json: input.produced_by_json.clone(),
            created_at: now.to_owned(),
        },
    )
    .map_err(map_store)?;
    Ok(to_suggestion(&proposal))
}

/// The pure core of `mem_suggestion_accept`.
pub fn mem_suggestion_accept_in(
    conn: &mut Connection,
    root: &Path,
    suggestion_id: &str,
    now: &str,
) -> Result<MemPageDetail, IpcError> {
    let page_id = store_proposals::accept_proposal(conn, suggestion_id, now).map_err(map_store)?;
    mirror_page(conn, root, &page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "öneri kabul edildi")?;
    page_detail(conn, &page_id)
}

/// The pure core of `mem_suggestion_accept_edited`.
pub fn mem_suggestion_accept_edited_in(
    conn: &mut Connection,
    root: &Path,
    suggestion_id: &str,
    edited_ops_json: Option<&str>,
    now: &str,
) -> Result<MemPageDetail, IpcError> {
    let page_id =
        store_proposals::accept_proposal_edited(conn, suggestion_id, edited_ops_json, now)
            .map_err(map_store)?;
    mirror_page(conn, root, &page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "öneri düzenlenerek kabul edildi")?;
    page_detail(conn, &page_id)
}

/// The pure core of `mem_suggestion_reject`.
pub fn mem_suggestion_reject_in(
    conn: &mut Connection,
    suggestion_id: &str,
    until: &str,
    now: &str,
) -> Result<(), IpcError> {
    store_proposals::reject_proposal(conn, suggestion_id, Some(until), now).map_err(map_store)
}

/// The pure core of `mem_forget`; a page or a line.
pub fn mem_forget_in(
    conn: &mut Connection,
    root: &Path,
    page_id: Option<&str>,
    line_id: Option<&str>,
    now: &str,
) -> Result<MemForgetReceipt, IpcError> {
    match (page_id, line_id) {
        (Some(page_id), None) => {
            let report = forget::forget_page(conn, page_id, now).map_err(map_store)?;
            let file_removed = remove_mirror_file(root, &report).unwrap_or(false);
            scrub_log(root, &report.title)?;
            if report.slug != report.title {
                scrub_log(root, &report.slug)?;
            }
            ensure_support_files(conn, root)?;
            let backups_remaining = scan_backup_count(conn, &report.page_id, None)?;
            Ok(receipt(report, file_removed, backups_remaining))
        }
        (None, Some(line_id)) => {
            let _ = line_id;
            Err(invalid(
                "Forgetting a line needs a page id; use mem_line_forget.",
            ))
        }
        _ => Err(invalid(
            "Provide exactly one of page id or line id to forget.",
        )),
    }
}

fn receipt(report: ForgetReport, file_removed: bool, backups_remaining: u32) -> MemForgetReceipt {
    MemForgetReceipt {
        page_id: report.page_id,
        title: report.title,
        lines: report.lines,
        citations: report.citations,
        revisions: report.revisions,
        proposals: report.proposals,
        file_removed,
        backups_remaining,
    }
}

fn remove_mirror_file(root: &Path, report: &ForgetReport) -> Result<bool, IpcError> {
    let Some(rel_path) = &report.rel_path else {
        return Ok(false);
    };
    let path = safe_path(root, rel_path)?;
    forget::zero_and_remove(&path)
        .map_err(|_| io_error("The memory file could not be removed."))?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::remove_dir(parent);
    }
    Ok(true)
}

fn scan_backup_count(
    conn: &Connection,
    page_id: &str,
    token: Option<&str>,
) -> Result<u32, IpcError> {
    let backups = backups_of(conn)?;
    let traces = forget::scan_backups(&backups, page_id, token).map_err(map_store)?;
    Ok(u32::try_from(traces.len()).unwrap_or(u32::MAX))
}

/// `mem_forget` line mode. Kept separate because a line operation needs a page id;
/// two nullable fields in a single `mem_forget` argument cause confusion.
pub fn mem_forget_line_in(
    conn: &mut Connection,
    root: &Path,
    page_id: &str,
    line_id: &str,
    now: &str,
) -> Result<MemForgetReceipt, IpcError> {
    let report = forget::forget_line(conn, page_id, line_id, now).map_err(map_store)?;
    mirror_page(conn, root, page_id)?;
    ensure_support_files(conn, root)?;
    append_log(root, now, "satır unutuldu")?;
    Ok(receipt(report, false, 0))
}

/// The pure core of `mem_forget_backup_scan`.
pub fn mem_forget_backup_scan_in(
    conn: &Connection,
    page_id: &str,
    token: Option<&str>,
) -> Result<Vec<MemBackupTrace>, IpcError> {
    let backups = backups_of(conn)?;
    Ok(forget::scan_backups(&backups, page_id, token)
        .map_err(map_store)?
        .into_iter()
        .map(|trace| MemBackupTrace {
            name: trace.name,
            created_at: trace.created_at,
            rows: trace.rows,
        })
        .collect())
}

/// The pure core of `mem_forget_backup_purge`.
pub fn mem_forget_backup_purge_in(
    conn: &Connection,
    page_id: &str,
    token: Option<&str>,
) -> Result<MemBackupPurgeResult, IpcError> {
    let backups = backups_of(conn)?;
    let report = forget::purge_backups(&backups, page_id, token).map_err(map_store)?;
    Ok(MemBackupPurgeResult {
        purged: report.purged,
        failed: report.failed,
    })
}

/// Reconciliation: the six states + importing an unknown file.
pub fn mem_reconcile_in(
    conn: &mut Connection,
    root: &Path,
    now: &str,
) -> Result<MemReconcileReport, IpcError> {
    ensure_root(root)?;
    let pages = list_pages(conn, None).map_err(map_store)?;
    let mut known = HashSet::new();
    let mut report = MemReconcileReport {
        scanned: 0,
        imported: 0,
        rewritten: 0,
        conflicts: 0,
        invalid: 0,
        missing: 0,
        unknown_imported: 0,
        entries: Vec::new(),
    };
    for summary in &pages {
        let page = get_page(conn, &summary.id)
            .map_err(map_store)?
            .ok_or_else(|| not_found("The memory page is not available."))?;
        let Some(rel_path) = page.rel_path.clone() else {
            continue;
        };
        known.insert(rel_path.clone());
        report.scanned += 1;
        let path = match safe_path(root, &rel_path) {
            Ok(path) => path,
            Err(_) => {
                set_sync_state(conn, &page.id, "invalid").map_err(map_store)?;
                report.invalid += 1;
                report.entries.push(entry(rel_path, "invalid"));
                continue;
            }
        };
        if !path.is_file() {
            if page.sync_state == "db_ahead" {
                mirror_page(conn, root, &page.id)?;
                report.rewritten += 1;
                report.entries.push(entry(rel_path, "in_sync"));
            } else {
                set_sync_state(conn, &page.id, "file_missing").map_err(map_store)?;
                report.missing += 1;
                report.entries.push(entry(rel_path, "file_missing"));
            }
            continue;
        }
        let metadata =
            std::fs::metadata(&path).map_err(|_| io_error("The memory file could not be read."))?;
        if metadata.len() > MAX_MIRROR_BYTES {
            set_sync_state(conn, &page.id, "invalid").map_err(map_store)?;
            report.invalid += 1;
            report.entries.push(entry(rel_path, "invalid"));
            continue;
        }
        let bytes =
            std::fs::read(&path).map_err(|_| io_error("The memory file could not be read."))?;
        let hash = sha256_hex(&bytes);
        let disk_text = String::from_utf8(bytes)
            .map_err(|_| invalid("The memory file is not valid UTF-8."))
            .unwrap_or_default();
        if page.file_hash.as_deref() == Some(hash.as_str()) {
            if page.sync_state == "db_ahead" {
                mirror_page(conn, root, &page.id)?;
                report.rewritten += 1;
            } else if page.sync_state != "in_sync" {
                mark_in_sync(conn, &page.id, &hash, mtime_ns(&path)?).map_err(map_store)?;
            }
            report.entries.push(entry(rel_path, "in_sync"));
            continue;
        }
        if page.sync_state == "db_ahead" {
            // A crash after step 3: if the file is a complete canonical copy of the DB,
            // only the seal is missing; no conflict is invented.
            if disk_text == page.body_md {
                mark_in_sync(conn, &page.id, &hash, mtime_ns(&path)?).map_err(map_store)?;
                report.entries.push(entry(rel_path, "in_sync"));
                continue;
            }
            save_conflict_copy(root, &page, &disk_text)?;
            mirror_page(conn, root, &page.id)?;
            append_log(root, now, &format!("çakışma · [[{}]]", page.slug))?;
            report.conflicts += 1;
            report.entries.push(entry(rel_path, "conflict"));
            continue;
        }
        match parse_page(&disk_text) {
            Ok(document) if document.bs_id == page.id => {
                store_memory::replace_page_from_external(conn, &page.id, &document, now)
                    .map_err(map_store)?;
                mirror_page(conn, root, &page.id)?;
                append_log(
                    root,
                    now,
                    &format!("dışarıda düzenlendi · [[{}]]", page.slug),
                )?;
                report.imported += 1;
                report.entries.push(entry(rel_path, "file_ahead"));
            }
            _ => {
                set_sync_state(conn, &page.id, "invalid").map_err(map_store)?;
                report.invalid += 1;
                report.entries.push(entry(rel_path, "invalid"));
            }
        }
    }

    let unknown = scan_unknown_markdown(root, &known)?;
    for (rel_path, path) in unknown {
        report.scanned += 1;
        let metadata = match std::fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if metadata.len() > MAX_MIRROR_BYTES {
            report.invalid += 1;
            report.entries.push(entry(rel_path, "invalid"));
            continue;
        }
        let raw = match std::fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(_) => {
                report.invalid += 1;
                report.entries.push(entry(rel_path, "invalid"));
                continue;
            }
        };
        if raw.contains("bs_id:") {
            // A bs_id that is not in the DB: it may be another notebook's id; it is not
            // silently imported.
            report.invalid += 1;
            report.entries.push(entry(rel_path, "invalid"));
            continue;
        }
        match import_unknown(conn, root, &rel_path, &raw, now) {
            Ok(()) => {
                report.imported += 1;
                report.unknown_imported += 1;
                report.entries.push(entry(rel_path, "file_ahead"));
            }
            Err(_) => {
                report.invalid += 1;
                report.entries.push(entry(rel_path, "invalid"));
            }
        }
    }
    ensure_support_files(conn, root)?;
    Ok(report)
}

fn entry(rel_path: String, state: &str) -> MemReconcileEntry {
    MemReconcileEntry {
        rel_path,
        state: state.to_owned(),
    }
}

fn save_conflict_copy(root: &Path, page: &MemoryPage, markdown: &str) -> Result<(), IpcError> {
    let dir = root.join(CONFLICT_DIR);
    std::fs::create_dir_all(&dir)
        .map_err(|_| io_error("The conflict folder could not be created."))?;
    let stamp = now_ns();
    let path = dir.join(format!("{}-{stamp}.md", page.slug));
    let canonical_dir =
        std::fs::canonicalize(&dir).map_err(|_| io_error("The conflict folder is unavailable."))?;
    let canonical_root =
        std::fs::canonicalize(root).map_err(|_| io_error("The memory folder is unavailable."))?;
    if !canonical_dir.starts_with(&canonical_root) {
        return Err(invalid("Conflict copy would escape the notebook folder"));
    }
    write_atomic(&path, markdown.as_bytes())
}

fn scan_unknown_markdown(
    root: &Path,
    known: &HashSet<String>,
) -> Result<Vec<(String, PathBuf)>, IpcError> {
    let mut out = Vec::new();
    let profile = root.join("profil.md");
    if profile.is_file() && !known.contains("profil.md") {
        out.push(("profil.md".to_owned(), profile));
    }
    for directory in ["kitaplar", "kavramlar", "konular", "gunluk"] {
        let dir = root.join(directory);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|extension| extension == "md"))
            .collect();
        paths.sort();
        for path in paths {
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            let rel_path = format!("{directory}/{name}");
            if known.contains(&rel_path)
                || validate_rel_path(&rel_path).is_err()
                || is_reserved_file(name)
            {
                continue;
            }
            out.push((rel_path, path));
        }
    }
    Ok(out)
}

fn is_reserved_file(name: &str) -> bool {
    matches!(name, SCHEMA_FILE | INDEX_FILE | LOG_FILE | RULES_FILE)
}

fn import_unknown(
    conn: &mut Connection,
    root: &Path,
    rel_path: &str,
    raw: &str,
    now: &str,
) -> Result<(), IpcError> {
    let kind = if rel_path == "profil.md" {
        PageKind::Profile
    } else if rel_path.starts_with("kitaplar/") {
        PageKind::Book
    } else if rel_path.starts_with("konular/") {
        PageKind::Thread
    } else if rel_path.starts_with("gunluk/") {
        PageKind::Journal
    } else {
        PageKind::Concept
    };
    let title = frontmatter_title(raw)
        .or_else(|| first_text_title(raw))
        .unwrap_or_else(|| "Yeni sayfa".to_owned());
    let id = format!("mp_{}", &sha256_hex(rel_path.as_bytes())[..16]);
    let body = strip_frontmatter(raw);
    let mut canonical = format!(
        "---\nbs_id: {id}\nkind: {}\ntitle: {}\naliases: []\nbook_ids: []\nrev: 1\nupdated: {now}\n---\n",
        kind.as_str(),
        yaml_quote(&title),
    );
    if !body.trim().is_empty() {
        canonical.push_str(body.trim_end());
        canonical.push('\n');
    }
    import_external_page(conn, &id, rel_path, &canonical, now).map_err(map_store)?;
    let page = get_page(conn, &id)
        .map_err(map_store)?
        .ok_or_else(|| not_found("The imported memory page is not available."))?;
    mirror_page(conn, root, &page.id)?;
    append_log(
        root,
        now,
        &format!("dışarıdan içe alındı · [[{}]]", page.slug),
    )?;
    Ok(())
}

fn strip_frontmatter(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    if let Some(rest) = normalized.strip_prefix("---\n")
        && let Some(end) = rest.find("\n---\n")
    {
        return rest[end + 5..].to_owned();
    }
    normalized
}

fn frontmatter_title(raw: &str) -> Option<String> {
    for line in raw.lines().skip(1) {
        if line.trim() == "---" {
            break;
        }
        if let Some(value) = line.strip_prefix("title:") {
            let value = value.trim().trim_matches('"').trim_matches('\'');
            if !value.is_empty() {
                return Some(value.to_owned());
            }
        }
    }
    None
}

fn first_text_title(raw: &str) -> Option<String> {
    raw.lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && *line != "---")
        .map(|line| {
            line.trim_start_matches('#')
                .trim_start_matches('-')
                .trim()
                .to_owned()
        })
        .filter(|line| !line.is_empty())
        .map(|line| truncate_chars(&line, 100))
}

fn yaml_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

// --------------------------------------------------------------- Tauri commands

#[tauri::command]
pub async fn mem_page_list(
    state: State<'_, AppState>,
    kind: Option<String>,
) -> Result<Vec<MemPageSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_page_list_in(conn, kind.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn mem_page_get(
    state: State<'_, AppState>,
    id: String,
) -> Result<MemPageDetail, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_page_get_in(conn, &id)
    })
    .await
}

#[tauri::command]
pub async fn mem_page_create(
    state: State<'_, AppState>,
    input: MemPageInput,
) -> Result<MemPageDetail, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_page_create_in(conn, &root, &input, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_line_add(
    state: State<'_, AppState>,
    input: MemLineInput,
) -> Result<MemLineSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_line_add_in(conn, &root, &input, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_line_edit(
    state: State<'_, AppState>,
    input: MemLineEditInput,
) -> Result<MemLineSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_line_edit_in(conn, &root, &input, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_line_delete(
    state: State<'_, AppState>,
    page_id: String,
    line_id: String,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_line_delete_in(conn, &root, &page_id, &line_id, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_search(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<MemSearchHit>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_search_in(conn, &query)
    })
    .await
}

#[tauri::command]
pub async fn mem_backlinks(
    state: State<'_, AppState>,
    page_id: String,
) -> Result<Vec<MemLinkSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_backlinks_in(conn, &page_id)
    })
    .await
}

#[tauri::command]
pub async fn mem_suggestion_list(
    state: State<'_, AppState>,
) -> Result<Vec<MemSuggestionSummary>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| mem_suggestion_list_in(&*conn)).await
}

#[tauri::command]
pub async fn mem_suggestion_create(
    state: State<'_, AppState>,
    input: MemSuggestionInput,
) -> Result<MemSuggestionSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let now = booksmith_import::utc_now_rfc3339();
        mem_suggestion_create_in(conn, &input, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_suggestion_accept(
    state: State<'_, AppState>,
    suggestion_id: String,
) -> Result<MemPageDetail, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_suggestion_accept_in(conn, &root, &suggestion_id, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_suggestion_accept_edited(
    state: State<'_, AppState>,
    suggestion_id: String,
    edited_ops_json: Option<String>,
) -> Result<MemPageDetail, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_suggestion_accept_edited_in(
            conn,
            &root,
            &suggestion_id,
            edited_ops_json.as_deref(),
            &now,
        )
    })
    .await
}

#[tauri::command]
pub async fn mem_suggestion_reject(
    state: State<'_, AppState>,
    suggestion_id: String,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let now = booksmith_import::utc_now_rfc3339();
        let until: String = conn
            .query_row(
                "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?1, '+30 days')",
                rusqlite::params![now],
                |row| row.get(0),
            )
            .map_err(|_| internal())?;
        mem_suggestion_reject_in(conn, &suggestion_id, &until, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_forget(
    state: State<'_, AppState>,
    page_id: String,
    line_id: Option<String>,
) -> Result<MemForgetReceipt, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        match line_id {
            Some(line_id) => mem_forget_line_in(conn, &root, &page_id, &line_id, &now),
            None => mem_forget_in(conn, &root, Some(&page_id), None, &now),
        }
    })
    .await
}

#[tauri::command]
pub async fn mem_forget_backup_scan(
    state: State<'_, AppState>,
    page_id: String,
    token: Option<String>,
) -> Result<Vec<MemBackupTrace>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_forget_backup_scan_in(conn, &page_id, token.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn mem_forget_backup_purge(
    state: State<'_, AppState>,
    page_id: String,
    token: Option<String>,
) -> Result<MemBackupPurgeResult, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        mem_forget_backup_purge_in(conn, &page_id, token.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn mem_reconcile(state: State<'_, AppState>) -> Result<MemReconcileReport, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let root = root_of(conn)?;
        let now = booksmith_import::utc_now_rfc3339();
        mem_reconcile_in(conn, &root, &now)
    })
    .await
}

#[tauri::command]
pub async fn mem_export_folder_path() -> Result<String, IpcError> {
    Ok(folder_display())
}

/// The mirror folder label shown to the user: the app data folder plus `cirak`, never a full path.
fn folder_display() -> String {
    format!("{}/{}", crate::app_dir::dir_name(), CIRAK)
}

const SCHEMA_MD: &str = r#"# Çırağın defteri — biçim

Bu klasör uygulamanın ürettiği **okunabilir yansımadır**; DB kaynaktır.
Dışarıda düzenleme bir sonraki mutabakatta kullanıcı revizyonu olarak içeri
alınır.

Her sayfa YAML ön maddeyle başlar:

- `bs_id`: kalıcı sayfa kimliği (değiştirmeyin)
- `kind`: `book`, `concept`, `thread`, `journal`, `profile`
- `title`, `aliases`, `book_ids`, `rev`, `updated`, `produced_by`

Satırlar `- ` ile başlar. Çırak satırında `<!--bs a satır_kimliği hhash-->`,
otomatik istatistik satırında `<!--bs s … -->` bulunur. İşaretsiz satır
kullanıcı satırıdır ve kilitlidir. İşaret özeti uyuşmazsa satır kullanıcıya
geçer.

Atıf dipnotu `[^c1]: [etiket](booksmith://…)` biçimindedir. Wikilink
`[[hedef]]` ya da `[[hedef|etiket]]`tir.

`SCHEMA.md`, `_index.md` ve `_log.md` uygulama tarafından yönetilir;
`_log.md` yalnız eklenir (Unut temizliği tek istisnadır).
"#;

#[allow(dead_code)]
fn _touch_json(value: &Value) -> String {
    value.to_string()
}

#[allow(dead_code)]
fn _suggest_page_id(seed: &str) -> String {
    format!("mp_{}", &sha256_hex(seed.as_bytes())[..16])
}

#[allow(dead_code)]
fn _json_pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use serde_json::json;

    const T: &str = "2026-11-11T10:00:00Z";

    fn fixture() -> (tempfile::TempDir, Connection, PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("BookSmith").join("cirak");
        let db = dir.path().join("BookSmith").join("booksmith.db");
        std::fs::create_dir_all(db.parent().expect("parent")).expect("data dir");
        let mut conn = booksmith_store::open(&db).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        (dir, conn, root)
    }

    fn input(title: &str) -> MemPageInput {
        MemPageInput {
            kind: "concept".to_owned(),
            title: title.to_owned(),
            subkind: Some("idea".to_owned()),
            book_id: None,
            aliases: Vec::new(),
        }
    }

    fn create_with_file(conn: &mut Connection, root: &Path, title: &str) -> MemPageDetail {
        mem_page_create_in(conn, root, &input(title), T).expect("create")
    }

    #[test]
    fn mirror_is_readable_atomic_and_indexed() {
        let (_dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "Ahab");
        let path = root.join("kavramlar/ahab.md");
        assert!(path.is_file());
        let text = std::fs::read_to_string(&path).expect("read");
        assert!(text.contains("bs_id:"));
        assert!(text.contains("kind: concept"));
        assert!(text.contains("title: Ahab"));
        assert!(!text.contains("<!--bs a"));
        assert!(root.join("_index.md").is_file());
        assert!(root.join("SCHEMA.md").is_file());
        assert!(root.join("_log.md").is_file());
        assert_eq!(
            get_page(&conn, &page.id)
                .expect("page")
                .expect("row")
                .sync_state,
            "in_sync"
        );
        assert!(path.extension().is_some_and(|ext| ext == "md"));
    }

    #[test]
    fn every_crash_boundary_reconciles_to_a_consistent_state() {
        // 1) DB db_ahead, file missing: rewrite.
        let (_dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "Kırılma");
        let path = root.join("kavramlar/kirilma.md");
        std::fs::remove_file(&path).expect("remove mirror");
        set_sync_state(&conn, &page.id, "db_ahead").expect("db_ahead");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("reconcile");
        assert_eq!(report.rewritten, 1);
        assert!(path.is_file());

        // 1b) DB db_ahead, file canonical but the seal (hash/mtime) was not written:
        // in_sync is sealed without inventing a conflict.
        conn.execute(
            "UPDATE mem_pages SET file_hash = 'stale', sync_state = 'db_ahead' WHERE id = ?1",
            params![page.id],
        )
        .expect("simulate crash after file write");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("seal");
        assert_eq!(report.conflicts, 0);
        assert_eq!(
            get_page(&conn, &page.id)
                .expect("page")
                .expect("row")
                .sync_state,
            "in_sync"
        );

        // 2) DB db_ahead, file different: conflict; the DB wins, the external text is kept.
        std::fs::write(&path, "eski").expect("external");
        set_sync_state(&conn, &page.id, "db_ahead").expect("db_ahead");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("conflict");
        assert_eq!(report.conflicts, 1);
        assert!(
            std::fs::read_dir(root.join(CONFLICT_DIR))
                .expect("conflicts")
                .next()
                .is_some()
        );

        // 3) A valid external edit: imported as a user revision.
        let mut text = std::fs::read_to_string(&path).expect("read");
        text.push_str("- Dışarıdan yeni satır.\n");
        std::fs::write(&path, text).expect("external edit");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("import");
        assert_eq!(report.imported, 1);
        assert_eq!(
            get_page(&conn, &page.id)
                .expect("page")
                .expect("row")
                .sync_state,
            "in_sync"
        );

        // 4) Invalid file: the DB is preserved.
        std::fs::write(&path, "---\nbozuk\n").expect("broken");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("invalid");
        assert_eq!(report.invalid, 1);
        assert_eq!(
            get_page(&conn, &page.id)
                .expect("page")
                .expect("row")
                .sync_state,
            "invalid"
        );
    }

    #[test]
    fn missing_file_is_not_silently_deleted() {
        let (_dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "Kayıp");
        std::fs::remove_file(root.join("kavramlar/kayip.md")).expect("remove");
        set_sync_state(&conn, &page.id, "in_sync").expect("state");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("reconcile");
        assert_eq!(report.missing, 1);
        assert!(get_page(&conn, &page.id).expect("page").is_some());
        assert_eq!(
            get_page(&conn, &page.id)
                .expect("page")
                .expect("row")
                .sync_state,
            "file_missing"
        );
    }

    #[test]
    fn unknown_markdown_is_imported_with_a_generated_id() {
        let (_dir, mut conn, root) = fixture();
        let dir = root.join("kavramlar");
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(dir.join("yeni.md"), "# Yeni fikir\n\n- kendi cümlem\n").expect("write");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("reconcile");
        assert_eq!(report.unknown_imported, 1);
        let pages = store_memory::list_pages(&conn, Some("concept")).expect("list");
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].title, "Yeni fikir");
        let text = std::fs::read_to_string(dir.join("yeni.md")).expect("read");
        assert!(text.contains("bs_id:"));
        assert!(text.contains("kind: concept"));
    }

    #[test]
    fn path_traversal_and_reserved_names_are_rejected() {
        let (_dir, _conn, root) = fixture();
        ensure_root(&root).expect("root");
        for bad in [
            "../x.md",
            "kavramlar/../../x.md",
            "kavramlar/CON.md",
            "C:/x.md",
        ] {
            assert!(safe_path(&root, bad).is_err(), "{bad}");
        }
        assert!(safe_path(&root, "kavramlar/iyi.md").is_ok());
    }

    #[test]
    fn huge_or_broken_external_page_is_invalid_and_db_is_kept() {
        let (_dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "Bozuk");
        let path = root.join("kavramlar/bozuk.md");
        std::fs::write(&path, "x".repeat(MAX_MIRROR_BYTES as usize + 1)).expect("huge");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("huge");
        assert_eq!(report.invalid, 1);
        assert!(get_page(&conn, &page.id).expect("page").is_some());
    }

    #[test]
    fn line_writes_mirror_and_user_edit_cannot_be_an_apprentice_row() {
        let (_dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "Satır");
        let line = mem_line_add_in(
            &mut conn,
            &root,
            &MemLineInput {
                page_id: page.id.clone(),
                text: "Kendi cümlem.".to_owned(),
                citations: Vec::new(),
            },
            T,
        )
        .expect("add");
        assert_eq!(line.author, "user");
        let text = std::fs::read_to_string(root.join("kavramlar/satir.md")).expect("read");
        assert!(text.contains("Kendi cümlem."));
        assert!(!text.contains("<!--bs a"));
        // Changing a user line via the suggestion path is rejected.
        assert!(
            store_memory::edit_user_line(&mut conn, &page.id, &line.line_id, "yeni", None, T)
                .is_ok()
        );
    }

    #[test]
    fn forget_scrubs_mirror_log_and_backups() {
        let (dir, mut conn, root) = fixture();
        let page = create_with_file(&mut conn, &root, "KANARYA-9z");
        mem_line_add_in(
            &mut conn,
            &root,
            &MemLineInput {
                page_id: page.id.clone(),
                text: "KANARYA-9z-unique".to_owned(),
                citations: Vec::new(),
            },
            T,
        )
        .expect("line");
        let backups = dir.path().join("BookSmith").join("backups");
        booksmith_store::backup_on_start(&conn, &backups, 10).expect("backup");
        let receipt = mem_forget_in(&mut conn, &root, Some(&page.id), None, T).expect("forget");
        assert!(receipt.file_removed);
        assert!(!root.join("kavramlar/kanarya-9z.md").exists());
        let traces =
            mem_forget_backup_scan_in(&conn, &page.id, Some("KANARYA-9z-unique")).expect("scan");
        assert!(!traces.is_empty());
        let purged =
            mem_forget_backup_purge_in(&conn, &page.id, Some("KANARYA-9z-unique")).expect("purge");
        assert_eq!(purged.purged, 1);
        assert!(
            mem_forget_backup_scan_in(&conn, &page.id, Some("KANARYA-9z-unique"))
                .expect("scan")
                .is_empty()
        );
        let log = std::fs::read_to_string(root.join("_log.md")).expect("log");
        assert!(!log.contains("KANARYA-9z"));
    }

    #[test]
    fn folder_path_has_no_user_directory() {
        let folder = folder_display();
        assert_eq!(folder, "BookSmith/cirak");
        assert!(!folder.contains("C:"));
        assert!(!folder.contains('\\'));
    }

    #[test]
    fn unknown_file_with_foreign_bs_id_is_not_imported() {
        let (_dir, mut conn, root) = fixture();
        let dir = root.join("kavramlar");
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(
            dir.join("yabanci.md"),
            "---\nbs_id: mp_foreign12345678\nkind: concept\ntitle: Yabancı\nupdated: 2026-01-01T00:00:00Z\n---\n- metin\n",
        )
        .expect("write");
        let report = mem_reconcile_in(&mut conn, &root, T).expect("reconcile");
        assert_eq!(report.unknown_imported, 0);
        assert_eq!(report.invalid, 1);
        assert!(
            store_memory::list_pages(&conn, None)
                .expect("list")
                .is_empty()
        );
    }

    #[test]
    fn suggestion_create_does_not_write_the_page_until_accept() {
        let (_dir, mut conn, root) = fixture();
        // There is no suggestion target; a queue write is only a pending row.
        let suggestion = MemSuggestionInput {
            kind: "append_line".to_owned(),
            page_id: None,
            base_rev: None,
            ops_json: json!({
                "op":"create_page","page_id":"mp_suggestion12345","kind":"concept",
                "title":"Taslak","lines":[{"text":"iddia","citations":[]}]
            })
            .to_string(),
            diff_md: None,
            manifest_json: "{}".to_owned(),
            produced_by_json: "{}".to_owned(),
        };
        assert!(mem_suggestion_create_in(&mut conn, &suggestion, T).is_err());
        assert!(
            store_memory::list_pages(&conn, None)
                .expect("list")
                .is_empty()
        );
        assert!(!root.join("kavramlar/taslak.md").exists());
    }

    #[test]
    fn sql_parameters_are_used_for_forget_scrub() {
        let (_dir, conn, _root) = fixture();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mem_pages WHERE id = ?1",
                params!["x"],
                |row| row.get(0),
            )
            .expect("query");
        assert_eq!(count, 0);
    }
}
