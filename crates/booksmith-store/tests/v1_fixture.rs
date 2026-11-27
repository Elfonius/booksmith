//! Real migration tests on a synthetic schema-v1 fixture (`scripts/smoke/fixtures/v1/`,
//! produced **with the first-version exe**; see `scripts/smoke/make-v1-fixture.mjs`).
//!
//! So the fixture can be committed to the repo, its paths were rewritten to a synthetic root (`C:\bs-fixture`);
//! `fixture_contains_no_user_profile_path` checks this on every run with byte comparisons.

use std::path::{Path, PathBuf};

use booksmith_store::{LATEST_SCHEMA_VERSION, get_progress, list_annotations, migrate, open};
use rusqlite::Connection;
use serde_json::Value;

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/smoke/fixtures/v1")
}

fn read(name: &str) -> Vec<u8> {
    let path = fixture_dir().join(name);
    std::fs::read(&path).unwrap_or_else(|err| panic!("fixture file {name} unreadable: {err}"))
}

/// A TEMPORARY COPY of the fixture (so it can be opened in WAL mode); the original file is untouched.
fn fixture_copy() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("booksmith.db");
    std::fs::write(&path, read("booksmith.db")).expect("copy fixture");
    (dir, path)
}

fn expected() -> Value {
    serde_json::from_slice(&read("expected.json")).expect("expected.json is valid JSON")
}

/// ASCII case-insensitive substring search (byte level).
fn contains_ci(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && haystack.windows(needle.len()).any(|window| {
            window
                .iter()
                .zip(needle)
                .all(|(a, b)| a.eq_ignore_ascii_case(b))
        })
}

fn utf16le(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

/// `X:\Users` / `X:/Users` (in the view downcast from UTF-8 or UTF-16LE to ASCII).
fn has_drive_user(ascii: &[u8]) -> bool {
    ascii.windows(9).any(|w| {
        w[0].is_ascii_alphabetic()
            && w[1] == b':'
            && (w[2] == 0x5c || w[2] == b'/') // 0x5c = backslash
            && w[3..8].eq_ignore_ascii_case(b"users")
            && (w[8] == 0x5c || w[8] == b'/')
    })
}

/// This machine's user names (very short names give false positives: >= 3 characters).
fn machine_user_names() -> Vec<String> {
    let mut names: Vec<String> = ["USERNAME", "USER"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .filter(|name| name.chars().count() >= 3)
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Forbidden patterns in a file's contents (UTF-8 and UTF-16LE); empty = clean. Values are not returned.
fn forbidden_patterns(bytes: &[u8]) -> Vec<String> {
    let mut hits = Vec::new();
    let mut literals: Vec<(String, String)> = ["Users\\", "Users/", "AppData", "Temp\\"]
        .iter()
        .map(|text| ((*text).to_owned(), (*text).to_owned()))
        .collect();
    for name in machine_user_names() {
        literals.push(("<machine-user>".to_owned(), name));
    }
    for (label, text) in &literals {
        if contains_ci(bytes, text.as_bytes()) {
            hits.push(format!("{label} (utf-8)"));
        }
        if contains_ci(bytes, &utf16le(text)) {
            hits.push(format!("{label} (utf-16le)"));
        }
    }
    if has_drive_user(bytes) {
        hits.push("X:\\Users (utf-8)".to_owned());
    }
    let narrowed: Vec<u8> = bytes.iter().copied().filter(|b| *b != 0).collect();
    if has_drive_user(&narrowed) {
        hits.push("X:\\Users (utf-16le)".to_owned());
    }
    hits.sort();
    hits.dedup();
    hits
}

#[test]
fn fixture_contains_no_user_profile_path() {
    for name in ["booksmith.db", "expected.json", "PROVENANCE"] {
        let hits = forbidden_patterns(&read(name));
        assert!(
            hits.is_empty(),
            "{name} matches forbidden user-profile patterns: {hits:?} (re-run scripts/smoke/scrub-v1-fixture.mjs)"
        );
    }
}

#[test]
fn forbidden_pattern_scan_catches_what_it_promises() {
    // The browser itself is tested: a clean fixture must not fall into the "cannot be red" silence.
    assert!(forbidden_patterns(b"plain synthetic text").is_empty());
    assert!(!forbidden_patterns(br"C:\Users\someone\x").is_empty());
    assert!(!forbidden_patterns(b"d:/users/someone").is_empty());
    assert!(!forbidden_patterns(b"...appdata...").is_empty());
    assert!(!forbidden_patterns(br"x\Temp\y").is_empty());
    assert!(!forbidden_patterns(&utf16le(r"C:\Users\someone")).is_empty());
    assert!(!forbidden_patterns(&utf16le("AppData")).is_empty());
    if let Some(name) = machine_user_names().first() {
        assert!(!forbidden_patterns(format!("x{name}y").as_bytes()).is_empty());
        assert!(!forbidden_patterns(&utf16le(name)).is_empty());
    }
}

#[test]
fn fixture_is_schema_v1_and_complete() {
    let (_dir, path) = fixture_copy();
    let conn = Connection::open(&path).expect("open fixture copy");
    let version: u32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .expect("user_version");
    assert_eq!(version, 1, "the fixture must be a real v1 database");
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |row| row.get(0)).expect("count") };
    assert_eq!(count("SELECT COUNT(*) FROM books"), 7);
    assert_eq!(
        count("SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL"),
        40
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM annotations WHERE deleted_at IS NOT NULL"),
        2
    );
    assert_eq!(count("SELECT COUNT(*) FROM annotations_fts"), 40);
    assert_eq!(count("SELECT COUNT(*) FROM reading_progress"), 4);
    assert_eq!(
        count("SELECT COUNT(*) FROM books WHERE origin = 'opened'"),
        1
    );
}

#[test]
fn fixture_path_keys_match_path_key_fn() {
    let (_dir, path) = fixture_copy();
    let conn = Connection::open(&path).expect("open fixture copy");
    let mut stmt = conn
        .prepare("SELECT file_path, path_key, file_name, file_id FROM books")
        .expect("prepare");
    let rows: Vec<(String, String, String, Option<String>)> = stmt
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("collect");
    assert_eq!(rows.len(), 7);
    for (file_path, path_key, file_name, file_id) in rows {
        assert_eq!(
            file_path,
            format!(r"C:\bs-fixture\{file_name}"),
            "synthetic root"
        );
        assert_eq!(
            path_key,
            // The fixture is a historical Windows v1 database, so its keys follow the
            // Windows rules on every host (Linux `path_key` is case-sensitive).
            booksmith_import::path_key::path_key_windows(&file_path),
            "path_key must come from the real Windows function"
        );
        assert_eq!(file_id, None, "machine file ids are scrubbed");
    }
}

#[test]
fn v1_fixture_migrates_to_v4_keeping_every_note_and_progress() {
    let (dir, path) = fixture_copy();
    let backups = dir.path().join("backups");
    let mut conn = open(&path).expect("open the v1 fixture");
    let expected = expected();

    assert_eq!(
        migrate(&mut conn, Some(&backups)).expect("migrate"),
        LATEST_SCHEMA_VERSION
    );

    let mut live = 0;
    for book in expected["books"].as_array().expect("books") {
        let id = book["id"].as_str().expect("id");
        let rows = list_annotations(&conn, id).expect("list");
        let want = book["annotations"].as_array().expect("annotations");
        assert_eq!(rows.len(), want.len(), "notes of book {id}");
        for (row, want) in rows.iter().zip(want) {
            assert_eq!(row.id, want["id"].as_str().unwrap());
            assert_eq!(row.kind, want["kind"].as_str().unwrap());
            assert_eq!(row.quote.as_deref(), want["quote"].as_str());
            assert_eq!(row.note.as_deref(), want["note"].as_str());
            assert_eq!(row.color.as_deref(), want["color"].as_str());
            assert_eq!(row.locator_json, want["locator_json"].as_str().unwrap());
            assert_eq!(row.anchored_hash, want["anchored_hash"].as_str().unwrap());
            assert_eq!(row.created_at, want["created_at"].as_str().unwrap());
        }
        live += rows.len();
        match (
            &book["progress"],
            get_progress(&conn, id).expect("progress"),
        ) {
            (Value::Null, None) => {}
            (want, Some(got)) => {
                assert_eq!(got.locator_json, want["locator_json"].as_str().unwrap());
                assert_eq!(got.percent, want["percent"].as_f64().unwrap());
                assert_eq!(got.page_label.as_deref(), want["page_label"].as_str());
                assert_eq!(got.updated_at, want["updated_at"].as_str().unwrap());
            }
            (want, got) => panic!("progress of {id} differs: want {want}, got {got:?}"),
        }
    }
    assert_eq!(live, 40);

    // Tombstones (deleted notes) and FTS are also in place.
    let scalar = |sql: &str| -> i64 { conn.query_row(sql, [], |row| row.get(0)).expect("scalar") };
    assert_eq!(scalar("SELECT COUNT(*) FROM annotations"), 42);
    assert_eq!(scalar("SELECT COUNT(*) FROM annotations_fts"), 40);
    assert_eq!(scalar("SELECT COUNT(*) FROM reading_progress"), 4);
    assert_eq!(scalar("SELECT COUNT(*) FROM books"), 7);
    assert_eq!(scalar("PRAGMA user_version"), 7);
    assert_eq!(scalar("PRAGMA foreign_keys"), 1);
    assert_eq!(
        scalar("SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0,
        "no orphan rows"
    );

    // Pre-migration backup: v1, same data.
    let backup: Vec<_> = std::fs::read_dir(&backups)
        .expect("backups dir")
        .map(|entry| entry.expect("entry").path())
        .collect();
    assert_eq!(backup.len(), 1, "one migration backup: {backup:?}");
    let name = backup[0]
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(name.starts_with("booksmith-premigrate-v1-"), "{name}");
    let snapshot = Connection::open(&backup[0]).expect("open backup");
    let v: u32 = snapshot
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .expect("version");
    assert_eq!(v, 1);
    let notes: i64 = snapshot
        .query_row("SELECT COUNT(*) FROM annotations", [], |row| row.get(0))
        .expect("count");
    assert_eq!(notes, 42);
}
