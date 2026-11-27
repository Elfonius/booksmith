//! Unit tests for `notebook`: validation of derived commands and the Markdown mirror.

use super::*;
use booksmith_store::annotations::{NewAnnotation, insert_annotation, soft_delete_annotation};
use booksmith_store::books::{NewBook, insert_book};

const CANARY: &str = "KANARYA-defter-9f3a";

struct Fixture {
    dir: tempfile::TempDir,
    db: Arc<Mutex<Connection>>,
    state: MirrorState,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
    booksmith_store::migrate(&mut conn, None).expect("migrate");
    for (id, title) in [("b1", "İstanbul'da Işık"), ("b2", "Moby Dick")] {
        insert_book(
            &conn,
            &NewBook {
                id: id.to_owned(),
                file_path: format!("C:\\books\\{id}.pdf"),
                path_key: format!("c:\\books\\{id}.pdf"),
                file_name: format!("{id}.pdf"),
                format: "pdf".to_owned(),
                file_size: 4096,
                quick_hash: format!("q:{id}"),
                title: title.to_owned(),
                author: Some("Yazar".to_owned()),
                sort_title: title.to_uppercase(),
                origin: "library".to_owned(),
                added_at: "2026-11-01T10:00:00Z".to_owned(),
                updated_at: "2026-11-01T10:00:00Z".to_owned(),
            },
        )
        .expect("book");
    }
    Fixture {
        dir,
        db: Arc::new(Mutex::new(conn)),
        state: MirrorState::default(),
    }
}

fn mark(fx: &Fixture, id: &str, book: &str, kind: &str, quote: Option<&str>, note: Option<&str>) {
    let mut conn = lock_db(&fx.db);
    let locator = if kind == "region" {
        r#"{"v":1,"type":"pdf","page":4,"region":{"x":0.1,"y":0.1,"w":0.3,"h":0.3}}"#
    } else {
        r#"{"v":1,"type":"pdf","page":4}"#
    };
    insert_annotation(
        &mut conn,
        &NewAnnotation {
            id: id.to_owned(),
            book_id: book.to_owned(),
            kind: kind.to_owned(),
            locator_json: locator.to_owned(),
            anchored_hash: "h".to_owned(),
            quote: quote.map(str::to_owned),
            note: note.map(str::to_owned),
            color: Some("yellow".to_owned()),
            style: None,
            created_at: "2026-11-10T10:00:00Z".to_owned(),
            updated_at: "2026-11-10T10:00:00Z".to_owned(),
        },
    )
    .expect("annotation");
}

fn mirror_path(fx: &Fixture) -> PathBuf {
    fx.dir.path().join(MIRROR_DIR)
}

fn md_names(fx: &Fixture) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(mirror_path(fx))
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn tick(fx: &Fixture, now: Instant) -> bool {
    mirror_tick(&fx.db, &fx.state, now)
}

fn status(fx: &Fixture) -> NotebookMirrorStatus {
    mirror_status_in(&lock_db(&fx.db), &fx.state).expect("status")
}

fn set(fx: &Fixture, enabled: bool) -> NotebookMirrorStatus {
    mirror_set_in(&lock_db(&fx.db), &fx.state, enabled).expect("set")
}

#[test]
fn mirror_does_not_follow_a_planted_tmp_link() {
    let fx = fixture();
    let dir = mirror_path(&fx);
    std::fs::create_dir_all(&dir).expect("mirror dir");
    let victim = dir.join("kurban.txt");
    std::fs::write(&victim, b"korunmali").expect("victim");
    // Old deterministic temp name: a hardlink is planted under the same name. The new write
    // uses a random name + `create_new`, so it does not write through this link.
    let planted = dir.join(format!("{TMP_PREFIX}kurban.md"));
    std::fs::hard_link(&victim, &planted).expect("plant hardlink");

    mirror_apply(
        &dir,
        &[MirrorFile {
            name: "kurban.md".to_owned(),
            content: "# yeni içerik".to_owned(),
        }],
    )
    .expect("mirror");

    assert_eq!(
        std::fs::read(&victim).expect("victim read"),
        b"korunmali",
        "the planted link's target must not be overwritten"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("kurban.md")).expect("target"),
        "# yeni içerik"
    );
    assert!(
        !dir.read_dir()
            .expect("dir")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().starts_with(TMP_PREFIX)),
        "no temp file remains"
    );
}

#[test]
fn file_names_are_safe_folded_short_and_end_with_the_id() {
    assert_eq!(
        mirror_file_name("İstanbul'da Işık", "0190aa11-22bb-7ccc-8ddd-eeeeffff0123"),
        "istanbul-da-isik-ffff0123.md"
    );
    assert_eq!(mirror_file_name("", "abc"), "kitap-abc.md");
    assert_eq!(mirror_file_name("CON", "x1"), "con-x1.md");
    let long = mirror_file_name(&"ışık ".repeat(40), "id123456789");
    assert!(long.len() < 60, "{long}");
    assert!(long.ends_with("-23456789.md"));
    // Path separators and punctuation do not leak into the file name.
    let tricky = mirror_file_name("../../etc/passwd: <x>", "id1");
    assert!(
        tricky
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    );
}

#[test]
fn off_by_default_writes_nothing_and_turning_on_writes_per_book_files_atomically() {
    let fx = fixture();
    mark(
        &fx,
        "a1",
        "b1",
        "highlight",
        Some("Işık söndü."),
        Some("not"),
    );
    mark(&fx, "a2", "b1", "region", None, Some("harita"));
    mark(&fx, "a3", "b2", "highlight", Some("Call me Ishmael."), None);
    mark(&fx, "bm", "b2", "bookmark", None, None);

    // Default OFF: nothing is written.
    assert!(!tick(&fx, Instant::now()));
    assert!(!mirror_path(&fx).exists());
    let off = status(&fx);
    assert_eq!(
        (off.enabled, off.state.as_str(), off.files),
        (false, "off", 0)
    );

    // On: written immediately, without debounce.
    assert!(set(&fx, true).enabled);
    assert!(tick(&fx, Instant::now()));
    assert_eq!(
        md_names(&fx),
        vec![
            "istanbul-da-isik-b1.md".to_owned(),
            "moby-dick-b2.md".to_owned()
        ]
    );
    let page =
        std::fs::read_to_string(mirror_path(&fx).join("istanbul-da-isik-b1.md")).expect("read");
    assert!(page.starts_with("---\n"));
    assert!(page.contains("source: booksmith-defter"));
    assert!(page.contains("title: "));
    assert!(page.contains("> Işık söndü."));
    assert!(page.contains("> [Bölge, s. 4]"));
    assert!(
        page.contains("booksmith://open?book="),
        "geri bağlantı dışa aktarma ile aynı"
    );
    let moby = std::fs::read_to_string(mirror_path(&fx).join("moby-dick-b2.md")).expect("read");
    assert!(moby.contains("Call me Ishmael."));
    assert!(!moby.contains("Bölge"), "yer imi yazılmaz");
    assert!(
        md_names(&fx)
            .iter()
            .all(|name| !name.starts_with(TMP_PREFIX))
    );
    let on = status(&fx);
    assert_eq!((on.state.as_str(), on.files), ("idle", 2));
    assert!(on.last_ok_at.is_some());
    assert!(on.last_error.is_none());
    // If nothing changed, no write is attempted again.
    assert!(!tick(&fx, Instant::now()));
}

#[test]
fn writes_are_debounced_over_two_ticks_and_deleted_note_text_leaves_the_file() {
    let fx = fixture();
    mark(&fx, "a1", "b1", "highlight", Some("Normal vurgu."), None);
    mark(
        &fx,
        "a2",
        "b1",
        "highlight",
        Some(CANARY),
        Some("gizli not"),
    );
    set(&fx, true);
    assert!(tick(&fx, Instant::now()));
    let path = mirror_path(&fx).join("istanbul-da-isik-b1.md");
    assert!(
        std::fs::read_to_string(&path)
            .expect("read")
            .contains(CANARY)
    );

    // Note deleted: at first look the file is still old (debounce), on the second it is written and the canary goes.
    soft_delete_annotation(&mut lock_db(&fx.db), "a2", "2026-11-11T10:00:00Z").expect("delete");
    assert!(!tick(&fx, Instant::now()), "1. bakış: bekle");
    assert!(
        std::fs::read_to_string(&path)
            .expect("read")
            .contains(CANARY)
    );
    assert!(tick(&fx, Instant::now()), "2. bakış: yaz");
    let after = std::fs::read_to_string(&path).expect("read");
    assert!(!after.contains(CANARY), "silinen notun metni aynada kalmaz");
    assert!(after.contains("Normal vurgu."));
    // Raw scan: no file in the folder has the canary.
    for name in md_names(&fx) {
        let text = std::fs::read_to_string(mirror_path(&fx).join(name)).expect("read");
        assert!(!text.contains(CANARY));
    }

    // When the book's last marker is deleted too, the file is removed.
    soft_delete_annotation(&mut lock_db(&fx.db), "a1", "2026-11-12T10:00:00Z").expect("delete");
    tick(&fx, Instant::now());
    assert!(tick(&fx, Instant::now()));
    assert!(md_names(&fx).is_empty());
}

#[test]
fn disabling_keeps_files_and_reports_the_count_and_user_files_are_never_touched() {
    let fx = fixture();
    mark(&fx, "a1", "b1", "highlight", Some("Vurgu."), None);
    std::fs::create_dir_all(mirror_path(&fx)).expect("dir");
    std::fs::write(mirror_path(&fx).join("benim-notum.md"), "kendi dosyam").expect("user file");
    set(&fx, true);
    assert!(tick(&fx, Instant::now()));
    let off = set(&fx, false);
    assert_eq!((off.enabled, off.state.as_str()), (false, "off"));
    assert_eq!(off.files, 1, "kapatınca dosyalar silinmez; sayı durumda");
    assert!(mirror_path(&fx).join("istanbul-da-isik-b1.md").exists());
    // While off, no new note is written; the user's file is left untouched.
    mark(&fx, "a2", "b1", "highlight", Some(CANARY), None);
    tick(&fx, Instant::now());
    tick(&fx, Instant::now());
    let text =
        std::fs::read_to_string(mirror_path(&fx).join("istanbul-da-isik-b1.md")).expect("read");
    assert!(!text.contains(CANARY));
    assert_eq!(
        std::fs::read_to_string(mirror_path(&fx).join("benim-notum.md")).expect("user"),
        "kendi dosyam"
    );
    // Even after reopening and after all the book's markers are gone, the user's file stays.
    soft_delete_annotation(&mut lock_db(&fx.db), "a1", "2026-11-12T10:00:00Z").expect("del");
    soft_delete_annotation(&mut lock_db(&fx.db), "a2", "2026-11-12T10:00:00Z").expect("del");
    set(&fx, true);
    assert!(tick(&fx, Instant::now()));
    assert_eq!(md_names(&fx), vec!["benim-notum.md".to_owned()]);
}

#[test]
fn a_write_error_is_visible_in_the_status_and_retried_later() {
    let fx = fixture();
    mark(&fx, "a1", "b1", "highlight", Some("Vurgu."), None);
    // The folder name is occupied by a FILE: the write fails.
    std::fs::write(mirror_path(&fx), "dosya").expect("blocker");
    set(&fx, true);
    let start = Instant::now();
    assert!(tick(&fx, start));
    let failed = status(&fx);
    assert_eq!(failed.state, "error");
    let reason = failed.last_error.expect("hata sessiz değil");
    assert!(
        !reason.contains(&fx.dir.path().to_string_lossy().to_string()),
        "yol sızmaz"
    );
    // Not retried before the wait time has elapsed.
    assert!(!tick(&fx, start + Duration::from_secs(5)));
    // When the obstacle clears and the time has elapsed it writes, and the state is cleared.
    std::fs::remove_file(mirror_path(&fx)).expect("unblock");
    assert!(tick(
        &fx,
        start + RETRY_AFTER_ERROR + Duration::from_secs(1)
    ));
    let healed = status(&fx);
    assert_eq!(
        (healed.state.as_str(), healed.files, healed.last_error),
        ("idle", 1, None)
    );
}

#[test]
fn next_note_goes_into_the_front_matter_as_a_safe_scalar() {
    let fx = fixture();
    {
        let conn = lock_db(&fx.db);
        conn.execute(
            "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, updated_at,
                                           next_note, next_note_at)
             VALUES ('b2', '{\"v\":1,\"type\":\"pdf\",\"page\":1}', 'h', 0.1, '2026-11-10T10:00:00Z',
                     'Bölüm \"3\": devam' || char(10) || '---' || char(10) || 'saldırı',
                     '2026-11-10T10:05:00Z')",
            [],
        )
        .expect("progress");
    }
    let files = mirror_render_in(&lock_db(&fx.db)).expect("render");
    assert_eq!(files.len(), 1);
    let content = &files[0].content;
    let front: &str = content.split("---\n\n").next().expect("front matter");
    assert!(
        front.contains(r#"next_note: "Bölüm \"3\": devam\n---\nsaldırı""#),
        "{front}"
    );
    assert_eq!(front.matches("\n---").count(), 0, "ön madde erken kapanmaz");
}

#[test]
fn derived_commands_validate_input_and_reuse_the_store_queries() {
    let fx = fixture();
    mark(
        &fx,
        "a1",
        "b1",
        "highlight",
        Some("Işık gölge pencere sabah"),
        None,
    );
    mark(
        &fx,
        "a2",
        "b2",
        "highlight",
        Some("IŞIK ve GÖLGE pencere akşam"),
        None,
    );
    let conn = lock_db(&fx.db);
    assert_eq!(notebook_book_pages_in(&conn).expect("pages").len(), 2);
    assert_eq!(
        notebook_book_page_in(&conn, "b1")
            .expect("page")
            .groups
            .len(),
        1
    );
    let code = |error: IpcError| error.code;
    assert_eq!(
        code(notebook_book_page_in(&conn, "").unwrap_err()),
        "invalid-argument"
    );
    assert_eq!(
        code(notebook_book_page_in(&conn, "yok").unwrap_err()),
        "not-found"
    );
    assert_eq!(
        notebook_journal_in(&conn, 180, 30).expect("journal").len(),
        1
    );
    assert_eq!(
        code(notebook_journal_in(&conn, 5000, 30).unwrap_err()),
        "invalid-argument"
    );

    let echoes = notebook_echoes_in(&conn, Some("a1"), None, None).expect("echoes");
    assert_eq!(echoes.len(), 1);
    assert_eq!(echoes[0].annotation_id, "a2");
    assert_eq!(
        code(notebook_echoes_in(&conn, None, None, None).unwrap_err()),
        "invalid-argument"
    );
    assert_eq!(
        code(notebook_echoes_in(&conn, None, Some("b2"), Some(&"x".repeat(5000))).unwrap_err()),
        "invalid-argument"
    );
    let draft = notebook_echoes_in(&conn, None, Some("b2"), Some("ışık gölge pencere gece"))
        .expect("draft");
    assert_eq!(
        draft.iter().map(|e| e.book_id.as_str()).collect::<Vec<_>>(),
        vec!["b1"]
    );
    notebook_echo_dismiss_in(&conn, Some("a1"), "a2").expect("dismiss");
    assert!(
        notebook_echoes_in(&conn, Some("a1"), None, None)
            .expect("echoes")
            .is_empty()
    );
    assert_eq!(
        code(notebook_echo_dismiss_in(&conn, None, "").unwrap_err()),
        "invalid-argument"
    );
}

#[test]
fn changing_one_book_only_renders_and_writes_that_single_file() {
    let fx = fixture();
    mark(&fx, "a1", "b1", "highlight", Some("İlk vurgu."), None);
    mark(&fx, "a2", "b2", "highlight", Some("Call me Ishmael."), None);
    set(&fx, true);
    assert!(tick(&fx, Instant::now()));
    let (rendered, report) = fx.state.last_run_stats();
    assert_eq!(
        (rendered, report.written, report.removed, report.files),
        (2, 2, 0, 2)
    );

    let b2_path = mirror_path(&fx).join("moby-dick-b2.md");
    let b2_before = std::fs::metadata(&b2_path)
        .expect("meta")
        .modified()
        .expect("mtime");

    // Only b1 changes: b2 is neither regenerated nor written to disk.
    mark(&fx, "a3", "b1", "highlight", Some("İkinci vurgu."), None);
    assert!(!tick(&fx, Instant::now()), "debounce 1");
    assert!(tick(&fx, Instant::now()), "debounce 2");
    let (rendered, report) = fx.state.last_run_stats();
    assert_eq!(
        (rendered, report.written, report.removed, report.files),
        (1, 1, 0, 2),
        "yalnız değişen kitap üretilip yazılır"
    );
    let b2_after = std::fs::metadata(&b2_path)
        .expect("meta")
        .modified()
        .expect("mtime");
    assert_eq!(
        b2_before, b2_after,
        "değişmeyen kitabın dosyasına dokunulmaz"
    );

    // b2 is removed (soft remove): no book is regenerated, only the b2 file is deleted.
    booksmith_store::books::remove(&lock_db(&fx.db), "b2").expect("remove b2");
    assert!(!tick(&fx, Instant::now()), "debounce 1");
    assert!(tick(&fx, Instant::now()), "debounce 2");
    let (rendered, report) = fx.state.last_run_stats();
    assert_eq!(
        (rendered, report.written, report.removed, report.files),
        (0, 0, 1, 1)
    );
    assert_eq!(md_names(&fx), vec!["istanbul-da-isik-b1.md".to_owned()]);
}

#[test]
#[ignore = "synthetic 1000 books / 10 000 marks measurement (docs/metrics.md)"]
fn synthetic_mirror_benchmark_1000_books_10000_marks() {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
    booksmith_store::migrate(&mut conn, None).expect("migrate");

    // 1000 books + 10,000 markers (10 markers per book), single transaction.
    {
        let tx = conn.transaction().expect("tx");
        let mut book_stmt = tx
            .prepare(
                "INSERT INTO books (
                    id, file_path, path_key, file_name, format, file_size, quick_hash,
                    title, author, sort_title, origin, added_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, 'pdf', 4096, ?5, ?6, 'Yazar', ?7, 'library',
                           '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')",
            )
            .expect("book stmt");
        let mut ann_stmt = tx
            .prepare(
                "INSERT INTO annotations (
                    id, book_id, kind, locator_json, anchored_hash, quote, note, color,
                    created_at, updated_at
                 ) VALUES (?1, ?2, 'highlight', ?3, 'h', ?4, ?5, 'yellow',
                           '2026-11-10T10:00:00Z', '2026-11-10T10:00:00Z')",
            )
            .expect("ann stmt");
        for b in 0..1000_u32 {
            let book_id = format!("b{b:04}");
            let title = format!("Kitap {b:04}");
            book_stmt
                .execute(params![
                    book_id,
                    format!("C:\\books\\{book_id}.pdf"),
                    format!("c:\\books\\{book_id}.pdf"),
                    format!("{book_id}.pdf"),
                    format!("q:{book_id}"),
                    title,
                    format!("KITAP {b:04}"),
                ])
                .expect("insert book");
            for m in 0..10_u32 {
                let ann_id = format!("a{b:04}-{m:02}");
                let locator = format!(r#"{{"v":1,"type":"pdf","page":{}}}"#, m + 1);
                ann_stmt
                    .execute(params![
                        ann_id,
                        book_id,
                        locator,
                        format!("Kitap {b} işaret {m} metni."),
                        format!("Not {m}"),
                    ])
                    .expect("insert ann");
            }
        }
        drop(book_stmt);
        drop(ann_stmt);
        tx.commit().expect("commit");
    }

    let db = Arc::new(Mutex::new(conn));
    let state = MirrorState::default();
    mirror_set_in(&lock_db(&db), &state, true).expect("enable");

    let t0 = Instant::now();
    assert!(mirror_tick(&db, &state, Instant::now()));
    let initial_ms = t0.elapsed().as_millis();
    let (init_rendered, init_report) = state.last_run_stats();
    assert_eq!(
        (init_rendered, init_report.written, init_report.files),
        (1000, 1000, 1000)
    );

    // Add one marker to a single book -> only 1 book is regenerated and written.
    {
        let mut conn = lock_db(&db);
        insert_annotation(
            &mut conn,
            &NewAnnotation {
                id: "a-new-1".to_owned(),
                book_id: "b0500".to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":11}"#.to_owned(),
                anchored_hash: "h".to_owned(),
                quote: Some("Yeni tek işaret.".to_owned()),
                note: Some("Tek değişen kitap.".to_owned()),
                color: Some("yellow".to_owned()),
                style: None,
                created_at: "2026-11-11T10:00:00Z".to_owned(),
                updated_at: "2026-11-11T10:00:00Z".to_owned(),
            },
        )
        .expect("insert 1");
    }
    assert!(!mirror_tick(&db, &state, Instant::now()), "debounce 1");
    let t1 = Instant::now();
    assert!(mirror_tick(&db, &state, Instant::now()), "debounce 2");
    let incremental_ms = t1.elapsed().as_millis();
    let (inc_rendered, inc_report) = state.last_run_stats();
    assert_eq!(
        (
            inc_rendered,
            inc_report.written,
            inc_report.removed,
            inc_report.files
        ),
        (1, 1, 0, 1000)
    );

    let t2 = Instant::now();
    assert!(!mirror_tick(&db, &state, Instant::now()));
    let noop_us = t2.elapsed().as_micros();

    eprintln!(
        "BENCH_R10 initial_ms={initial_ms} incremental_ms={incremental_ms} noop_us={noop_us}"
    );
}
