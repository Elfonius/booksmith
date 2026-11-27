//! `fold()`: the single folding rule for search.
//!
//! Order: NFC -> `İ`, `I`, `ı` -> `i` -> Unicode lowercase -> NFD + drop combining
//! marks -> collapse whitespace. The TS twin
//! (`src/readers/pdf/fold.ts`) follows the same rule; both are checked
//! against the same table. `fold()` is for search; for sorting
//! `sort_key()` is a separate function.
//!
//! Accents are not preserved: step 4 drops combining marks after NFD
//! (`Kâğıt → kagit`, `é → e`). Accents not in the table follow the same rule.
//!
//! NFC is applied per source character (same as `fold(ch)` in the
//! TS twin). Combining marks on `İ`/`I`/`ı` therefore are not first
//! composed into a single character; the Turkish mapping (`I` + U+0307 → `i`) stays intact.

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// Folds text into its search form (the table in the tests).
pub fn fold(text: &str) -> String {
    fold_with_map(text).0
}

/// Same output as `fold()`; additionally, for each byte of the folded string, returns the
/// **character** index in the original text that produced that byte. Search highlighting
/// maps a folded position back to the original text with this map.
///
/// `map.len() == folded.len()` (bytes). Folding can change the byte length
/// (`I` + U+0307 → `i`, `ẞ` → `ß`); each output byte points to its own source character.
/// Collapsed whitespace maps to the first character of the whitespace run.
pub fn fold_with_map(text: &str) -> (String, Vec<usize>) {
    let mut folded = String::with_capacity(text.len());
    let mut map: Vec<usize> = Vec::with_capacity(text.len());
    let mut pending_space: Option<usize> = None;

    for (char_index, ch) in text.chars().enumerate() {
        // Rust `char::is_whitespace` = Unicode `White_Space` (the TS twin uses it too).
        if ch.is_whitespace() {
            if !folded.is_empty() {
                pending_space.get_or_insert(char_index);
            }
            continue;
        }
        let piece = fold_char(ch);
        if piece.is_empty() {
            // A character made only of a combining mark (e.g. a lone U+0301)
            // does not appear in the folded text; it produces no whitespace either.
            continue;
        }
        if let Some(space_index) = pending_space.take() {
            folded.push(' ');
            map.push(space_index);
        }
        for c in piece.chars() {
            folded.push(c);
            map.extend(std::iter::repeat_n(char_index, c.len_utf8()));
        }
    }
    (folded, map)
}

/// Folds a single source character; gives the same result as `fold(ch)` in the TS twin.
fn fold_char(ch: char) -> String {
    let nfc: String = ch.to_string().nfc().collect();
    let mut out = String::new();
    for c in nfc.chars() {
        let mapped = match c {
            'İ' | 'I' | 'ı' => 'i',
            other => other,
        };
        for lower in mapped.to_lowercase() {
            for normalized in lower.to_string().nfd() {
                if !is_combining_mark(normalized) {
                    out.push(normalized);
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The table (verbatim) + other examples of the same rule.
    const TABLE: &[(&str, &str)] = &[
        ("IŞIK", "isik"),
        ("ışık", "isik"),
        ("İstanbul", "istanbul"),
        ("Kâğıt", "kagit"),
        ("ÇİÇEK", "cicek"),
        ("ÖĞÜT", "ogut"),
        ("Hikâye", "hikaye"),
        ("é", "e"),
        ("Iİıi", "iiii"),
    ];

    #[test]
    fn spec_table() {
        for (input, expected) in TABLE {
            assert_eq!(fold(input), *expected, "fold({input:?})");
        }
    }

    #[test]
    fn capital_i_with_combining_dot_folds_to_plain_i() {
        assert_eq!(fold("I\u{0307}"), "i");
        assert_eq!(fold("I\u{0307}stanbul"), "istanbul");
    }

    #[test]
    fn whitespace_is_collapsed_and_trimmed() {
        assert_eq!(fold("  Işık \t\n  Şeker  "), "isik seker");
        assert_eq!(fold("\u{00a0}ışık\u{00a0}"), "isik");
        assert_eq!(fold(""), "");
        assert_eq!(fold("   "), "");
    }

    #[test]
    fn fold_matches_fold_with_map_output() {
        for input in [
            "",
            "IŞIK",
            "  İstanbul  ",
            "Kâğıt üzerine ışık",
            "I\u{0307}",
            "e\u{0301}x",
            "ẞ",
        ] {
            assert_eq!(fold(input), fold_with_map(input).0, "fold({input:?})");
        }
    }

    #[test]
    fn map_points_at_original_characters() {
        let (folded, map) = fold_with_map("  Işık   Şeker ");
        assert_eq!(folded, "isik seker");
        assert_eq!(map, vec![2, 3, 4, 5, 6, 9, 10, 11, 12, 13]);
        assert_eq!(map.len(), folded.len());
    }

    #[test]
    fn map_skips_dropped_combining_marks() {
        let (folded, map) = fold_with_map("e\u{0301}x");
        assert_eq!(folded, "ex");
        assert_eq!(map, vec![0, 2]);
    }

    #[test]
    fn map_covers_every_byte_of_multibyte_output() {
        let (folded, map) = fold_with_map("ẞ");
        assert_eq!(folded, "ß");
        assert_eq!(map, vec![0, 0]);
        assert_eq!(map.len(), folded.len());
    }
}
