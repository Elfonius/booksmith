//! Local error log: `%LOCALAPPDATA%\BookSmith\logs\booksmith.log` (or the
//! `BookSmith-Store` folder when the app runs from the MSIX package).
//!
//! Rules: the app writes only under `%APPDATA%\BookSmith` and
//! `%LOCALAPPDATA%\BookSmith` (the `BookSmith-Store` names in the packaged build); the log
//! contains no book content, note text, API key or full user path. The line format is
//! `UTC RFC3339 + level + short message`. When the file exceeds 1 MB
//! it rotates to `booksmith.log.1` (at most two files). The panic hook writes the message and location,
//! then calls the default hook. A write failure does not crash the app; it is silently skipped.
//!
//! No new dependency: the timestamp, rotation and privacy filter are done with `std`.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// Log subdirectory (`logs`).
const LOG_DIR: &str = "logs";
/// Active log file.
const LOG_FILE: &str = "booksmith.log";
/// The single backup file; at most two files in total.
const LOG_ARCHIVE: &str = "booksmith.log.1";
/// Rotation threshold: 1 MB.
pub const MAX_LOG_BYTES: u64 = 1024 * 1024;
/// Upper bound on a single line: a huge error message must not fill the file on its own.
const MAX_MESSAGE_BYTES: usize = 16 * 1024;

static LOG_PATH: RwLock<Option<PathBuf>> = RwLock::new(None);
static PANIC_HOOK: Once = Once::new();
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Builds the log file path from the `%LOCALAPPDATA%` value (does no I/O).
pub fn log_path(local_app_data: &Path) -> PathBuf {
    local_app_data
        .join(crate::app_dir::dir_name())
        .join(LOG_DIR)
        .join(LOG_FILE)
}

/// Sets up the log and panic hook at app startup. If the platform log directory
/// is not found it silently disables itself (the app does not crash).
pub fn init() {
    let Some(path) = default_log_path() else {
        return;
    };
    init_at(&path);
}

fn default_log_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA").map(|dir| log_path(Path::new(&dir)))
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|home| {
            PathBuf::from(home)
                .join("Library")
                .join("Logs")
                .join(crate::app_dir::dir_name())
                .join(LOG_FILE)
        })
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        std::env::var_os("XDG_STATE_HOME")
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()))
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|v| !v.is_empty())
                    .map(|home| PathBuf::from(home).join(".local").join("share"))
            })
            .map(|dir| log_path(&dir))
    }
}

/// Sets up the log at a specific file path (a temp directory in tests).
pub fn init_at(path: &Path) {
    if let Ok(mut slot) = LOG_PATH.write() {
        *slot = Some(path.to_path_buf());
    }
    install_panic_hook();
}

/// Writes an error message to the log; the privacy filter is applied.
pub fn error(message: &str) {
    write_line("ERROR", message);
}

/// Writes an informational line to the log (diagnostic measurements); the privacy filter is applied.
pub fn info(message: &str) {
    write_line("INFO", message);
}

/// Path of the installed log file (`None` if not installed).
pub fn log_file_path() -> Option<PathBuf> {
    match LOG_PATH.read() {
        Ok(slot) => slot.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

/// Writes a warning message to the log; the privacy filter is applied.
pub fn warn(message: &str) {
    write_line("WARN", message);
}

fn write_line(level: &str, message: &str) {
    let path = match LOG_PATH.read() {
        Ok(slot) => slot.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    };
    let Some(path) = path else {
        return;
    };
    append_at(&path, level, message);
}

/// Appends the line as timestamp + level + a message that has passed the privacy filter.
/// Rotation and write errors are ignored; the caller is never made to panic.
pub fn append_at(path: &Path, level: &str, message: &str) {
    let clean = redact(message);
    let clean = truncate_bytes(&clean, MAX_MESSAGE_BYTES);
    let line = format!("{} {level} {clean}\n", utc_rfc3339(SystemTime::now()));
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    rotate_if_needed(path, line.len() as u64);
    if let Some(dir) = path.parent()
        && fs::create_dir_all(dir).is_err()
    {
        return;
    }
    let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) else {
        return;
    };
    let _ = file.write_all(line.as_bytes());
}

fn rotate_if_needed(path: &Path, incoming: u64) {
    let Ok(metadata) = fs::metadata(path) else {
        return;
    };
    if metadata.len().saturating_add(incoming) <= MAX_LOG_BYTES {
        return;
    }
    let archive = path.with_file_name(LOG_ARCHIVE);
    let _ = fs::remove_file(&archive);
    let _ = fs::rename(path, archive);
}

/// UTC timestamp, RFC3339 (`YYYY-MM-DDTHH:MM:SSZ`). There is no time zone library.
fn utc_rfc3339(now: SystemTime) -> String {
    let seconds = now
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let days = seconds.div_euclid(86_400);
    let of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = of_day / 3_600;
    let minute = (of_day % 3_600) / 60;
    let second = of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Howard Hinnant's days-to-date algorithm (1970-01-01 = 0).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    let year = year + i64::from(month <= 2);
    (year, month as u32, day as u32)
}

/// Privacy filter: the full user path is shortened to `%USERPROFILE%` (Windows) or `~` (macOS/Linux),
/// remaining absolute paths drop to just the file name, key-like strings beginning with `sk-`
/// are masked, and line breaks become spaces.
pub fn redact(message: &str) -> String {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME").map(PathBuf::from);
    redact_with(message, home.as_deref())
}

/// The stderr line goes through the **same** filter as the file log: while the panic
/// hook and `booksmith.log` are redacted, the console does not leak a raw path.
pub fn stderr_line(message: &str) -> String {
    redact(message)
}

/// Writes the redacted line to stderr (for running from a console/log capture).
pub fn stderr(message: &str) {
    eprintln!("{}", stderr_line(message));
}

fn redact_with(message: &str, home: Option<&Path>) -> String {
    #[cfg(windows)]
    let placeholder = "%USERPROFILE%";
    #[cfg(not(windows))]
    let placeholder = "~";
    let mut clean = match home {
        Some(home) => replace_ascii_case_insensitive(message, &home.to_string_lossy(), placeholder),
        None => message.to_owned(),
    };
    clean = mask_api_keys(&clean);
    clean = shorten_absolute_paths(&clean);
    clean.replace(['\r', '\n'], " ")
}

/// ASCII case-insensitive string replacement; walks on UTF-8 boundaries.
fn replace_ascii_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return haystack.to_owned();
    }
    let mut out = String::with_capacity(haystack.len());
    let mut rest = haystack;
    loop {
        let found = rest.char_indices().find(|(index, _)| {
            rest[*index..]
                .get(..needle.len())
                .is_some_and(|candidate| candidate.eq_ignore_ascii_case(needle))
        });
        let Some((index, _)) = found else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..index]);
        out.push_str(replacement);
        rest = &rest[index + needle.len()..];
    }
}

/// Masks keys of the form `sk-...`; the key body is a run of `[A-Za-z0-9_-]`.
fn mask_api_keys(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(index) = rest.find("sk-") {
        out.push_str(&rest[..index]);
        out.push_str("sk-[redacted]");
        let after = &rest[index + 3..];
        let end = after
            .char_indices()
            .find(|(_, character)| {
                !(character.is_ascii_alphanumeric() || *character == '-' || *character == '_')
            })
            .map_or(after.len(), |(offset, _)| offset);
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

/// Reduces Windows drive and UNC absolute paths to just the file name.
fn shorten_absolute_paths(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        if let Some(length) = absolute_path_len(rest) {
            let path = &rest[..length];
            let name = path
                .rsplit(['\\', '/'])
                .find(|part| !part.is_empty())
                .unwrap_or(path);
            out.push_str(name);
            rest = &rest[length..];
        } else {
            let character = rest.chars().next().unwrap_or_default();
            out.push(character);
            rest = &rest[character.len_utf8()..];
        }
    }
    out
}

fn absolute_path_len(input: &str) -> Option<usize> {
    let bytes = input.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let posix = cfg!(not(windows)) && bytes.len() >= 2 && bytes[0] == b'/' && bytes[1] != b'/';
    if !drive && !input.starts_with(r"\\") && !posix {
        return None;
    }
    let min_len = if posix { 2 } else { 4 };
    let mut end = 0;
    for (index, character) in input.char_indices() {
        if character.is_whitespace()
            || matches!(character, '"' | '\'' | ')' | ']' | '}' | ',' | ';')
        {
            break;
        }
        end = index + character.len_utf8();
    }
    (end >= min_len).then_some(end)
}

fn truncate_bytes(input: &str, max: usize) -> &str {
    if input.len() <= max {
        return input;
    }
    let mut end = max;
    while !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

/// Writes the panic message and location to the log; then the default behavior continues.
fn install_panic_hook() {
    PANIC_HOOK.call_once(|| {
        let default_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            write_line("ERROR", &panic_message(info));
            default_hook(info);
        }));
    });
}

fn panic_message(info: &PanicHookInfo<'_>) -> String {
    let payload = if let Some(message) = info.payload().downcast_ref::<&str>() {
        (*message).to_owned()
    } else if let Some(message) = info.payload().downcast_ref::<String>() {
        message.clone()
    } else {
        "non-string panic payload".to_owned()
    };
    let location = info.location().map_or_else(
        || "unknown location".to_owned(),
        |location| {
            format!(
                "{}:{}:{}",
                location.file(),
                location.line(),
                location.column()
            )
        },
    );
    format!("panic at {location}: {payload}")
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn privacy_filter_shortens_user_paths_and_masks_api_keys() {
        let home = Path::new(r"C:\Users\SECRET_USER");
        let message = format!(
            r"failed reading {}\Desktop\Gizli Kitap.pdf with key sk-live-ABC123xyz",
            home.display()
        );
        let clean = redact_with(&message, Some(home));
        assert!(!clean.contains("SECRET_USER"), "{clean}");
        #[cfg(windows)]
        assert!(clean.contains("%USERPROFILE%"), "{clean}");
        #[cfg(not(windows))]
        assert!(clean.contains('~'), "{clean}");
        assert!(clean.contains("sk-[redacted]"), "{clean}");
        assert!(!clean.contains("ABC123xyz"), "{clean}");
    }

    #[test]
    fn stderr_lines_are_redacted_too() {
        let message = r"recovery failed: C:\Users\SECRET\Desktop\gizli.pdf (sk-live-SECRET123)";
        let clean = stderr_line(message);
        assert!(!clean.contains("SECRET\\"), "{clean}");
        assert!(!clean.contains("Users"), "{clean}");
        assert!(clean.contains("gizli.pdf"), "{clean}");
        assert!(clean.contains("sk-[redacted]"), "{clean}");
    }

    #[test]
    fn paths_without_a_profile_are_reduced_to_the_file_name() {
        let clean = redact_with(r"open C:\Books\Secret.pdf failed", None);
        assert!(!clean.contains(r"C:\Books"), "{clean}");
        assert!(clean.contains("Secret.pdf"), "{clean}");
    }

    #[test]
    fn timestamps_are_utc_rfc3339() {
        assert_eq!(utc_rfc3339(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        assert_eq!(
            utc_rfc3339(UNIX_EPOCH + std::time::Duration::from_secs(1_785_110_400)),
            "2026-07-27T00:00:00Z"
        );
    }

    #[test]
    fn a_log_over_one_megabyte_rotates_to_one_archive() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("BookSmith").join("logs").join(LOG_FILE);
        fs::create_dir_all(path.parent().expect("parent")).expect("create logs");
        fs::write(&path, vec![b'x'; MAX_LOG_BYTES as usize]).expect("seed log");

        append_at(&path, "ERROR", "after rotation");

        let archive = path.with_file_name(LOG_ARCHIVE);
        assert_eq!(
            fs::metadata(&archive).expect("archive").len(),
            MAX_LOG_BYTES,
            "dolu dosya booksmith.log.1'e döner"
        );
        let fresh = fs::read_to_string(&path).expect("fresh log");
        assert!(fresh.contains("after rotation"), "{fresh}");
        assert_eq!(fresh.lines().count(), 1);
    }

    #[test]
    fn panic_hook_writes_the_message_and_location_then_keeps_the_default_behaviour() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("BookSmith").join("logs").join(LOG_FILE);
        init_at(&path);

        let caught = std::panic::catch_unwind(|| {
            panic!("synthetic panic sk-test-ABC123 at the press");
        });
        assert!(caught.is_err(), "panik yakalanır ama günlüğe yazılır");

        let text = fs::read_to_string(&path).expect("panic log");
        assert!(text.contains("panic"), "{text}");
        assert!(text.contains("synthetic panic"), "{text}");
        assert!(text.contains("diagnostics.rs"), "konum yazılır: {text}");
        assert!(text.contains("sk-[redacted]"), "{text}");
        assert!(!text.contains("sk-test-ABC123"), "{text}");
    }
}
