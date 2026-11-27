//! Window close guard: the "progress is never lost" invariant.
//!
//! Problem: when the user turned a page and closed the window right away, the front end's
//! 500 ms progress coalescing (`progressSaver`) let the process exit before the
//! pending page was written (`pagehide` fires but the `progress_save`
//! IPC did not make it). Solution: the main window's first close request is
//! blocked, the `bs://flush-before-close` event goes to the front end, the front end flushes the pending
//! record and reports with the `close_ready` command, and only then does the window
//! actually close.
//!
//! This module is only the **state machine** (pure, knows nothing about Tauri, tested);
//! the Tauri wiring is in `lib.rs` and [`close_ready`].
//!
//! No deadlock: if the front end does not respond (a crashed/frozen webview)
//! the window closes anyway after [`FLUSH_TIMEOUT`]; a second close request
//! during the wait (the user clicked again) closes immediately.
//!
//! States: `Idle → WaitingFlush(deadline) → Closing`. `Closing` is a terminal
//! state: a `CloseRequested` arriving while the window is closing is not blocked.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use booksmith_core::ipc::IpcError;
use tauri::{Manager, State, Window};

/// The longest time allowed for the front end to flush the pending record.
pub const FLUSH_TIMEOUT: Duration = Duration::from_millis(1500);

/// Label of the main window (same as `finish_setup`).
pub const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    WaitingFlush { deadline: Instant },
    Closing,
}

/// Decision given on a close request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseDecision {
    /// Block the close, ask the front end to flush and start the timeout.
    PreventAndRequestFlush,
    /// Allow the close (do not block).
    Allow,
}

/// Close state machine. The clock is supplied from outside (`now`): no sleeping in tests.
#[derive(Debug)]
pub struct CloseGuard {
    state: Phase,
}

impl Default for CloseGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl CloseGuard {
    pub const fn new() -> Self {
        Self { state: Phase::Idle }
    }

    /// The window received `CloseRequested`.
    pub fn on_close_requested(&mut self, now: Instant) -> CloseDecision {
        match self.state {
            Phase::Idle => {
                self.state = Phase::WaitingFlush {
                    deadline: now + FLUSH_TIMEOUT,
                };
                CloseDecision::PreventAndRequestFlush
            }
            // A second request during the wait or a request arriving while the close
            // is in progress: close immediately.
            Phase::WaitingFlush { .. } | Phase::Closing => {
                self.state = Phase::Closing;
                CloseDecision::Allow
            }
        }
    }

    /// The front end sent `close_ready`. `true`: the window should be closed now.
    /// A confirmation arriving outside the wait (e.g. late or fake) is ignored.
    pub fn on_flush_ack(&mut self) -> bool {
        if matches!(self.state, Phase::WaitingFlush { .. }) {
            self.state = Phase::Closing;
            true
        } else {
            false
        }
    }

    /// Timeout check. `true`: time is up, the window should be closed.
    pub fn on_timeout(&mut self, now: Instant) -> bool {
        match self.state {
            Phase::WaitingFlush { deadline } if now >= deadline => {
                self.state = Phase::Closing;
                true
            }
            _ => false,
        }
    }
}

/// Shared state held with `app.manage`.
#[derive(Debug, Default)]
pub struct CloseGuardState(pub Mutex<CloseGuard>);

impl CloseGuardState {
    /// If the lock is poisoned the close must still flow: take the contents.
    fn lock(&self) -> std::sync::MutexGuard<'_, CloseGuard> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// `WindowEvent::CloseRequested` handler (`lib.rs` wires it). Main window only.
pub fn handle_close_requested(window: &Window, api: &tauri::CloseRequestApi) {
    use tauri::Emitter;

    if window.label() != MAIN_WINDOW_LABEL {
        return;
    }
    let Some(state) = window.try_state::<CloseGuardState>() else {
        return;
    };
    let decision = state.lock().on_close_requested(Instant::now());
    if decision == CloseDecision::Allow {
        return;
    }
    api.prevent_close();
    if window
        .emit(booksmith_core::ipc::EVENT_FLUSH_BEFORE_CLOSE, ())
        .is_err()
    {
        // The event could not be sent: the front end cannot respond; no need to wait.
        if state.lock().on_flush_ack() {
            let _ = window.close();
        }
        return;
    }
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FLUSH_TIMEOUT);
        let Some(state) = window.try_state::<CloseGuardState>() else {
            return;
        };
        if state.lock().on_timeout(Instant::now()) {
            let _ = window.close();
        }
    });
}

/// The front end flushed the pending progress; actually close the window. If called
/// outside the wait it is ignored (the front end cannot close the window by itself).
#[tauri::command]
pub async fn close_ready(
    window: Window,
    state: State<'_, CloseGuardState>,
) -> Result<(), IpcError> {
    if state.lock().on_flush_ack() {
        window.close().map_err(|_| IpcError {
            code: "internal".to_owned(),
            message: "The window could not be closed.".to_owned(),
            detail: None,
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_close_request_waits_for_the_flush() {
        let mut guard = CloseGuard::new();
        assert_eq!(
            guard.on_close_requested(Instant::now()),
            CloseDecision::PreventAndRequestFlush
        );
    }

    #[test]
    fn flush_ack_closes() {
        let mut guard = CloseGuard::new();
        guard.on_close_requested(Instant::now());
        assert!(guard.on_flush_ack(), "ack while waiting closes the window");
        // A CloseRequested arriving while the window is closing is not blocked.
        assert_eq!(
            guard.on_close_requested(Instant::now()),
            CloseDecision::Allow
        );
    }

    #[test]
    fn timeout_closes_after_1500ms() {
        let mut guard = CloseGuard::new();
        let start = Instant::now();
        guard.on_close_requested(start);
        assert!(
            !guard.on_timeout(start + Duration::from_millis(1499)),
            "1499 ms: still waiting"
        );
        assert!(
            guard.on_timeout(start + Duration::from_millis(1500)),
            "1500 ms: close without the frontend"
        );
        assert_eq!(
            guard.on_close_requested(start + Duration::from_millis(1501)),
            CloseDecision::Allow
        );
        assert_eq!(FLUSH_TIMEOUT, Duration::from_millis(1500));
    }

    #[test]
    fn second_close_request_closes_immediately() {
        let mut guard = CloseGuard::new();
        let start = Instant::now();
        assert_eq!(
            guard.on_close_requested(start),
            CloseDecision::PreventAndRequestFlush
        );
        assert_eq!(
            guard.on_close_requested(start + Duration::from_millis(10)),
            CloseDecision::Allow
        );
        // The close has begun: a later ack/timeout does not close a second time.
        assert!(!guard.on_flush_ack());
        assert!(!guard.on_timeout(start + Duration::from_secs(5)));
    }

    #[test]
    fn ack_without_a_pending_close_is_ignored() {
        let mut guard = CloseGuard::new();
        assert!(!guard.on_flush_ack(), "idle: a stray ack must not close");
        assert!(!guard.on_timeout(Instant::now() + Duration::from_secs(60)));
        assert_eq!(
            guard.on_close_requested(Instant::now()),
            CloseDecision::PreventAndRequestFlush,
            "the stray ack left the guard idle"
        );
    }

    #[test]
    fn late_timeout_after_ack_does_not_close_twice() {
        let mut guard = CloseGuard::new();
        let start = Instant::now();
        guard.on_close_requested(start);
        assert!(guard.on_flush_ack());
        assert!(!guard.on_timeout(start + Duration::from_secs(2)));
    }
}
