//! Startup-failure flow: if the database cannot be opened a local
//! message box is shown to the user; the app does not crash with a panic.
//!
//! The file logic (setting aside, restoring from backup) lives in `booksmith-store::recovery`
//! and is tested there; here there are only the **texts**, the **decision order** and
//! reopening the library after setting aside.
//!
//! Language: at this point there is no webview and no UI language of the user yet (since the database
//! could not be opened, the setting cannot be read either). The message is therefore **always
//! bilingual** (English first, then Turkish; the default language is English).
//! The texts are collected in the constants below; they do not go in the UI dictionary
//! (`src/i18n`) because that dictionary exists only after the webview loads.
//! The buttons (Yes/No, OK) are the operating system's localized text.
//!
//! Invariant: no path deletes user data. A corrupt file is only renamed;
//! a file with a newer version is never touched.

use std::path::{Path, PathBuf};

use booksmith_store::{
    OpenFailure, OpenFailureKind, backup_time_label, file_name_of, quarantine_and_restore,
};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::asset::StoreBookBytes;
use crate::diagnostics;
use crate::library::DataPaths;
use crate::open_library;

const DIALOG_TITLE: &str = "BookSmith";

/// (English, Turkish) message pair.
type Bilingual = (&'static str, &'static str);

const CORRUPT: Bilingual = (
    "BookSmith could not open its library database because the file is damaged. \
     Your book files on disk are not affected.\n\n\
     Move the damaged file aside and restore the most recent automatic backup? \
     (If there is no usable backup, BookSmith starts with an empty library. \
     The damaged file is kept, not deleted.)",
    "BookSmith kütüphane veritabanını açamadı çünkü dosya hasarlı. \
     Diskteki kitap dosyalarınız etkilenmez.\n\n\
     Hasarlı dosya kenara alınıp en son otomatik yedek geri yüklensin mi? \
     (Kullanılabilir yedek yoksa BookSmith boş bir kütüphaneyle başlar. \
     Hasarlı dosya silinmez, saklanır.)",
);

const TOO_NEW: Bilingual = (
    "This library was created by a newer version of BookSmith and cannot be opened by \
     this version. Nothing was changed. Please install the newer version.",
    "Bu kütüphane BookSmith'in daha yeni bir sürümüyle oluşturulmuş ve bu sürümle \
     açılamaz. Hiçbir şey değiştirilmedi. Lütfen daha yeni sürümü kurun.",
);

/// Generic error: does not say "disk/permission" (said only for those actual errors); the technical
/// detail is shown at the end of the message.
const IO: Bilingual = (
    "BookSmith could not open its library database because of an unexpected error. \
     Nothing was changed. The technical detail is shown below; please keep your library \
     files and report this problem.",
    "BookSmith kütüphane veritabanını beklenmeyen bir hata yüzünden açamadı. \
     Hiçbir şey değiştirilmedi. Teknik ayrıntı aşağıda; lütfen kütüphane dosyalarınızı \
     saklayın ve sorunu bildirin.",
);

const LOCKED: Bilingual = (
    "BookSmith could not open its library database because another program is using it. \
     Close any other BookSmith window (check Task Manager) and any sync or backup tool \
     that watches this folder, then start BookSmith again. Nothing was changed.",
    "BookSmith kütüphane veritabanını açamadı çünkü başka bir program onu kullanıyor. \
     Açık başka bir BookSmith penceresini (Görev Yöneticisi'ne bakın) ve bu klasörü izleyen \
     eşitleme ya da yedek araçlarını kapatıp BookSmith'i yeniden başlatın. \
     Hiçbir şey değiştirilmedi.",
);

const PERMISSION: Bilingual = (
    "BookSmith is not allowed to write to its library folder, so it could not open the \
     database. Make sure your Windows account can modify this folder and that its files \
     are not read-only or blocked by security software, then start BookSmith again. \
     Nothing was changed.",
    "BookSmith kütüphane klasörüne yazamıyor, bu yüzden veritabanını açamadı. Windows \
     hesabınızın bu klasörü değiştirebildiğinden, dosyaların salt okunur olmadığından ve \
     güvenlik yazılımınca engellenmediğinden emin olup BookSmith'i yeniden başlatın. \
     Hiçbir şey değiştirilmedi.",
);

const DISK_FULL: Bilingual = (
    "The disk is full, so BookSmith could not open its library database. Free some disk \
     space, then start BookSmith again. Nothing was changed.",
    "Disk dolu olduğu için BookSmith kütüphane veritabanını açamadı. Biraz disk alanı \
     boşaltıp BookSmith'i yeniden başlatın. Hiçbir şey değiştirilmedi.",
);

const UPGRADE: Bilingual = (
    "BookSmith could not upgrade its library database to this version. Your library was \
     not changed, and a safety copy of it is in the backups folder shown below. Please \
     keep these files and report this problem; the technical detail is shown below.",
    "BookSmith kütüphane veritabanını bu sürüme yükseltemedi. Kütüphaneniz değiştirilmedi \
     ve bir güvenlik kopyası aşağıda gösterilen yedekler klasöründe duruyor. Lütfen bu \
     dosyaları saklayın ve sorunu bildirin; teknik ayrıntı aşağıda.",
);

const RECOVERY_FAILED: Bilingual = (
    "BookSmith could not recover the library database. Nothing was deleted.",
    "BookSmith kütüphane veritabanını kurtaramadı. Hiçbir şey silinmedi.",
);

const ORPHAN_WAL: Bilingual = (
    "BookSmith found leftover database journal files but not the library database itself. \
     To protect your data, BookSmith did not start and did not change anything. \
     Please do not delete these files; restore booksmith.db from a backup or contact support.",
    "BookSmith, kütüphane veritabanının kendisini değil, yalnızca artakalan günlük \
     dosyalarını buldu. Verilerinizi korumak için BookSmith açılmadı ve hiçbir şeyi \
     değiştirmedi. Bu dosyaları lütfen silmeyin; booksmith.db dosyasını bir yedekten \
     geri getirin ya da destek isteyin.",
);

const STRANDED: Bilingual = (
    "BookSmith could not finish recovering the library database. Nothing was deleted, but \
     the files listed below now have different names (.corrupt-...) in the library folder. \
     Do not delete them.",
    "BookSmith kütüphane veritabanını kurtarma işlemini tamamlayamadı. Hiçbir şey silinmedi, \
     ancak aşağıda listelenen dosyalar kütüphane klasöründe farklı adlarla (.corrupt-...) \
     duruyor. Bunları silmeyin.",
);

const RECOVERED_BUT_FAILED: Bilingual = (
    "BookSmith recovered the library database, but then could not start.",
    "BookSmith kütüphane veritabanını kurtardı, ancak ardından açılamadı.",
);

const STARTUP_FAILED: Bilingual = (
    "BookSmith could not finish starting up.",
    "BookSmith başlatılırken bir sorun oluştu ve açılamadı.",
);

const ENV_MISSING: Bilingual = (
    "BookSmith could not find a required Windows folder setting. Sign out and in again, \
     or check that your user profile is intact.",
    "BookSmith gerekli bir Windows klasör ayarını bulamadı. Oturumu kapatıp yeniden açın \
     ya da kullanıcı profilinizin sağlam olduğunu kontrol edin.",
);

fn compose(texts: Bilingual, detail: &str) -> String {
    format!("{}\n\n{}\n\n{detail}", texts.0, texts.1)
}

/// Bilingual message shown for the error class. Since it is on the user's own
/// screen the database path is shown **here**; it is never written
/// to the log.
pub fn message_for(failure: &OpenFailure) -> String {
    let texts = match failure.kind {
        OpenFailureKind::Corrupt => CORRUPT,
        OpenFailureKind::TooNew => TOO_NEW,
        OpenFailureKind::OrphanWal => ORPHAN_WAL,
        OpenFailureKind::Locked => LOCKED,
        OpenFailureKind::Permission => PERMISSION,
        OpenFailureKind::DiskFull => DISK_FULL,
        OpenFailureKind::Upgrade => UPGRADE,
        OpenFailureKind::Io => IO,
    };
    let mut detail = failure.path.display().to_string();
    if failure.kind == OpenFailureKind::Upgrade
        && let Some(folder) = failure.path.parent()
    {
        detail.push_str(&format!("\n{}", folder.join("backups").display()));
    }
    // Technical detail (SQLite/I/O message) only for generic and upgrade errors:
    // lock/permission/disk messages already say what to do. One line, one paragraph.
    if matches!(failure.kind, OpenFailureKind::Io | OpenFailureKind::Upgrade) {
        detail.push_str(&format!("\n{}", failure.detail.replace('\n', " ")));
    }
    compose(texts, &detail)
}

/// Recovery failed twice: which files were left aside (file names +
/// folder). Since it is the user's own screen the folder path is included here;
/// it is not written to the log.
pub fn stranded_message(stranded: &[PathBuf], error: &str) -> String {
    let folder = stranded
        .first()
        .and_then(|path| path.parent())
        .map(|dir| dir.display().to_string())
        .unwrap_or_default();
    let names: Vec<String> = stranded.iter().map(|path| file_name_of(path)).collect();
    compose(
        STRANDED,
        &format!("{folder}\n{}\n\n{error}", names.join("\n")),
    )
}

/// Recovery completed but startup failed: both are said together (recovery
/// was done + the app could not open). It does not say "could not recover".
pub fn recovered_but_failed_message(notice: &str, error: &str) -> String {
    format!(
        "{notice}\n\n{}\n\n{}\n\n{error}",
        RECOVERED_BUT_FAILED.0, RECOVERED_BUT_FAILED.1
    )
}

/// Bilingual message for an environment error in `setup` (e.g. no `APPDATA`).
pub fn environment_message(variable: &str) -> String {
    compose(ENV_MISSING, variable)
}

/// Bilingual message if the rest of startup (window setup etc.) fails.
pub fn startup_failed_message(detail: &str) -> String {
    compose(STARTUP_FAILED, detail)
}

/// The user is offered a choice (Yes/No) only for `Corrupt`.
pub fn offers_recovery(failure: &OpenFailure) -> bool {
    failure.kind == OpenFailureKind::Corrupt
}

/// Info message after a successful recovery (bilingual): **file names only**
/// (the file set aside, the backup used and its date). Tells the user where the damaged file
/// was left; the changes of the last
/// session may exist only there.
pub fn recovery_notice(quarantined: &Path, restored: Option<&Path>) -> String {
    let kept = file_name_of(quarantined);
    let (en, tr) = match restored {
        Some(backup) => {
            let when = backup_time_label(backup).unwrap_or_else(|| file_name_of(backup));
            (
                format!(
                    "BookSmith restored your library from the automatic backup of {when}. \
                     Changes made after that backup may be missing.\n\
                     The damaged file was kept, not deleted: {kept}"
                ),
                format!(
                    "BookSmith kütüphanenizi {when} tarihli otomatik yedekten geri yükledi. \
                     Bu yedekten sonra yapılan değişiklikler eksik olabilir.\n\
                     Hasarlı dosya silinmedi, saklandı: {kept}"
                ),
            )
        }
        None => (
            format!(
                "No usable backup was found, so BookSmith started with an empty library. \
                 Your book files are not affected.\n\
                 The damaged file was kept, not deleted: {kept}"
            ),
            format!(
                "Kullanılabilir yedek bulunamadı; BookSmith boş bir kütüphaneyle başladı. \
                 Kitap dosyalarınız etkilenmez.\n\
                 Hasarlı dosya silinmedi, saklandı: {kept}"
            ),
        ),
    };
    format!("{en}\n\n{tr}")
}

/// Log line: class and file name only (no personal path).
pub fn log_line(failure: &OpenFailure) -> String {
    format!("booksmith: {failure}")
}

/// Successful recovery: the opened library + the info to show the user.
pub struct Recovered {
    pub conn: rusqlite::Connection,
    pub bytes: StoreBookBytes,
    pub notice: String,
}

/// Recovery failed: the log line (no path) and the bilingual text to show the user
/// (may include file names + folder).
#[derive(Debug)]
pub struct RecoverFailure {
    pub log: String,
    pub user_text: String,
}

/// After user confirmation: verify the backup, set the corrupt file aside, put the backup
/// in place (leave empty if none) and reopen/migrate the library. If any
/// step fails the corrupt file stays in place (see store
/// `quarantine_and_restore`).
pub fn recover_corrupt(data: &DataPaths) -> Result<Recovered, RecoverFailure> {
    let (quarantined, restored) =
        quarantine_and_restore(&data.db, &data.backups).map_err(|error| {
            let log = format!("recovery failed: {error}");
            let detail = error.error.to_string();
            let user_text = if error.stranded.is_empty() {
                compose(RECOVERY_FAILED, &detail)
            } else {
                stranded_message(&error.stranded, &detail)
            };
            RecoverFailure { log, user_text }
        })?;
    diagnostics::stderr(&format!(
        "booksmith: damaged database kept as {}; restored backup: {}",
        file_name_of(&quarantined),
        restored
            .as_deref()
            .map_or_else(|| "none".to_owned(), file_name_of)
    ));
    let notice = recovery_notice(&quarantined, restored.as_deref());
    let (conn, bytes) = open_library(data).map_err(|failure| RecoverFailure {
        log: format!("reopen after recovery failed: {failure}"),
        user_text: recovered_but_failed_message(&notice, &failure.detail),
    })?;
    Ok(Recovered {
        conn,
        bytes,
        notice,
    })
}

fn show_error(app: &AppHandle, text: String) {
    app.dialog()
        .message(text)
        .title(DIALOG_TITLE)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .blocking_show();
}

fn show_info(app: &AppHandle, text: String) {
    app.dialog()
        .message(text)
        .title(DIALOG_TITLE)
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::Ok)
        .blocking_show();
}

/// Shows an unrecoverable startup error (missing environment variable, window could not be created,
/// etc.) on a separate thread and closes the app cleanly. Called from
/// `setup`: `setup` ends not with a panic but with a message box + `exit(1)`.
/// Runs off the main thread (`blocking_show` freezes on the main thread).
pub fn spawn_fatal(app: &AppHandle, text: String) {
    diagnostics::error("fatal startup error");
    diagnostics::stderr("booksmith: fatal startup error");
    let app = app.clone();
    std::thread::spawn(move || {
        show_error(&app, text);
        app.exit(1);
    });
}

/// Shows the startup error to the user and, depending on the result, continues startup with `finish_setup`
/// or **closes the app cleanly** (`AppHandle::exit`, no panic).
///
/// Called from off the main thread (`blocking_show` freezes on the main
/// thread); after `setup` returns the event loop shows the message box.
pub fn handle_open_failure(app: &AppHandle, data: &DataPaths, failure: OpenFailure) {
    diagnostics::error(&log_line(&failure));
    diagnostics::stderr(&log_line(&failure));
    let text = message_for(&failure);
    if !offers_recovery(&failure) {
        show_error(app, text);
        app.exit(0);
        return;
    }
    let accepted = app
        .dialog()
        .message(text)
        .title(DIALOG_TITLE)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNo)
        .blocking_show();
    if !accepted {
        app.exit(0);
        return;
    }
    let outcome = recover_corrupt(data).and_then(|recovered| {
        let notice = recovered.notice;
        crate::finish_setup(app, recovered.conn, recovered.bytes)
            .map(|()| notice.clone())
            .map_err(|error| RecoverFailure {
                log: format!("startup after recovery failed: {error}"),
                // Recovery WAS done; what opened failed. Both are said together.
                user_text: recovered_but_failed_message(&notice, &error.to_string()),
            })
    });
    match outcome {
        Ok(notice) => show_info(app, notice),
        Err(failure) => {
            diagnostics::error(&failure.log);
            diagnostics::stderr(&format!("booksmith: {}", failure.log));
            show_error(app, failure.user_text);
            app.exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    fn failure(kind: OpenFailureKind) -> OpenFailure {
        OpenFailure {
            kind,
            path: Path::new("synthetic/booksmith.db").to_path_buf(),
            detail: "detail".to_owned(),
        }
    }

    const ALL_KINDS: [OpenFailureKind; 8] = [
        OpenFailureKind::Corrupt,
        OpenFailureKind::TooNew,
        OpenFailureKind::OrphanWal,
        OpenFailureKind::Locked,
        OpenFailureKind::Permission,
        OpenFailureKind::DiskFull,
        OpenFailureKind::Upgrade,
        OpenFailureKind::Io,
    ];

    #[test]
    fn disk_and_permission_wording_appears_only_for_those_failures() {
        // An earlier version said "disk space/permission" for every startup error; that was misleading.
        for kind in ALL_KINDS {
            let text = message_for(&failure(kind)).to_lowercase();
            let says_disk = text.contains("disk");
            let says_permission = text.contains("not allowed to write") || text.contains("izin");
            match kind {
                OpenFailureKind::DiskFull => assert!(says_disk, "{kind:?}"),
                OpenFailureKind::Permission => {
                    assert!(text.contains("not allowed to write"), "{kind:?}")
                }
                OpenFailureKind::Locked | OpenFailureKind::Upgrade | OpenFailureKind::Io => {
                    assert!(!says_disk, "{kind:?} must not mention disk: {text}");
                    assert!(!says_permission, "{kind:?} must not mention permissions");
                }
                // Corrupt-file etc. messages say "books on disk"; not relevant here.
                _ => {}
            }
        }
    }

    #[test]
    fn upgrade_failure_shows_the_backups_folder_and_the_technical_detail() {
        let failed = OpenFailure {
            kind: OpenFailureKind::Upgrade,
            path: Path::new("synthetic")
                .join("BookSmith")
                .join("booksmith.db"),
            detail: "migration error: injected".to_owned(),
        };
        let text = message_for(&failed);
        let backups = Path::new("synthetic").join("BookSmith").join("backups");
        assert!(text.contains(&backups.display().to_string()), "{text}");
        assert!(text.contains("migration error: injected"));
        assert!(text.contains("safety copy") && text.contains("güvenlik kopyası"));
    }

    #[test]
    fn every_kind_has_english_and_turkish_text_and_the_path() {
        for kind in ALL_KINDS {
            let text = message_for(&failure(kind));
            assert!(text.contains("BookSmith"), "{kind:?}");
            assert!(text.contains("booksmith.db"));
            let paragraphs: Vec<&str> = text.split("\n\n").collect();
            assert!(paragraphs.len() >= 3, "EN + TR + path: {kind:?}");
            assert_ne!(paragraphs[0], paragraphs[1]);
        }
    }

    #[test]
    fn environment_and_startup_messages_are_bilingual() {
        for text in [
            environment_message("APPDATA"),
            startup_failed_message("detail"),
        ] {
            let paragraphs: Vec<&str> = text.split("\n\n").collect();
            assert_eq!(paragraphs.len(), 3, "{text}");
            assert_ne!(paragraphs[0], paragraphs[1]);
        }
        assert!(environment_message("APPDATA").contains("APPDATA"));
    }

    #[test]
    fn recovered_but_failed_says_both_things_and_never_claims_failure_to_recover() {
        let notice = recovery_notice(
            Path::new("booksmith.db.corrupt-20261103-101530"),
            Some(Path::new("booksmith-20261102-090807.db")),
        );
        let text = recovered_but_failed_message(&notice, "window could not be created");
        assert!(
            text.contains("booksmith.db.corrupt-20261103-101530"),
            "recovery info"
        );
        assert!(text.contains("2026-11-02 09:08:07"), "backup used");
        assert!(text.contains("recovered the library database, but then could not start"));
        assert!(
            text.contains("kurtardı, ancak ardından açılamadı"),
            "Turkish too"
        );
        assert!(text.contains("window could not be created"));
        assert!(!text.contains("could not recover"));
        assert!(!text.contains("kurtaramadı"));
    }

    #[test]
    fn stranded_message_lists_file_names_and_the_folder_in_both_languages() {
        let folder = Path::new("synthetic/BookSmith");
        let stranded = vec![
            folder.join("booksmith.db.corrupt-20261103-101530"),
            folder.join("booksmith.db.corrupt-20261103-101530-wal"),
        ];
        let text = stranded_message(&stranded, "injected");
        assert!(text.contains("booksmith.db.corrupt-20261103-101530\n"));
        assert!(text.contains("booksmith.db.corrupt-20261103-101530-wal"));
        assert!(text.contains(&folder.display().to_string()), "folder shown");
        assert!(text.contains("Nothing was deleted") && text.contains("Hiçbir şey silinmedi"));
    }
    #[test]
    fn only_a_corrupt_database_offers_recovery() {
        assert!(offers_recovery(&failure(OpenFailureKind::Corrupt)));
        assert!(!offers_recovery(&failure(OpenFailureKind::TooNew)));
        assert!(!offers_recovery(&failure(OpenFailureKind::Io)));
    }

    #[test]
    fn log_lines_carry_no_directory_path() {
        let secret = PathBuf::from("SECRET_USER")
            .join("BookSmith")
            .join("booksmith.db");
        for kind in ALL_KINDS {
            let line = log_line(&OpenFailure {
                kind,
                path: secret.clone(),
                detail: "detail".to_owned(),
            });
            assert!(!line.contains("SECRET_USER"), "{line}");
            assert!(line.contains("booksmith.db"));
        }
    }

    #[test]
    fn recovery_notice_names_files_and_backup_date_in_both_languages() {
        let base = PathBuf::from("SECRET_USER").join("BookSmith");
        let quarantined = base.join("booksmith.db.corrupt-20261103-101530");
        let backup = base.join("backups").join("booksmith-20261102-090807.db");
        let with_backup = recovery_notice(&quarantined, Some(&backup));
        assert!(with_backup.contains("booksmith.db.corrupt-20261103-101530"));
        assert!(with_backup.contains("2026-11-02 09:08:07"));
        assert!(with_backup.contains("yedek"), "Turkish part present");
        assert!(with_backup.contains("backup"), "English part present");
        assert!(
            !with_backup.contains("SECRET_USER"),
            "notice shows file names only"
        );

        let without = recovery_notice(&quarantined, None);
        assert!(without.contains("empty library") && without.contains("boş"));
        assert!(without.contains("booksmith.db.corrupt-20261103-101530"));
    }

    fn data_paths(root: &Path) -> DataPaths {
        DataPaths {
            root: root.join("BookSmith"),
            db: root.join("BookSmith").join("booksmith.db"),
            backups: root.join("BookSmith").join("backups"),
        }
    }

    #[test]
    fn corrupt_library_is_quarantined_and_restored_from_the_latest_backup() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = data_paths(dir.path());
        {
            let (conn, _bytes) = open_library(&data).expect("first open");
            conn.execute(
                "INSERT INTO books (
                    id, file_path, path_key, file_name, format, file_size, quick_hash,
                    title, sort_title, added_at, updated_at
                 ) VALUES ('b1', 'C:/books/b1.pdf', 'c:/books/b1.pdf', 'b1.pdf', 'pdf',
                           1024, 'quick-b1', 'Book', 'book', '2026-10-29T10:00:00Z',
                           '2026-10-29T10:00:00Z')",
                [],
            )
            .expect("insert book");
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("checkpoint");
            // Discard the first-run (empty library) backup; take the backup with books.
            std::fs::remove_dir_all(&data.backups).expect("drop the empty first backup");
            booksmith_store::backup_on_start(&conn, &data.backups, 10)
                .expect("backup")
                .expect("created");
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .open(&data.db)
            .expect("open for corruption");
        file.seek(SeekFrom::Start(100)).expect("seek");
        file.write_all(&[0xFF]).expect("corrupt");
        file.sync_all().expect("sync");
        drop(file);

        let failure = match open_library(&data) {
            Err(failure) => failure,
            Ok(_) => panic!("a corrupt database must not open"),
        };
        assert_eq!(failure.kind, OpenFailureKind::Corrupt);

        let recovered = recover_corrupt(&data).expect("recovery succeeds");
        let version: u32 = recovered
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("user_version");
        assert_eq!(version, booksmith_store::LATEST_SCHEMA_VERSION);
        let books: u32 = recovered
            .conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count books");
        assert_eq!(books, 1, "the book comes back from the backup");
        assert!(recovered.notice.contains("booksmith.db.corrupt-"));
        let quarantined: Vec<String> = std::fs::read_dir(&data.root)
            .expect("read root")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("booksmith.db.corrupt-"))
            .filter(|name| !name.ends_with("-wal") && !name.ends_with("-shm"))
            .collect();
        assert_eq!(quarantined.len(), 1, "the damaged file is kept");
    }

    #[test]
    fn failed_recovery_leaves_the_damaged_library_in_place() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = data_paths(dir.path());
        drop(open_library(&data).expect("first open"));
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .open(&data.db)
            .expect("open for corruption");
        file.seek(SeekFrom::Start(100)).expect("seek");
        file.write_all(&[0xFF]).expect("corrupt");
        file.sync_all().expect("sync");
        drop(file);
        let damaged = std::fs::read(&data.db).expect("damaged bytes");
        // Block the copy target with a directory: restore preparation fails.
        std::fs::create_dir(data.root.join("booksmith.db.restore-tmp")).expect("blocker");

        let outcome = recover_corrupt(&data);

        assert!(outcome.is_err(), "explicit error, not an empty library");
        assert_eq!(std::fs::read(&data.db).expect("still there"), damaged);
    }
}
