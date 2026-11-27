//! Timestamp: ISO-8601 UTC (RFC 3339) for `added_at`/`updated_at`.
//!
//! `chrono` is deliberately NOT added: the only need is the
//! `YYYY-MM-DDTHH:MM:SSZ` format from the system clock. This format is fixed length and
//! sorts chronologically lexicographically (`added_at`/`updated_at` are TEXT).
//! The calendar conversion is Howard Hinnant's `civil_from_days` algorithm
//! (public domain, integer arithmetic); correct in the 1970-9999 range.

use std::time::{SystemTime, UNIX_EPOCH};

/// The current UTC time, `YYYY-MM-DDTHH:MM:SSZ`.
///
/// If the clock is before the UNIX epoch (a broken system clock) `1970-01-01T00:00:00Z`
/// is written: a floor value is preferred over producing an invalid stamp.
pub fn utc_now_rfc3339() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    format_rfc3339(seconds)
}

/// Converts UNIX seconds to an RFC 3339 UTC stamp (including leap years).
fn format_rfc3339(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let rest = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3_600,
        (rest % 3_600) / 60,
        rest % 60
    )
}

/// Days since 1970-01-01 -> (year, month, day).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month as u32, day as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_epochs_map_to_rfc3339() {
        let cases: &[(u64, &str)] = &[
            (0, "1970-01-01T00:00:00Z"),
            (59, "1970-01-01T00:00:59Z"),
            (86_400, "1970-01-02T00:00:00Z"),
            // 2000-02-29 (leap year, century rule).
            (951_782_400, "2000-02-29T00:00:00Z"),
            // 2023-11-14T22:13:20Z (a known sample stamp).
            (1_700_000_000, "2023-11-14T22:13:20Z"),
            // 2024-02-29T23:59:59Z.
            (1_709_251_199, "2024-02-29T23:59:59Z"),
            // 9999-12-31T23:59:59Z (the format's upper bound).
            (253_402_300_799, "9999-12-31T23:59:59Z"),
        ];
        for (seconds, expected) in cases {
            assert_eq!(format_rfc3339(*seconds), *expected, "saniye: {seconds}");
        }
    }

    #[test]
    fn now_is_a_sortable_rfc3339_utc_stamp() {
        let now = utc_now_rfc3339();
        assert_eq!(now.len(), 20, "sabit uzunluk: {now}");
        assert!(now.ends_with('Z'), "UTC işareti: {now}");
        assert_eq!(&now[4..5], "-", "yıl-ay ayırıcı: {now}");
        assert_eq!(&now[10..11], "T", "tarih-saat ayırıcı: {now}");
        // Lexicographic order = chronological order (TEXT column).
        let earlier = format_rfc3339(0);
        assert!(earlier < now, "1970 damgası bugünden önce sıralanır");
    }
}
