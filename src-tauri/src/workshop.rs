//! Workshop command: `workshop_state`.
//!
//! A thin wrapper: greeting and quote selection live in
//! `booksmith-core::workshop`, fact gathering and `settings` persistence in
//! `booksmith-store::workshop`. Here only the clock stamp is produced and error codes
//! are mapped: an invalid date/hour gives `invalid-argument`, other errors `internal`.

use std::sync::Arc;

use booksmith_core::ipc::{IpcError, WorkshopRequest, WorkshopState};
use booksmith_store::StoreError;
use booksmith_store::workshop::workshop_state as compute_state;
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, with_db};

fn workshop_error(error: StoreError) -> IpcError {
    match error {
        StoreError::Conflict(_) => {
            make_ipc_error("invalid-argument", "The local date or hour is not valid.")
        }
        _ => make_ipc_error("internal", "The library is unavailable."),
    }
}

/// Pure core of `workshop_state` (in tests the clock is supplied from outside).
pub fn workshop_state_in(
    conn: &mut Connection,
    request: &WorkshopRequest,
    now: &str,
) -> Result<WorkshopState, IpcError> {
    compute_state(conn, request, now).map_err(workshop_error)
}

/// Single state payload for the Workshop screen and the day's plaque. Writes only to `settings` and only with an explicit
/// marker (`mark_greeted`).
#[tauri::command]
pub async fn workshop_state(
    state: State<'_, AppState>,
    request: WorkshopRequest,
) -> Result<WorkshopState, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        workshop_state_in(conn, &request, &booksmith_import::utc_now_rfc3339())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(date: &str, hour: i64) -> WorkshopRequest {
        WorkshopRequest {
            local_date: date.to_owned(),
            hour,
            utc_offset_minutes: 0,
            mark_greeted: false,
        }
    }

    #[test]
    fn invalid_local_dates_and_hours_map_to_invalid_argument() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        for (date, hour) in [("12.11.2026", 9), ("2026-02-30", 9), ("2026-11-12", 24)] {
            let error = workshop_state_in(&mut conn, &request(date, hour), "2026-11-12T00:00:00Z")
                .expect_err("must be refused");
            assert_eq!(error.code, "invalid-argument", "{date} {hour}");
        }
        let ok = workshop_state_in(&mut conn, &request("2026-11-12", 9), "2026-11-12T00:00:00Z")
            .expect("valid request");
        assert!(ok.enabled);
        assert_eq!(ok.greeting, "welcome");
    }
}
