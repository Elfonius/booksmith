//! Mapping from a locator envelope to the Assistant's **ord axis**.
//!
//! `reading_progress.furthest_ord` and `ContextChunk.ord` share the same axis:
//! an in-book, **0-based** integer position. This module is the only place that produces the axis;
//! callers (`src-tauri::reader::progress_save_in`, later the context gatherer)
//! do not write their own format mapping.

use serde_json::Value;

/// Produces the in-book **0-based** ord from the locator's `type` field.
///
/// Axis:
/// - `pdf` / `comic` / `text`: page index = `page - 1` (the locator's `page` field
///   is 1-based).
/// - `epub`: spine (section) index = `spine - 1` (the locator's `spine` field is
///   1-based).
///
/// Only the field feeding the axis is read; full locator validation lives in
/// `src-tauri::reader::validate_locator_json`. An invalid locator, one with missing fields
/// or an unknown one returns `None` (not an error): the progress record is still
/// written, only `furthest_ord` does not advance.
pub fn furthest_ord_from_locator(locator_json: &str) -> Option<i64> {
    let value: Value = serde_json::from_str(locator_json).ok()?;
    let object = value.as_object()?;
    if object.get("v").and_then(Value::as_i64) != Some(1) {
        return None;
    }
    let field = match object.get("type").and_then(Value::as_str)? {
        "pdf" | "comic" | "text" => "page",
        "epub" => "spine",
        _ => return None,
    };
    object
        .get(field)
        .and_then(Value::as_i64)?
        .checked_sub(1)
        .filter(|ord| *ord >= 0)
}

/// Tolerance for a region rectangle fitting the page bounds (floating point).
const REGION_EDGE_EPSILON: f64 = 1e-6;

/// Is the `region` rectangle valid? `x`, `y`, `w`, `h` are exactly these four fields,
/// all finite and in 0..1; `w` and `h` are positive; the rectangle does not overflow the page
/// (`x + w <= 1`, `y + h <= 1`, within the `REGION_EDGE_EPSILON` tolerance).
fn region_rect_is_valid(rect: &Value) -> bool {
    let Some(rect) = rect.as_object() else {
        return false;
    };
    if rect.len() != 4 {
        return false;
    }
    let read = |key: &str| {
        rect.get(key)
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
    };
    let (Some(x), Some(y), Some(w), Some(h)) = (read("x"), read("y"), read("w"), read("h")) else {
        return false;
    };
    w > 0.0 && h > 0.0 && x + w <= 1.0 + REGION_EDGE_EPSILON && y + h <= 1.0 + REGION_EDGE_EPSILON
}

/// Region-note rule: `kind` and the locator's `region` field
/// are tied together. Import and IPC writes both go through this single function.
///
/// - `kind = "region"`: the locator must be `pdf` or `comic` and carry a valid `region`
///   rectangle; it cannot carry a text selection (`segments`, non-empty `quote`).
/// - Other kinds (`highlight`, `bookmark`, `page_note`) cannot carry a `region` field.
///
/// The error message contains no personal data; it names the field and the rule.
pub fn validate_region_locator(kind: &str, locator: &Value) -> Result<(), &'static str> {
    let object = locator
        .as_object()
        .ok_or("The locator must be an object.")?;
    let region = object.get("region");
    if kind != "region" {
        return match region {
            None => Ok(()),
            Some(_) => Err("Only a region note may carry a region rectangle."),
        };
    }
    if !matches!(
        object.get("type").and_then(Value::as_str),
        Some("pdf" | "comic")
    ) {
        return Err("A region note needs a pdf or comic locator.");
    }
    if !region.is_some_and(region_rect_is_valid) {
        return Err("A region note needs a region rectangle inside the page.");
    }
    if object.contains_key("segments") || object.get("quote").is_some_and(|quote| !quote.is_null())
    {
        return Err("A region note must not carry a text selection.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_format_maps_its_one_based_field_to_a_zero_based_ord() {
        for (locator, expected) in [
            (r#"{"v":1,"type":"pdf","page":42}"#, 41),
            (r#"{"v":1,"type":"comic","page":1}"#, 0),
            (r#"{"v":1,"type":"text","page":7}"#, 6),
            (r#"{"v":1,"type":"epub","spine":3,"start":0,"end":0}"#, 2),
        ] {
            assert_eq!(
                furthest_ord_from_locator(locator),
                Some(expected),
                "{locator}"
            );
        }
    }

    #[test]
    fn missing_axis_fields_and_unknown_shapes_are_none() {
        for locator in [
            r#"{"v":1,"type":"pdf"}"#,
            r#"{"v":1,"type":"comic","page":null}"#,
            r#"{"v":1,"type":"text","page":"3"}"#,
            r#"{"v":1,"type":"epub","start":0,"end":0}"#,
            r#"{"v":1,"type":"docx","page":2}"#,
            r#"{"v":2,"type":"pdf","page":2}"#,
            r#"{"v":1,"type":"pdf","page":1.5}"#,
            r#"{"type":"pdf","page":2}"#,
            "[]",
            "null",
        ] {
            assert_eq!(furthest_ord_from_locator(locator), None, "{locator}");
        }
    }

    #[test]
    fn negative_and_non_positive_indices_are_none() {
        for locator in [
            r#"{"v":1,"type":"pdf","page":0}"#,
            r#"{"v":1,"type":"pdf","page":-1}"#,
            r#"{"v":1,"type":"comic","page":-9}"#,
            r#"{"v":1,"type":"text","page":0}"#,
            r#"{"v":1,"type":"epub","spine":0}"#,
            r#"{"v":1,"type":"epub","spine":-4}"#,
        ] {
            assert_eq!(furthest_ord_from_locator(locator), None, "{locator}");
        }
    }

    #[test]
    fn large_values_are_kept_on_the_i64_axis() {
        assert_eq!(
            furthest_ord_from_locator(r#"{"v":1,"type":"pdf","page":2000000000}"#),
            Some(1_999_999_999)
        );
        let max = i64::MAX;
        let locator = format!(r#"{{"v":1,"type":"epub","spine":{max}}}"#);
        assert_eq!(furthest_ord_from_locator(&locator), Some(max - 1));
    }

    #[test]
    fn broken_json_is_none_not_an_error() {
        for locator in [
            "",
            "not json",
            "{\"v\":1,\"type\":\"pdf\",\"page\":",
            "{\"v\":1,\"type\":\"pdf\",\"page\":1",
            "\u{feff}{\"v\":1,\"type\":\"pdf\",\"page\":1}",
        ] {
            assert_eq!(furthest_ord_from_locator(locator), None, "{locator:?}");
        }
    }

    #[test]
    fn region_notes_need_a_pdf_or_comic_locator_with_a_valid_rect() {
        let comic = serde_json::json!({
            "v": 1, "type": "comic", "page": 12,
            "page_size": { "w": 1600, "h": 2400 },
            "region": { "x": 0.05, "y": 0.4, "w": 0.9, "h": 0.28 }
        });
        let pdf = serde_json::json!({
            "v": 1, "type": "pdf", "page": 3, "rotation": 0, "quote": null,
            "region": { "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0 }
        });
        assert_eq!(validate_region_locator("region", &comic), Ok(()));
        assert_eq!(validate_region_locator("region", &pdf), Ok(()));
    }

    #[test]
    fn region_notes_reject_bad_rects_types_and_selections() {
        let with = |locator: serde_json::Value| validate_region_locator("region", &locator);
        for bad in [
            serde_json::json!({"v":1,"type":"pdf","page":1}),
            serde_json::json!({"v":1,"type":"text","page":1,"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"epub","spine":1,"start":0,"end":0,"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.1,"y":0.1,"w":0.0,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.1,"y":0.1,"w":0.2,"h":-0.1}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.9,"y":0.1,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.1,"y":0.95,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.1,"y":0.1,"w":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2,"z":1}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":{"x":"0.1","y":0.1,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"region":[0.1,0.1,0.2,0.2]}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"quote":"x","region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}),
            serde_json::json!({"v":1,"type":"pdf","page":1,"segments":[],"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}),
        ] {
            assert!(with(bad.clone()).is_err(), "{bad}");
        }
        assert!(validate_region_locator("region", &serde_json::json!([])).is_err());
    }

    #[test]
    fn only_region_notes_may_carry_a_region_rect() {
        let with_rect = serde_json::json!({
            "v": 1, "type": "pdf", "page": 1,
            "region": { "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2 }
        });
        let plain = serde_json::json!({"v":1,"type":"pdf","page":1});
        for kind in ["highlight", "bookmark", "page_note"] {
            assert!(validate_region_locator(kind, &with_rect).is_err(), "{kind}");
            assert_eq!(validate_region_locator(kind, &plain), Ok(()), "{kind}");
        }
    }
}
