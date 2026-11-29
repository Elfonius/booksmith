//! Diagnostics and safe mode: local evidence for a freeze report and a one-click way to turn
//! hardware acceleration off.
//!
//! - **Hardware acceleration setting:** `app.hardwareAcceleration` (`false` = off; the default is on).
//!   It is read at startup; when off, WebView2 receives `--disable-gpu --disable-gpu-compositing`
//!   ([`browser_args`]). A change takes effect after a restart.
//! - **Session marker:** opening the comic reader writes `reader-session.marker`; a clean close
//!   removes it. If it is still present on the next launch, the previous session did not end cleanly:
//!   the front end shows a one-time suggestion banner rather than silently changing anything
//!   ([`take_unclean_flag`]).
//! - **Diagnostic text:** `diag_report` combines the version/OS/WebView2, a short client-side section
//!   and the last log lines (no paths or titles; the log already passes through `redact`). No network.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use booksmith_store::settings::setting_get;
use rusqlite::Connection;

use crate::diagnostics;

/// Hardware acceleration setting key; the value is JSON `true`/`false`.
pub const HW_ACCEL_SETTING: &str = "app.hardwareAcceleration";
/// WebView2 flags that disable the GPU.
const GPU_OFF_FLAGS: &str = "--disable-gpu --disable-gpu-compositing";
/// wry's default flags (`additional_browser_args` replaces them).
pub const WRY_DEFAULT_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
/// Number of log lines attached to the diagnostic text.
const REPORT_LOG_LINES: usize = 50;
/// `diag_log` writes at most this many lines per call, each at most this many characters.
const MAX_LOG_LINES_PER_CALL: usize = 20;
const MAX_LOG_LINE_CHARS: usize = 300;
/// Upper bound on the client-side diagnostic text.
const MAX_CLIENT_REPORT_CHARS: usize = 4000;
const MARKER_FILE: &str = "reader-session.marker";

static UNCLEAN_PREVIOUS_SESSION: AtomicBool = AtomicBool::new(false);

/// Acceleration is considered on unless the setting is explicitly off (including missing or invalid values).
pub fn hardware_acceleration_enabled(conn: &Connection) -> bool {
    match setting_get(conn, HW_ACCEL_SETTING) {
        Ok(Some(setting)) => setting.value_json.trim() != "false",
        _ => true,
    }
}

/// WebView2 `additional_browser_args` value. `cdp` holds the test hook's flags (which already include
/// the wry defaults). Returns `None` when nothing extra is needed, leaving wry's default in place.
pub fn browser_args(hardware_acceleration: bool, cdp: Option<&str>) -> Option<String> {
    match (hardware_acceleration, cdp) {
        (true, None) => None,
        (true, Some(cdp)) => Some(cdp.to_owned()),
        (false, None) => Some(format!("{WRY_DEFAULT_BROWSER_ARGS} {GPU_OFF_FLAGS}")),
        (false, Some(cdp)) => Some(format!("{cdp} {GPU_OFF_FLAGS}")),
    }
}

fn marker_path() -> Option<PathBuf> {
    diagnostics::log_file_path().and_then(|log| log.parent().map(|dir| dir.join(MARKER_FILE)))
}

/// Once at process start: reads a marker left by the previous session and removes it.
pub fn init_session() {
    let Some(path) = marker_path() else {
        return;
    };
    let unclean = path.exists();
    let _ = std::fs::remove_file(&path);
    UNCLEAN_PREVIOUS_SESSION.store(unclean, Ordering::SeqCst);
    if unclean {
        diagnostics::warn("previous reader session did not end cleanly");
    }
}

/// The comic reader opened (`true`) or closed cleanly (`false`).
pub fn set_reader_session(active: bool) {
    let Some(path) = marker_path() else {
        return;
    };
    if active {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&path, b"1");
    } else {
        let _ = std::fs::remove_file(&path);
    }
}

/// Returns `true` once if the previous session did not end cleanly.
pub fn take_unclean_flag() -> bool {
    UNCLEAN_PREVIOUS_SESSION.swap(false, Ordering::SeqCst)
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Writes front-end measurement lines to the log as `INFO` (bounded; the log rotates at 1 MB x 2 files).
pub fn log_lines(lines: &[String]) {
    for line in lines.iter().take(MAX_LOG_LINES_PER_CALL) {
        diagnostics::info(&truncate_chars(line, MAX_LOG_LINE_CHARS));
    }
}

/// The last `count` log lines (redacted when written and again here).
fn log_tail(count: usize) -> Vec<String> {
    let Some(path) = diagnostics::log_file_path() else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(count);
    lines[start..]
        .iter()
        .map(|line| diagnostics::redact(line))
        .collect()
}

#[cfg(windows)]
fn os_build() -> String {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("cmd")
        .args(["/c", "ver"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "windows (unknown build)".to_owned())
}

#[cfg(not(windows))]
fn os_build() -> String {
    std::env::consts::OS.to_owned()
}

/// Builds the diagnostic text (pure concatenation, so it is testable).
pub fn build_report(
    version: &str,
    os: &str,
    webview: &str,
    client: &str,
    log_lines: &[String],
) -> String {
    let mut out = format!("BookSmith {version}\nOS: {os}\nWebView2: {webview}\n");
    out.push_str(&diagnostics::redact(&truncate_chars(
        client,
        MAX_CLIENT_REPORT_CHARS,
    )));
    out.push_str("\n--- log (last lines) ---\n");
    for line in log_lines {
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Marks the comic reader as open/closed.
#[tauri::command]
pub fn diag_reader_session(active: bool) {
    set_reader_session(active);
}

/// Returns `true` once if the previous session did not end cleanly.
#[tauri::command]
pub fn diag_safe_mode_hint() -> bool {
    take_unclean_flag()
}

/// Writes front-end measurement lines to the log.
#[tauri::command]
pub fn diag_log(lines: Vec<String>) {
    log_lines(&lines);
}

/// Copyable diagnostic text.
#[tauri::command]
pub async fn diag_report(client: String) -> String {
    let webview = tauri::webview_version().unwrap_or_else(|_| "unknown".to_owned());
    build_report(
        env!("CARGO_PKG_VERSION"),
        &os_build(),
        &webview,
        &client,
        &log_tail(REPORT_LOG_LINES),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_args_merge_gpu_flags_with_wry_defaults_and_cdp() {
        assert_eq!(browser_args(true, None), None);
        assert_eq!(browser_args(true, Some("A B")).as_deref(), Some("A B"));
        let off = browser_args(false, None).expect("args");
        assert!(off.starts_with(WRY_DEFAULT_BROWSER_ARGS));
        assert!(off.contains("--disable-gpu --disable-gpu-compositing"));
        assert!(!off.contains("  "));
        let both = browser_args(false, Some("X --remote-debugging-port=1234")).expect("args");
        assert!(both.starts_with("X --remote-debugging-port=1234"));
        assert!(both.ends_with("--disable-gpu-compositing"));
    }

    #[test]
    fn hardware_acceleration_defaults_on_and_only_false_turns_it_off() {
        let dir = tempfile::tempdir().expect("dir");
        let mut conn = booksmith_store::open(&dir.path().join("b.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        assert!(hardware_acceleration_enabled(&conn));
        booksmith_store::settings::setting_set(&conn, HW_ACCEL_SETTING, "false", "t").expect("set");
        assert!(!hardware_acceleration_enabled(&conn));
        booksmith_store::settings::setting_set(&conn, HW_ACCEL_SETTING, "true", "t").expect("set");
        assert!(hardware_acceleration_enabled(&conn));
    }

    #[test]
    fn report_is_bounded_and_labelled() {
        let long = "x".repeat(MAX_CLIENT_REPORT_CHARS * 2);
        let report = build_report("1.2.3", "Windows 11", "140.0", &long, &["a".to_owned()]);
        assert!(report.contains("BookSmith 1.2.3"));
        assert!(report.contains("--- log"));
        assert!(report.len() < MAX_CLIENT_REPORT_CHARS + 400);
    }

    #[test]
    fn unclean_flag_is_reported_once() {
        UNCLEAN_PREVIOUS_SESSION.store(true, Ordering::SeqCst);
        assert!(take_unclean_flag());
        assert!(!take_unclean_flag());
    }
}
