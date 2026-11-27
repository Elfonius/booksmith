//! Suggestion queue and AI-free generators.
//!
//! Invariants:
//! - A generator only creates a `mem_proposals` row; it **never** writes
//!   directly to `mem_pages`. Page/line changes happen only in the `accept`/`accept_edited`
//!   transaction.
//! - There is no auto-accept path. Unless `accept` is called, a pending suggestion
//!   does not touch memory.
//! - `edit_line`/`retire_line` apply only to an `apprentice`/`stat` line;
//!   a user line and a line edited outside (handed over to the user)
//!   are locked.
//! - Every Apprentice line carries at least one verified citation. The citation points to a real source
//!   present in the prompt; it cannot exceed the `reveals_ord` boundary.
//! - A rejected/forgotten suggestion does not come back for 30 days (or indefinitely) via its
//!   `mem_suppress` digest; the digest carries no content.

use booksmith_core::fold::fold;
use booksmith_core::memory::{
    APPRENTICE_LINE_MAX_CHARS, Citation, CitationSource, LineAuthor, MemoryLine, PageDocument,
    PageKind, parse_page, sha256_hex, short_hash, validate_apprentice_line,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::StoreError;
use crate::memory::{
    NewMemoryPage, create_page_in_tx, page_document, require_page, store_document,
    validate_citation,
};

/// A `mem_proposals` row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proposal {
    pub id: String,
    pub kind: String,
    pub page_id: Option<String>,
    pub base_rev: Option<i64>,
    pub ops_json: String,
    pub diff_md: Option<String>,
    pub manifest_json: String,
    pub produced_by_json: String,
    pub status: String,
    pub created_at: String,
    pub decided_at: Option<String>,
}

/// New suggestion; `status` is always born `pending`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewProposal {
    pub id: String,
    pub kind: String,
    pub page_id: Option<String>,
    pub base_rev: Option<i64>,
    pub ops_json: String,
    pub diff_md: Option<String>,
    pub manifest_json: String,
    pub produced_by_json: String,
    pub created_at: String,
}

/// Suggestion operation. `ops_json` may be a single object or an array.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProposalOp {
    CreatePage {
        page_id: String,
        kind: String,
        title: String,
        #[serde(default)]
        subkind: Option<String>,
        #[serde(default)]
        book_id: Option<String>,
        #[serde(default)]
        aliases: Vec<String>,
        #[serde(default)]
        lines: Vec<ProposalLine>,
    },
    AppendLine {
        page_id: String,
        line: ProposalLine,
    },
    EditLine {
        page_id: String,
        line_id: String,
        line: ProposalLine,
    },
    RetireLine {
        page_id: String,
        line_id: String,
    },
    AddLink {
        page_id: String,
        target: String,
        #[serde(default)]
        citations: Vec<Citation>,
    },
    MergePages {
        source_page_id: String,
        target_page_id: String,
    },
}

/// Suggested line. Citation keys are renumbered when the page is written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalLine {
    pub text: String,
    #[serde(default)]
    pub citations: Vec<Citation>,
}

/// Pure generator output; not written to the DB.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneratedProposal {
    pub kind: String,
    pub ops_json: String,
    pub diff_md: String,
    pub manifest_json: String,
    pub produced_by_json: String,
}

/// A note in the library; local generator input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneratorNote {
    pub annotation_id: String,
    pub book_id: String,
    pub quote: Option<String>,
    pub note: Option<String>,
}

/// Number of pending suggestions.
pub fn pending_count(conn: &Connection) -> Result<u32, StoreError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM mem_proposals WHERE status = 'pending'",
        [],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// Writes the suggestion **only** to the queue. An invalid operation, a locked line, an unsourced
/// Apprentice claim or a spoiler violation is rejected here; the user never sees it.
pub fn create_proposal(
    conn: &mut Connection,
    proposal: &NewProposal,
) -> Result<Proposal, StoreError> {
    if pending_count(conn)? >= booksmith_core::memory::PENDING_PROPOSAL_LIMIT as u32 {
        return Err(StoreError::Conflict(
            "pending proposal limit reached".to_owned(),
        ));
    }
    let ops = parse_ops(&proposal.ops_json)?;
    let tx = conn.transaction()?;
    validate_ops(&tx, &ops, false)?;
    ensure_not_forgotten(&tx, &ops)?;
    validate_manifest(&proposal.manifest_json, &ops)?;
    if let Some(page_id) = &proposal.page_id {
        let page = require_page(&tx, page_id)?;
        if let Some(base_rev) = proposal.base_rev
            && base_rev != page.rev
        {
            return Err(StoreError::Conflict(
                "proposal base_rev is stale".to_owned(),
            ));
        }
    }
    let suppression = suppression_key(&proposal.ops_json);
    if let Some(reason) = suppress_reason(&tx, &suppression, &proposal.created_at)? {
        return Err(StoreError::Conflict(format!(
            "this proposal is suppressed ({reason})"
        )));
    }
    tx.execute(
        "INSERT INTO mem_proposals (
            id, kind, page_id, base_rev, ops_json, diff_md, manifest_json,
            produced_by_json, status, created_at, decided_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', ?9, NULL)",
        params![
            proposal.id,
            proposal.kind,
            proposal.page_id,
            proposal.base_rev,
            proposal.ops_json,
            proposal.diff_md,
            proposal.manifest_json,
            proposal.produced_by_json,
            proposal.created_at,
        ],
    )?;
    tx.commit()?;
    get_proposal(conn, &proposal.id)?
        .ok_or_else(|| StoreError::NotFound(format!("proposal {}", proposal.id)))
}

/// Pending suggestions, in creation order.
pub fn list_pending(conn: &Connection) -> Result<Vec<Proposal>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, kind, page_id, base_rev, ops_json, diff_md, manifest_json,
                produced_by_json, status, created_at, decided_at
         FROM mem_proposals WHERE status = 'pending' ORDER BY created_at, id",
    )?;
    let rows = stmt
        .query_map([], row_to_proposal)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A single suggestion.
pub fn get_proposal(conn: &Connection, id: &str) -> Result<Option<Proposal>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT id, kind, page_id, base_rev, ops_json, diff_md, manifest_json,
                    produced_by_json, status, created_at, decided_at
             FROM mem_proposals WHERE id = ?1",
            params![id],
            row_to_proposal,
        )
        .optional()?)
}

/// Accepts the suggestion; the line write + status are in the same transaction.
pub fn accept_proposal(conn: &mut Connection, id: &str, now: &str) -> Result<String, StoreError> {
    accept_inner(conn, id, None, false, now)
}

/// Accept with edits: the caller's `ops_json` is used and the written
/// lines become `user` (locked). An empty `edited_ops` accepts the original.
pub fn accept_proposal_edited(
    conn: &mut Connection,
    id: &str,
    edited_ops: Option<&str>,
    now: &str,
) -> Result<String, StoreError> {
    accept_inner(conn, id, edited_ops, true, now)
}

fn accept_inner(
    conn: &mut Connection,
    id: &str,
    edited_ops: Option<&str>,
    force_user: bool,
    now: &str,
) -> Result<String, StoreError> {
    let tx = conn.transaction()?;
    let proposal =
        get_proposal(&tx, id)?.ok_or_else(|| StoreError::NotFound(format!("proposal {id}")))?;
    if proposal.status != "pending" {
        return Err(StoreError::Conflict(format!(
            "proposal {id} is not pending"
        )));
    }
    let ops_json = edited_ops.unwrap_or(&proposal.ops_json);
    let ops = parse_ops(ops_json)?;
    validate_ops(&tx, &ops, force_user)?;
    ensure_not_forgotten(&tx, &ops)?;
    if !force_user {
        validate_manifest(&proposal.manifest_json, &ops)?;
    }
    if let Some(page_id) = &proposal.page_id {
        let page = require_page(&tx, page_id)?;
        if let Some(base_rev) = proposal.base_rev
            && base_rev != page.rev
        {
            tx.execute(
                "UPDATE mem_proposals SET status = 'stale', decided_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            tx.commit()?;
            return Err(StoreError::Conflict(
                "proposal base_rev is stale; marked stale".to_owned(),
            ));
        }
    }
    let author = if force_user { "user" } else { "apprentice" };
    let mut target_page: Option<String> = None;
    for op in &ops {
        let page_id = apply_op(&tx, op, id, author, force_user, now)?;
        target_page = Some(page_id);
    }
    tx.execute(
        "UPDATE mem_proposals SET status = 'accepted', ops_json = ?2, decided_at = ?3
         WHERE id = ?1",
        params![id, ops_json, now],
    )?;
    tx.commit()?;
    target_page.ok_or_else(|| StoreError::Conflict("proposal has no operations".to_owned()))
}

/// Rejects the suggestion and suppresses the same operation digest until `until`.
pub fn reject_proposal(
    conn: &mut Connection,
    id: &str,
    until: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    let proposal =
        get_proposal(&tx, id)?.ok_or_else(|| StoreError::NotFound(format!("proposal {id}")))?;
    if proposal.status != "pending" {
        return Err(StoreError::Conflict(format!(
            "proposal {id} is not pending"
        )));
    }
    let key = suppression_key(&proposal.ops_json);
    tx.execute(
        "INSERT INTO mem_suppress (key_hash, reason, until) VALUES (?1, 'rejected', ?2)
         ON CONFLICT(key_hash) DO UPDATE SET reason = 'rejected', until = excluded.until",
        params![key, until],
    )?;
    tx.execute(
        "UPDATE mem_proposals SET status = 'rejected', decided_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    tx.commit()?;
    Ok(())
}

/// Marks pending suggestions `stale` when the page is changed outside.
pub fn stale_pending_for_page(
    conn: &Connection,
    page_id: &str,
    now: &str,
) -> Result<u32, StoreError> {
    let changed = conn.execute(
        "UPDATE mem_proposals SET status = 'stale', decided_at = ?2
         WHERE status = 'pending' AND page_id = ?1",
        params![page_id, now],
    )?;
    Ok(u32::try_from(changed).unwrap_or(u32::MAX))
}

/// Applies the suggestion operations. The caller opens the transaction.
fn apply_op(
    tx: &Connection,
    op: &ProposalOp,
    proposal_id: &str,
    author: &str,
    force_user: bool,
    now: &str,
) -> Result<String, StoreError> {
    match op {
        ProposalOp::CreatePage {
            page_id,
            kind,
            title,
            subkind,
            book_id,
            aliases,
            lines,
        } => {
            if crate::memory::get_page(tx, page_id)?.is_some() {
                return Err(StoreError::Conflict(format!(
                    "page {page_id} already exists"
                )));
            }
            create_page_in_tx(
                tx,
                &NewMemoryPage {
                    id: page_id.clone(),
                    kind: kind.clone(),
                    title: title.clone(),
                    subkind: subkind.clone(),
                    book_id: book_id.clone(),
                    aliases: aliases.clone(),
                    produced_by: None,
                    created_at: now.to_owned(),
                    updated_at: now.to_owned(),
                },
            )?;
            if !lines.is_empty() {
                let mut page = require_page(tx, page_id)?;
                let mut document = parse_page(&page.body_md)
                    .map_err(|error| StoreError::Conflict(error.to_string()))?;
                let mut next = next_citation(&document);
                for proposed in lines {
                    let line =
                        build_line(tx, &page.id, proposed, author, force_user, &mut next, now)?;
                    document.lines.push(line);
                }
                document.renumber();
                store_document(
                    tx,
                    &mut page,
                    &document,
                    author,
                    Some(proposal_id),
                    Some("{\"source\":\"proposal\"}"),
                    now,
                )?;
            }
            Ok(page_id.clone())
        }
        ProposalOp::AppendLine { page_id, line } => {
            let mut page = require_page(tx, page_id)?;
            let mut document = parse_page(&page.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            let mut next = next_citation(&document);
            let built = build_line(tx, &page.id, line, author, force_user, &mut next, now)?;
            document.lines.push(built);
            document.renumber();
            store_document(
                tx,
                &mut page,
                &document,
                author,
                Some(proposal_id),
                Some("{\"source\":\"proposal\"}"),
                now,
            )?;
            Ok(page_id.clone())
        }
        ProposalOp::EditLine {
            page_id,
            line_id,
            line,
        } => {
            let mut page = require_page(tx, page_id)?;
            let mut document = parse_page(&page.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            let Some(index) = document
                .lines
                .iter()
                .position(|line| line.line_id == *line_id)
            else {
                return Err(StoreError::NotFound(format!("line {line_id}")));
            };
            ensure_apprentice_line(&document.lines[index])?;
            let mut next = next_citation(&document);
            let built = build_line(tx, &page.id, line, author, force_user, &mut next, now)?;
            let mut replacement = built;
            replacement.line_id = line_id.clone();
            replacement.ord = document.lines[index].ord;
            document.lines[index] = replacement;
            document.renumber();
            store_document(
                tx,
                &mut page,
                &document,
                author,
                Some(proposal_id),
                Some("{\"source\":\"proposal\"}"),
                now,
            )?;
            Ok(page_id.clone())
        }
        ProposalOp::RetireLine { page_id, line_id } => {
            let mut page = require_page(tx, page_id)?;
            let mut document = parse_page(&page.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            let Some(index) = document
                .lines
                .iter()
                .position(|line| line.line_id == *line_id)
            else {
                return Err(StoreError::NotFound(format!("line {line_id}")));
            };
            ensure_apprentice_line(&document.lines[index])?;
            document.lines.remove(index);
            document.renumber();
            store_document(
                tx,
                &mut page,
                &document,
                author,
                Some(proposal_id),
                Some("{\"source\":\"proposal\"}"),
                now,
            )?;
            Ok(page_id.clone())
        }
        ProposalOp::AddLink {
            page_id,
            target,
            citations,
        } => {
            if target.trim().is_empty() || target.contains("]]") || target.contains(['\n', '\r']) {
                return Err(StoreError::Conflict("invalid wikilink target".to_owned()));
            }
            let proposed = ProposalLine {
                text: format!("[[{}]]", target.trim()),
                citations: citations.clone(),
            };
            let mut page = require_page(tx, page_id)?;
            let mut document = parse_page(&page.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            let mut next = next_citation(&document);
            let built = build_line(tx, &page.id, &proposed, author, force_user, &mut next, now)?;
            document.lines.push(built);
            document.renumber();
            store_document(
                tx,
                &mut page,
                &document,
                author,
                Some(proposal_id),
                Some("{\"source\":\"proposal\"}"),
                now,
            )?;
            Ok(page_id.clone())
        }
        ProposalOp::MergePages {
            source_page_id,
            target_page_id,
        } => {
            if source_page_id == target_page_id {
                return Err(StoreError::Conflict(
                    "cannot merge a page with itself".to_owned(),
                ));
            }
            let mut target = require_page(tx, target_page_id)?;
            let source = require_page(tx, source_page_id)?;
            let source_doc = parse_page(&source.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            let mut document = parse_page(&target.body_md)
                .map_err(|error| StoreError::Conflict(error.to_string()))?;
            for mut line in source_doc.lines {
                // A user line stays locked; its author is preserved.
                line.ord = document.lines.len() as i64;
                document.lines.push(line);
            }
            document.renumber();
            document.renumber_citations();
            store_document(
                tx,
                &mut target,
                &document,
                author,
                Some(proposal_id),
                Some("{\"source\":\"proposal\"}"),
                now,
            )?;
            tx.execute(
                "UPDATE mem_pages SET deleted_at = ?2, sync_state = 'db_ahead' WHERE id = ?1",
                params![source_page_id, now],
            )?;
            tx.execute(
                "DELETE FROM mem_pages_fts WHERE id = ?1",
                params![source_page_id],
            )?;
            Ok(target_page_id.clone())
        }
    }
}

fn ensure_apprentice_line(line: &MemoryLine) -> Result<(), StoreError> {
    if line.author == LineAuthor::User || line.user_edited {
        return Err(StoreError::Conflict(
            "user lines are locked; apprentice cannot edit or retire them".to_owned(),
        ));
    }
    Ok(())
}

fn build_line(
    tx: &Connection,
    page_id: &str,
    proposed: &ProposalLine,
    author: &str,
    force_user: bool,
    next: &mut usize,
    now: &str,
) -> Result<MemoryLine, StoreError> {
    let line_author = if force_user {
        LineAuthor::User
    } else {
        LineAuthor::Apprentice
    };
    if force_user {
        if proposed.text.trim().is_empty() || proposed.text.contains(['\n', '\r']) {
            return Err(StoreError::Conflict("edited line is empty".to_owned()));
        }
        if proposed.text.len() > booksmith_core::memory::PAGE_SOFT_LIMIT {
            return Err(StoreError::Conflict("edited line is too large".to_owned()));
        }
    } else {
        if matches!(author, "user" | "system") {
            return Err(StoreError::Conflict(
                "apprentice write path requires apprentice author".to_owned(),
            ));
        }
        validate_apprentice_line(&proposed.text).map_err(|reason| {
            StoreError::Conflict(format!("apprentice line rejected: {reason}"))
        })?;
        if proposed.text.chars().count() > APPRENTICE_LINE_MAX_CHARS {
            return Err(StoreError::Conflict(
                "apprentice line is too long".to_owned(),
            ));
        }
        if proposed.citations.is_empty() {
            return Err(StoreError::Conflict(
                "apprentice line needs a verified citation".to_owned(),
            ));
        }
    }
    let mut citations = proposed.citations.clone();
    let mut text = proposed.text.trim().replace(['\r', '\n'], " ");
    for citation in &mut citations {
        validate_citation(tx, citation)?;
        let old_key = citation.key.clone();
        let new_key = format!("c{next}");
        *next += 1;
        if old_key != new_key {
            text = text.replace(&format!("[^{old_key}]"), &format!("[^{new_key}]"));
        }
        citation.key = new_key;
    }
    if !citations.is_empty() {
        for citation in &citations {
            if !text.contains(&format!("[^{}]", citation.key)) {
                text.push_str(&citation.ref_marker());
            }
        }
    }
    let line_id = format!(
        "ln_{}",
        &sha256_hex(
            format!("{page_id}\0{now}\0{}\0{text}", sha256_hex(text.as_bytes())).as_bytes()
        )[..16]
    );
    Ok(MemoryLine {
        line_id,
        ord: 0,
        author: line_author,
        user_edited: false,
        text,
        citations,
    })
}

fn next_citation(document: &PageDocument) -> usize {
    let mut max = 0usize;
    for line in &document.lines {
        for citation in &line.citations {
            if let Some(number) = citation
                .key
                .strip_prefix('c')
                .and_then(|value| value.parse().ok())
            {
                max = max.max(number);
            }
        }
    }
    max + 1
}

/// Verifies that citations point only to sources present in the prompt
/// manifest ("a citation must point to a source in the prompt"). Source
/// format: `{"sources":[{"kind":"annotation","id":"a1"}]}`. If there are no citations at all
/// the manifest may be empty; the rule is not applied for accept-with-edits (user line).
fn validate_manifest(manifest_json: &str, ops: &[ProposalOp]) -> Result<(), StoreError> {
    let mut citations: Vec<&Citation> = Vec::new();
    for op in ops {
        match op {
            ProposalOp::CreatePage { lines, .. } => {
                for line in lines {
                    citations.extend(line.citations.iter());
                }
            }
            ProposalOp::AppendLine { line, .. } | ProposalOp::EditLine { line, .. } => {
                citations.extend(line.citations.iter());
            }
            ProposalOp::AddLink { citations: add, .. } => {
                citations.extend(add.iter());
            }
            ProposalOp::RetireLine { .. } | ProposalOp::MergePages { .. } => {}
        }
    }
    if citations.is_empty() {
        return Ok(());
    }
    let value: Value = serde_json::from_str(manifest_json)
        .map_err(|_| StoreError::Conflict("proposal manifest is not valid JSON".to_owned()))?;
    let Some(sources) = value.get("sources").and_then(Value::as_array) else {
        return Err(StoreError::Conflict(
            "proposal manifest has no sources".to_owned(),
        ));
    };
    let allowed: std::collections::BTreeSet<(String, String)> = sources
        .iter()
        .filter_map(|source| {
            let kind = source.get("kind")?.as_str()?.to_owned();
            let id = source.get("id")?.as_str()?.to_owned();
            Some((kind, id))
        })
        .collect();
    for citation in citations {
        let wanted = match &citation.source {
            CitationSource::Book { book_id, .. } => ("book", book_id.clone()),
            CitationSource::Annotation { annotation_id } => ("annotation", annotation_id.clone()),
            CitationSource::Stat { day } => ("stat", day.clone()),
            CitationSource::User => continue,
        };
        if !allowed.contains(&(wanted.0.to_owned(), wanted.1)) {
            return Err(StoreError::Conflict(
                "citation source is not present in the proposal manifest".to_owned(),
            ));
        }
    }
    Ok(())
}

fn ensure_not_forgotten(conn: &Connection, ops: &[ProposalOp]) -> Result<(), StoreError> {
    let mut keys = Vec::new();
    for op in ops {
        match op {
            ProposalOp::CreatePage { page_id, title, .. } => {
                keys.push(format!("forgotten:page:{}", sha256_hex(page_id.as_bytes())));
                keys.push(format!(
                    "forgotten:title:{}",
                    sha256_hex(fold(title).as_bytes())
                ));
            }
            ProposalOp::AppendLine { page_id, .. }
            | ProposalOp::EditLine { page_id, .. }
            | ProposalOp::RetireLine { page_id, .. }
            | ProposalOp::AddLink { page_id, .. } => {
                keys.push(format!("forgotten:page:{}", sha256_hex(page_id.as_bytes())));
            }
            ProposalOp::MergePages {
                source_page_id,
                target_page_id,
            } => {
                keys.push(format!(
                    "forgotten:page:{}",
                    sha256_hex(source_page_id.as_bytes())
                ));
                keys.push(format!(
                    "forgotten:page:{}",
                    sha256_hex(target_page_id.as_bytes())
                ));
            }
        }
    }
    for key in keys {
        let forgotten: bool = conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM mem_suppress
                 WHERE key_hash = ?1 AND reason = 'forgotten'
             )",
            params![key],
            |row| row.get(0),
        )?;
        if forgotten {
            return Err(StoreError::Conflict(
                "this page or term was forgotten; it cannot be proposed again".to_owned(),
            ));
        }
    }
    Ok(())
}

fn validate_ops(conn: &Connection, ops: &[ProposalOp], edited: bool) -> Result<(), StoreError> {
    if ops.is_empty() {
        return Err(StoreError::Conflict(
            "proposal needs at least one operation".to_owned(),
        ));
    }
    if ops.len() > 20 {
        return Err(StoreError::Conflict(
            "too many proposal operations".to_owned(),
        ));
    }
    for op in ops {
        match op {
            ProposalOp::CreatePage {
                page_id,
                kind,
                title,
                subkind,
                book_id,
                lines,
                ..
            } => {
                if PageKind::parse(kind).is_none() {
                    return Err(StoreError::Conflict("unknown page kind".to_owned()));
                }
                if title.trim().is_empty() || title.chars().count() > 300 {
                    return Err(StoreError::Conflict("invalid page title".to_owned()));
                }
                if subkind.is_some() && PageKind::parse(kind) != Some(PageKind::Concept) {
                    return Err(StoreError::Conflict(
                        "subkind is only valid for concept pages".to_owned(),
                    ));
                }
                if crate::memory::get_page(conn, page_id)?.is_some() {
                    return Err(StoreError::Conflict(
                        "create_page target already exists".to_owned(),
                    ));
                }
                if let Some(book_id) = book_id {
                    let exists: bool = conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
                        params![book_id],
                        |row| row.get(0),
                    )?;
                    if !exists {
                        return Err(StoreError::NotFound(format!("book {book_id}")));
                    }
                }
                for line in lines {
                    validate_proposed_line(conn, line, edited)?;
                }
            }
            ProposalOp::AppendLine { page_id, line } => {
                require_page(conn, page_id)?;
                validate_proposed_line(conn, line, edited)?;
            }
            ProposalOp::EditLine {
                page_id,
                line_id,
                line,
            } => {
                let document = page_document(conn, page_id)?;
                let target = document
                    .lines
                    .iter()
                    .find(|candidate| candidate.line_id == *line_id)
                    .ok_or_else(|| StoreError::NotFound(format!("line {line_id}")))?;
                ensure_apprentice_line(target)?;
                validate_proposed_line(conn, line, edited)?;
            }
            ProposalOp::RetireLine { page_id, line_id } => {
                let document = page_document(conn, page_id)?;
                let target = document
                    .lines
                    .iter()
                    .find(|candidate| candidate.line_id == *line_id)
                    .ok_or_else(|| StoreError::NotFound(format!("line {line_id}")))?;
                ensure_apprentice_line(target)?;
            }
            ProposalOp::AddLink {
                page_id,
                target,
                citations,
            } => {
                require_page(conn, page_id)?;
                if target.trim().is_empty() || target.contains("]]") {
                    return Err(StoreError::Conflict("invalid wikilink target".to_owned()));
                }
                let line = ProposalLine {
                    text: format!("[[{target}]]"),
                    citations: citations.clone(),
                };
                validate_proposed_line(conn, &line, edited)?;
            }
            ProposalOp::MergePages {
                source_page_id,
                target_page_id,
            } => {
                if source_page_id == target_page_id {
                    return Err(StoreError::Conflict(
                        "cannot merge a page with itself".to_owned(),
                    ));
                }
                require_page(conn, source_page_id)?;
                require_page(conn, target_page_id)?;
            }
        }
    }
    Ok(())
}

fn validate_proposed_line(
    conn: &Connection,
    line: &ProposalLine,
    edited: bool,
) -> Result<(), StoreError> {
    if line.text.trim().is_empty() || line.text.contains(['\n', '\r']) {
        return Err(StoreError::Conflict("proposal line is empty".to_owned()));
    }
    if line.text.chars().count() > APPRENTICE_LINE_MAX_CHARS && !edited {
        return Err(StoreError::Conflict(
            "apprentice line is too long".to_owned(),
        ));
    }
    if !edited {
        validate_apprentice_line(&line.text).map_err(|reason| {
            StoreError::Conflict(format!("apprentice line rejected: {reason}"))
        })?;
        if line.citations.is_empty() {
            return Err(StoreError::Conflict(
                "apprentice line needs at least one citation".to_owned(),
            ));
        }
    }
    for citation in &line.citations {
        validate_citation(conn, citation)?;
    }
    Ok(())
}

fn parse_ops(ops_json: &str) -> Result<Vec<ProposalOp>, StoreError> {
    let value: serde_json::Value = serde_json::from_str(ops_json).map_err(|error| {
        StoreError::Conflict(format!("proposal ops is not valid JSON: {error}"))
    })?;
    if value.is_array() {
        serde_json::from_value(value)
            .map_err(|error| StoreError::Conflict(format!("invalid proposal ops: {error}")))
    } else {
        let op: ProposalOp = serde_json::from_value(value)
            .map_err(|error| StoreError::Conflict(format!("invalid proposal op: {error}")))?;
        Ok(vec![op])
    }
}

fn suppression_key(ops_json: &str) -> String {
    sha256_hex(ops_json.trim().as_bytes())
}

fn suppress_reason(
    conn: &Connection,
    key_hash: &str,
    now: &str,
) -> Result<Option<String>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT reason, until FROM mem_suppress WHERE key_hash = ?1",
            params![key_hash],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()?
        .and_then(|(reason, until)| {
            let active = match (&reason, &until) {
                (Some(reason), _) if reason == "forgotten" => true,
                (_, None) => true,
                (_, Some(until)) => until.as_str() > now,
            };
            active.then(|| reason.unwrap_or_else(|| "suppressed".to_owned()))
        }))
}

fn row_to_proposal(row: &Row<'_>) -> rusqlite::Result<Proposal> {
    Ok(Proposal {
        id: row.get(0)?,
        kind: row.get(1)?,
        page_id: row.get(2)?,
        base_rev: row.get(3)?,
        ops_json: row.get(4)?,
        diff_md: row.get(5)?,
        manifest_json: row.get(6)?,
        produced_by_json: row.get(7)?,
        status: row.get(8)?,
        created_at: row.get(9)?,
        decided_at: row.get(10)?,
    })
}

// --------------------------------------------------------------- Generators

/// "Page draft for this book" (AI-free): at most five
/// standout lines from the notes; each line cites `note/`. Only produces a suggestion.
pub fn generate_book_page(
    page_id: &str,
    book_id: &str,
    title: &str,
    notes: &[GeneratorNote],
) -> Option<GeneratedProposal> {
    let selected: Vec<&GeneratorNote> = notes
        .iter()
        .filter(|note| note.book_id == book_id)
        .filter(|note| {
            note.note
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
                || note
                    .quote
                    .as_deref()
                    .is_some_and(|value| !value.trim().is_empty())
        })
        .take(5)
        .collect();
    if selected.is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    let mut sources = Vec::new();
    for (index, note) in selected.iter().enumerate() {
        let raw = note
            .note
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .or(note.quote.as_deref())
            .unwrap_or_default();
        let text = truncate_chars(raw.trim(), 280);
        let key = format!("c{}", index + 1);
        let citation = note_citation(note, &key);
        lines.push(json!({
            "text": format!("{text}[^{key}]"),
            "citations": [citation],
        }));
        sources.push(json!({"kind": "annotation", "id": note.annotation_id}));
    }
    let ops = json!({
        "op": "create_page",
        "page_id": page_id,
        "kind": "book",
        "title": title,
        "book_id": book_id,
        "lines": lines,
    });
    Some(GeneratedProposal {
        kind: "create_page".to_owned(),
        ops_json: ops.to_string(),
        diff_md: format!(
            "+ {} satır (kaynak: {} not)",
            selected.len(),
            selected.len()
        ),
        manifest_json: json!({"generator": "book_page", "sources": sources}).to_string(),
        produced_by_json: json!({
            "profile": "local", "model": "none", "generator": "book_page", "prompt_v": 1
        })
        .to_string(),
    })
}

/// "Common term": a concept page draft
/// for a term that appears in at least three separate notes. No model; counting with `fold()`, a small stop list.
pub fn generate_common_term(page_id: &str, notes: &[GeneratorNote]) -> Option<GeneratedProposal> {
    let mut counts: std::collections::BTreeMap<String, (usize, String)> =
        std::collections::BTreeMap::new();
    for note in notes {
        let joined = format!(
            "{} {}",
            note.quote.as_deref().unwrap_or_default(),
            note.note.as_deref().unwrap_or_default()
        );
        let mut seen = std::collections::BTreeSet::new();
        for word in joined.split(|ch: char| !ch.is_alphanumeric()) {
            let folded = fold(word);
            if folded.chars().count() < 4
                || STOP_WORDS.contains(&folded.as_str())
                || !seen.insert(folded.clone())
            {
                continue;
            }
            let entry = counts.entry(folded).or_insert_with(|| (0, word.to_owned()));
            entry.0 += 1;
            if entry.1.chars().next().is_some_and(|ch| ch.is_lowercase())
                && word.chars().next().is_some_and(|ch| ch.is_uppercase())
            {
                entry.1 = word.to_owned();
            }
        }
    }
    let (term_folded, (_count, term)) = counts
        .into_iter()
        .filter(|(_, (count, _))| *count >= 3)
        .max_by(|left, right| left.1.0.cmp(&right.1.0).then_with(|| right.0.cmp(&left.0)))?;
    let mut lines = Vec::new();
    let mut sources = Vec::new();
    let mut key_index = 1usize;
    for note in notes {
        let joined = format!(
            "{} {}",
            note.quote.as_deref().unwrap_or_default(),
            note.note.as_deref().unwrap_or_default()
        );
        if !fold(&joined)
            .split(|ch: char| !ch.is_alphanumeric())
            .any(|word| word == term_folded)
        {
            continue;
        }
        let key = format!("c{key_index}");
        key_index += 1;
        let citation = note_citation(note, &key);
        lines.push(json!({
            "text": format!("Bir notta geçiyor: {term}.[^{key}]"),
            "citations": [citation],
        }));
        sources.push(json!({"kind": "annotation", "id": note.annotation_id}));
        if lines.len() >= 5 {
            break;
        }
    }
    if lines.len() < 3 {
        return None;
    }
    let ops = json!({
        "op": "create_page",
        "page_id": page_id,
        "kind": "concept",
        "subkind": "term",
        "title": term,
        "lines": lines,
    });
    Some(GeneratedProposal {
        kind: "create_page".to_owned(),
        ops_json: ops.to_string(),
        diff_md: format!("+ kavram sayfası: {term} ({} kaynak)", sources.len()),
        manifest_json: json!({"generator": "common_term", "term": term, "sources": sources})
            .to_string(),
        produced_by_json: json!({
            "profile": "local", "model": "none", "generator": "common_term", "prompt_v": 1
        })
        .to_string(),
    })
}

fn note_citation(note: &GeneratorNote, key: &str) -> Citation {
    let quote = note.quote.clone().filter(|value| !value.trim().is_empty());
    Citation {
        key: key.to_owned(),
        source: CitationSource::Annotation {
            annotation_id: note.annotation_id.clone(),
        },
        locator_json: None,
        quote_hash: quote.as_deref().map(short_hash),
        quote,
        anchored_hash: None,
        reveals_ord: None,
        verified: true,
    }
}

fn truncate_chars(text: &str, limit: usize) -> String {
    let mut out: String = text
        .replace(['\r', '\n'], " ")
        .chars()
        .take(limit)
        .collect();
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

const STOP_WORDS: &[&str] = &[
    "bir", "bu", "ve", "ile", "icin", "gibi", "ama", "daha", "cok", "olarak", "the", "and", "that",
    "this", "with", "from", "have", "were", "your", "you", "not", "for", "are", "was", "but",
    "his", "her", "they", "them", "into", "when", "what", "which", "their", "there",
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{MemoryPage, NewMemoryLine, add_user_line};

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("proposals.db");
        let mut conn = crate::open(&path).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        conn.execute(
            "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status)
             VALUES ('b1', 'C:\\x.pdf', 'c:\\x.pdf', 'x.pdf', 'pdf', 1, 'q', 'X', 'x', 't', 't', 'ok')",
            [],
        )
        .expect("book");
        conn.execute(
            "INSERT INTO annotations (id, book_id, kind, locator_json, anchored_hash, quote, note,
                anchor_state, created_at, updated_at)
             VALUES ('a1', 'b1', 'highlight', '{\"v\":1,\"type\":\"pdf\",\"page\":1}', 'q',
                     'Işık', 'not', 'ok', 't', 't')",
            [],
        )
        .expect("annotation");
        (dir, conn)
    }

    fn page(conn: &mut Connection, title: &str) -> MemoryPage {
        crate::memory::create_page(
            conn,
            &NewMemoryPage {
                id: format!("mp_{}", short_hash(title)),
                kind: "concept".to_owned(),
                title: title.to_owned(),
                subkind: None,
                book_id: None,
                aliases: Vec::new(),
                produced_by: None,
                created_at: "2026-11-11T10:00:00Z".to_owned(),
                updated_at: "2026-11-11T10:00:00Z".to_owned(),
            },
        )
        .expect("page")
    }

    fn citation(key: &str) -> Citation {
        Citation {
            key: key.to_owned(),
            source: CitationSource::Annotation {
                annotation_id: "a1".to_owned(),
            },
            locator_json: None,
            quote: Some("Işık".to_owned()),
            quote_hash: Some("h".to_owned()),
            anchored_hash: None,
            reveals_ord: None,
            verified: true,
        }
    }

    fn append_proposal(page_id: &str, id: &str) -> NewProposal {
        NewProposal {
            id: id.to_owned(),
            kind: "append_line".to_owned(),
            page_id: Some(page_id.to_owned()),
            base_rev: Some(1),
            ops_json: json!({
                "op": "append_line",
                "page_id": page_id,
                "line": {
                    "text": "Yeni iddia.[^c1]",
                    "citations": [citation("c1")],
                }
            })
            .to_string(),
            diff_md: Some("+ Yeni iddia.".to_owned()),
            manifest_json: "{\"sources\":[{\"kind\":\"annotation\",\"id\":\"a1\"}]}".to_owned(),
            produced_by_json: "{\"model\":\"none\"}".to_owned(),
            created_at: "2026-11-11T10:01:00Z".to_owned(),
        }
    }

    #[test]
    fn proposal_is_not_written_until_accepted() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Hafıza");
        let proposal = append_proposal(&page.id, "pr_1");
        create_proposal(&mut conn, &proposal).expect("create proposal");
        let body_before = crate::memory::get_page(&conn, &page.id)
            .expect("get")
            .expect("page")
            .body_md;
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mem_lines WHERE page_id = ?1",
                params![page.id],
                |row| row.get::<_, i64>(0)
            )
            .expect("count"),
            0,
            "pending proposal must not write lines"
        );
        accept_proposal(&mut conn, "pr_1", "2026-11-11T10:02:00Z").expect("accept");
        let body_after = crate::memory::get_page(&conn, &page.id)
            .expect("get")
            .expect("page")
            .body_md;
        assert_ne!(body_before, body_after);
        assert_eq!(
            conn.query_row(
                "SELECT status FROM mem_proposals WHERE id = 'pr_1'",
                [],
                |row| row.get::<_, String>(0)
            )
            .expect("status"),
            "accepted"
        );
    }

    #[test]
    fn apprentice_cannot_edit_or_retire_a_user_line() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Kilit");
        let user_line = add_user_line(
            &mut conn,
            &page.id,
            &NewMemoryLine {
                text: "benim satırım".to_owned(),
                citations: Vec::new(),
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("add");
        for (kind, ops) in [
            (
                "edit_line",
                json!({"op":"edit_line","page_id":page.id,"line_id":user_line.line_id,"line":{
                    "text":"ele geçir.[^c1]","citations":[citation("c1")]}}),
            ),
            (
                "retire_line",
                json!({"op":"retire_line","page_id":page.id,"line_id":user_line.line_id}),
            ),
        ] {
            let proposal = NewProposal {
                id: format!("pr_{kind}"),
                kind: kind.to_owned(),
                page_id: Some(page.id.clone()),
                base_rev: Some(2),
                ops_json: ops.to_string(),
                diff_md: None,
                manifest_json: "{}".to_owned(),
                produced_by_json: "{}".to_owned(),
                created_at: "2026-11-11T10:02:00Z".to_owned(),
            };
            assert!(
                create_proposal(&mut conn, &proposal).is_err(),
                "{kind} must be refused before it is shown"
            );
        }
        // The user line is still there and locked.
        let doc = page_document(&conn, &page.id).expect("doc");
        assert_eq!(doc.lines.len(), 1);
        assert_eq!(doc.lines[0].author, LineAuthor::User);
    }

    #[test]
    fn sourceless_or_unsafe_apprentice_line_is_never_shown() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Kaynak");
        let mut proposal = append_proposal(&page.id, "pr_unsafe");
        proposal.ops_json = json!({
            "op":"append_line","page_id":page.id,"line":{"text":"http://x","citations":[citation("c1")]}
        })
        .to_string();
        assert!(create_proposal(&mut conn, &proposal).is_err());
        proposal.id = "pr_empty".to_owned();
        proposal.ops_json = json!({
            "op":"append_line","page_id":page.id,"line":{"text":"kaynak yok","citations":[]}
        })
        .to_string();
        assert!(create_proposal(&mut conn, &proposal).is_err());
        assert!(list_pending(&conn).expect("list").is_empty());
    }

    #[test]
    fn reject_suppresses_the_same_ops_for_30_days() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Ret");
        create_proposal(&mut conn, &append_proposal(&page.id, "pr_ret")).expect("proposal");
        reject_proposal(
            &mut conn,
            "pr_ret",
            Some("2026-12-11T10:00:00Z"),
            "2026-11-11T10:02:00Z",
        )
        .expect("reject");
        let mut again = append_proposal(&page.id, "pr_again");
        again.ops_json = append_proposal(&page.id, "pr_x").ops_json;
        assert!(create_proposal(&mut conn, &again).is_err());
    }

    #[test]
    fn edited_acceptance_writes_a_locked_user_line() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Düzenle");
        create_proposal(&mut conn, &append_proposal(&page.id, "pr_edit")).expect("proposal");
        let edited = json!({
            "op":"append_line","page_id":page.id,"line":{"text":"Benim düzenlemem.","citations":[]}
        })
        .to_string();
        accept_proposal_edited(&mut conn, "pr_edit", Some(&edited), "2026-11-11T10:02:00Z")
            .expect("accept edited");
        let doc = page_document(&conn, &page.id).expect("doc");
        assert_eq!(doc.lines.last().expect("line").author, LineAuthor::User);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM mem_revisions WHERE page_id = ?1 AND author = 'user'",
                params![page.id],
                |row| row.get::<_, i64>(0)
            )
            .expect("revision"),
            2
        );
    }

    #[test]
    fn citation_must_be_present_in_the_prompt_manifest() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Manifest");
        let mut proposal = append_proposal(&page.id, "pr_manifest");
        proposal.manifest_json = "{\"sources\":[]}".to_owned();
        assert!(create_proposal(&mut conn, &proposal).is_err());
        proposal.manifest_json =
            "{\"sources\":[{\"kind\":\"annotation\",\"id\":\"a1\"}]}".to_owned();
        create_proposal(&mut conn, &proposal).expect("manifest source exists");
    }

    #[test]
    fn forgotten_page_or_title_is_not_proposed_again() {
        let (_dir, mut conn) = db();
        let page = page(&mut conn, "Unutulan");
        crate::forget::forget_page(&mut conn, &page.id, "2026-11-11T10:02:00Z").expect("forget");
        let proposal = NewProposal {
            id: "pr_forgotten".to_owned(),
            kind: "create_page".to_owned(),
            page_id: None,
            base_rev: None,
            ops_json: json!({
                "op": "create_page",
                "page_id": page.id,
                "kind": "concept",
                "title": "Unutulan",
                "lines": []
            })
            .to_string(),
            diff_md: None,
            manifest_json: "{}".to_owned(),
            produced_by_json: "{}".to_owned(),
            created_at: "2026-11-11T10:03:00Z".to_owned(),
        };
        assert!(create_proposal(&mut conn, &proposal).is_err());
        assert!(list_pending(&conn).expect("list").is_empty());
    }

    #[test]
    fn generators_only_return_proposals() {
        let notes = vec![
            GeneratorNote {
                annotation_id: "a1".to_owned(),
                book_id: "b1".to_owned(),
                quote: Some("Işık".to_owned()),
                note: Some("Işık üzerine".to_owned()),
            },
            GeneratorNote {
                annotation_id: "a2".to_owned(),
                book_id: "b1".to_owned(),
                quote: Some("Işık ve gölge".to_owned()),
                note: Some("Işık yine".to_owned()),
            },
            GeneratorNote {
                annotation_id: "a3".to_owned(),
                book_id: "b1".to_owned(),
                quote: Some("Işık her yerde".to_owned()),
                note: Some("Işık notu".to_owned()),
            },
        ];
        let book = generate_book_page("mp_book", "b1", "Kitap", &notes).expect("book proposal");
        assert_eq!(book.kind, "create_page");
        assert!(book.ops_json.contains("create_page"));
        let term = generate_common_term("mp_term", &notes).expect("term proposal");
        assert!(term.ops_json.contains("concept"));
        // The generator does not touch the DB: there is no DB at all in this test.
        assert!(parse_ops(&book.ops_json).expect("ops").len() == 1);
    }
}
