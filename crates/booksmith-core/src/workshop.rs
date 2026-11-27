//! Workshop (world layer) business rules: the daily greeting and the resurfaced-quote pick.
//!
//! The title ladder (Apprentice/Journeyman/Master/Head Master) and item unlocks were REMOVED;
//! the user is always addressed as "Usta" (Turkish form of address). The old
//! `workshop.rank_peak/unlocked/seen` settings are neither read nor written (there is no
//! data-deleting migration; the old keys stay harmlessly).
//!
//! Everything is PURE and its inputs are explicit: no time zone, system clock or database. The client
//! supplies the local date (`YYYY-MM-DD`) and hour (0..=23); queries live in `booksmith-store`.
//!
//! The product's red lines are encoded in code: no streaks, goals,
//! counters, percentages, remaining thresholds or locked silhouettes; only the greeting and the user's own quote.

/// Kind of the daily greeting. `Welcome` on the first open of the day; after that by hour.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Greeting {
    Welcome,
    Morning,
    Afternoon,
    Evening,
    Night,
}

impl Greeting {
    /// External id (i18n key suffix).
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Greeting::Welcome => "welcome",
            Greeting::Morning => "morning",
            Greeting::Afternoon => "afternoon",
            Greeting::Evening => "evening",
            Greeting::Night => "night",
        }
    }
}

/// Time-of-day bucket for the hour (0..=23): 05-11 morning, 12-17 afternoon, 18-21 evening, 22-04 night.
/// Values above 23 are not `Night`: the caller rejects them ([`valid_hour`]).
#[must_use]
pub fn time_of_day(hour: u8) -> Greeting {
    match hour {
        5..=11 => Greeting::Morning,
        12..=17 => Greeting::Afternoon,
        18..=21 => Greeting::Evening,
        _ => Greeting::Night,
    }
}

/// Greeting: "welcome" on the first open of the day, then the hour greeting.
#[must_use]
pub fn greeting_for(hour: u8, first_open_today: bool) -> Greeting {
    if first_open_today {
        Greeting::Welcome
    } else {
        time_of_day(hour)
    }
}

/// Is it an hour in 0..=23?
#[must_use]
pub fn valid_hour(hour: i64) -> bool {
    (0..=23).contains(&hour)
}

// ------------------------------------------------------------------ takvim (saf, saat dilimsiz)

/// Is `YYYY-MM-DD` a real calendar day (1970..=9999)?
#[must_use]
pub fn is_valid_local_date(date: &str) -> bool {
    parse_date(date).is_some()
}

fn parse_date(date: &str) -> Option<(i64, i64, i64)> {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return None;
    }
    let year: i64 = date[0..4].parse().ok()?;
    let month: i64 = date[5..7].parse().ok()?;
    let day: i64 = date[8..10].parse().ok()?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ if leap => 29,
        _ => 28,
    };
    if !(1..=max_day).contains(&day) {
        return None;
    }
    Some((year, month, day))
}

/// Day number (1970-01-01 = 0); Hinnant `days_from_civil`.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (if month <= 2 { y + 1 } else { y }, month, day)
}

/// The day `n` days before `date` (`YYYY-MM-DD`). An invalid date gives `None`.
#[must_use]
pub fn date_minus_days(date: &str, n: u32) -> Option<String> {
    let (y, m, d) = parse_date(date)?;
    let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) - i64::from(n));
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

/// Whole-day difference between two days (`later - earlier`); invalid input gives `None`.
#[must_use]
pub fn days_between(earlier: &str, later: &str) -> Option<i64> {
    let (y1, m1, d1) = parse_date(earlier)?;
    let (y2, m2, d2) = parse_date(later)?;
    Some(days_from_civil(y2, m2, d2) - days_from_civil(y1, m1, d1))
}

// ------------------------------------------------------------------ resurfaced quote

/// A quote must be at least this old (days).
pub const QUOTE_MIN_AGE_DAYS: u32 = 7;

/// FNV-1a 64: a deterministic, platform-independent number derived from the day's date.
fn fnv1a(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Index of the day's quote: always the same number for the same `local_date` and the same candidate count.
/// Aday yoksa `None`.
#[must_use]
pub fn pick_quote_index(local_date: &str, candidates: usize) -> Option<usize> {
    if candidates == 0 {
        return None;
    }
    let count = u64::try_from(candidates).ok()?;
    usize::try_from(fnv1a(local_date) % count).ok()
}

/// The "last week / month / a few months ago / last year" bucket by the quote's age
/// (the key of the UI sentence; the number is not shown).
#[must_use]
pub fn quote_span(age_days: i64) -> &'static str {
    match age_days {
        i64::MIN..=20 => "week",
        21..=59 => "month",
        60..=364 => "months",
        _ => "year",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn greeting_is_welcome_first_then_follows_the_hour() {
        assert_eq!(greeting_for(3, true), Greeting::Welcome);
        assert_eq!(greeting_for(23, true), Greeting::Welcome);
        assert_eq!(greeting_for(4, false), Greeting::Night);
        assert_eq!(greeting_for(5, false), Greeting::Morning);
        assert_eq!(greeting_for(11, false), Greeting::Morning);
        assert_eq!(greeting_for(12, false), Greeting::Afternoon);
        assert_eq!(greeting_for(17, false), Greeting::Afternoon);
        assert_eq!(greeting_for(18, false), Greeting::Evening);
        assert_eq!(greeting_for(21, false), Greeting::Evening);
        assert_eq!(greeting_for(22, false), Greeting::Night);
        assert_eq!(greeting_for(0, false), Greeting::Night);
        assert_eq!(Greeting::Welcome.id(), "welcome");
        assert!(valid_hour(0) && valid_hour(23) && !valid_hour(24) && !valid_hour(-1));
    }

    #[test]
    fn calendar_helpers_handle_month_year_and_leap_boundaries() {
        assert!(is_valid_local_date("2026-11-12"));
        assert!(is_valid_local_date("2024-02-29"));
        assert!(!is_valid_local_date("2026-02-29"));
        assert!(!is_valid_local_date("2026-13-01"));
        assert!(!is_valid_local_date("2026-1-1"));
        assert!(!is_valid_local_date("not-a-date"));
        assert!(!is_valid_local_date("1969-12-31"));
        assert_eq!(
            date_minus_days("2026-11-12", 7).as_deref(),
            Some("2026-11-05")
        );
        assert_eq!(
            date_minus_days("2026-03-01", 1).as_deref(),
            Some("2026-02-28")
        );
        assert_eq!(
            date_minus_days("2024-03-01", 1).as_deref(),
            Some("2024-02-29")
        );
        assert_eq!(
            date_minus_days("2026-01-03", 7).as_deref(),
            Some("2025-12-27")
        );
        assert_eq!(date_minus_days("2026-13-01", 1), None);
        assert_eq!(days_between("2026-11-05", "2026-11-12"), Some(7));
        assert_eq!(days_between("2025-12-27", "2026-01-03"), Some(7));
    }

    #[test]
    fn the_quote_pick_is_stable_within_a_day_and_varies_across_days() {
        assert_eq!(pick_quote_index("2026-11-12", 0), None);
        let first = pick_quote_index("2026-11-12", 17).expect("pick");
        for _ in 0..5 {
            assert_eq!(pick_quote_index("2026-11-12", 17), Some(first));
        }
        assert!(first < 17);
        assert_eq!(pick_quote_index("2026-11-12", 1), Some(0));
        // Cross-language constant: `src/ipc/workshopMock.test.ts` expects the same number (FNV-1a 64 mod 17).
        assert_eq!(pick_quote_index("2026-11-12", 17), Some(7));
        let days: std::collections::BTreeSet<usize> = (1..=28)
            .map(|d| pick_quote_index(&format!("2026-11-{d:02}"), 17).expect("pick"))
            .collect();
        assert!(days.len() > 5, "farklı günler farklı alıntılar seçmeli");
    }

    #[test]
    fn quote_span_buckets_follow_age() {
        assert_eq!(quote_span(7), "week");
        assert_eq!(quote_span(20), "week");
        assert_eq!(quote_span(21), "month");
        assert_eq!(quote_span(59), "month");
        assert_eq!(quote_span(60), "months");
        assert_eq!(quote_span(364), "months");
        assert_eq!(quote_span(365), "year");
    }
}
