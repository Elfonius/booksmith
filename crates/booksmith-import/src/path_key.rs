//! `path_key`: a normalized Windows path used as identity.
//!
//! The rules:
//! 1. The `\\?\` prefix (and the equivalent `\\.\`) is dropped; `\\?\UNC\server\share`
//!    becomes `\\server\share` (two spellings of the same path must yield a single key).
//! 2. `/` separators become `\`.
//! 3. `.` and `..` components are resolved as pure text **without touching the file
//!    system**; the root cannot be escaped (`C:\..\x` -> `C:\x`).
//! 4. Last, a **character-by-character simple uppercase** is applied
//!    ([`str::to_ascii_uppercase`]: only ASCII `a-z` -> `A-Z`).
//!
//! Unicode lowercase/uppercase mapping is deliberately NOT used: lowercasing `İ`
//! expands it into two code points (`i` + U+0307) and the same file would produce two
//! different keys. So non-ASCII characters such as `İ`/`ı` stay
//! as they are, while `i` becomes `I`.
//!
//! It is pure text: no I/O, no `Path`/`OsStr` conversion. Even if the input is
//! untrusted only a string is processed; `register_file` calls this function
//! after the file-exists check.

/// Converts a path to an identity key.
///
/// - Windows: `\\?\` / `\\.\` dropped, `/` -> `\`, `.`/`..` resolved, ASCII uppercase.
/// - macOS: `/` kept, `.`/`..` resolved, ASCII uppercase (APFS is case-insensitive by default).
/// - Linux: `/` kept, `.`/`..` resolved, stays **case-sensitive**.
pub fn path_key(path: &str) -> String {
    #[cfg(windows)]
    {
        path_key_windows(path)
    }
    #[cfg(not(windows))]
    {
        path_key_posix(path, cfg!(target_os = "macos"))
    }
}

/// Windows identity key.
pub fn path_key_windows(path: &str) -> String {
    let slashes = path.replace('/', "\\");
    let stripped = strip_verbatim(&slashes);
    let (root, rest) = split_root(&stripped);
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => match parts.last() {
                // The root cannot be escaped; in a relative path a leading `..` is kept.
                Some(&last) if last != ".." => {
                    parts.pop();
                }
                _ => {
                    if root.is_empty() {
                        parts.push("..");
                    }
                }
            },
            other => parts.push(other),
        }
    }

    let mut out = root;
    if !parts.is_empty() {
        if !out.is_empty() && !out.ends_with('\\') {
            out.push('\\');
        }
        out.push_str(&parts.join("\\"));
    }
    // Character-by-character simple uppercase; no Unicode mapping.
    out.to_ascii_uppercase()
}

/// POSIX identity key (macOS and Linux): keeps the `/` separator, resolves `.`/`..` components
/// lexically; if `case_insensitive`, converts to ASCII uppercase.
#[cfg(any(not(windows), test))]
pub fn path_key_posix(path: &str, case_insensitive: bool) -> String {
    let (root, rest) = match path.strip_prefix('/') {
        Some(rest) => ("/", rest),
        None => ("", path),
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => match parts.last() {
                Some(&last) if last != ".." => {
                    parts.pop();
                }
                _ => {
                    if root.is_empty() {
                        parts.push("..");
                    }
                }
            },
            other => parts.push(other),
        }
    }
    let mut out = String::from(root);
    out.push_str(&parts.join("/"));
    if case_insensitive {
        out.to_ascii_uppercase()
    } else {
        out
    }
}

/// Drops the `\\?\` / `\\.\` prefix; if it continues with `UNC\`, converts to a `\\` root.
/// The prefix comparison is ASCII case-insensitive (Windows prefixes).
fn strip_verbatim(s: &str) -> String {
    for prefix in [r"\\?\", r"\\.\"] {
        if let Some(head) = s.get(..4)
            && head.eq_ignore_ascii_case(prefix)
        {
            let rest = &s[4..];
            if let Some(head) = rest.get(..4)
                && head.eq_ignore_ascii_case(r"UNC\")
            {
                return format!(r"\\{}", &rest[4..]);
            }
            return rest.to_owned();
        }
    }
    s.to_owned()
}

/// Splits the root (drive `C:`, UNC `\\server\share`, root `\`) from the remaining components.
fn split_root(s: &str) -> (String, &str) {
    if let Some(rest) = s.strip_prefix(r"\\") {
        let mut components = rest.splitn(3, '\\');
        let server = components.next().unwrap_or("");
        let root = match components.next() {
            Some(share) => format!(r"\\{server}\{share}"),
            None => format!(r"\\{server}"),
        };
        return (root, components.next().unwrap_or(""));
    }
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        // `C:` alone / `C:\...` is absolute; `C:foo` is drive-relative and is
        // NOT the same as `C:\foo`: the root is not split, it stays as is.
        if bytes.len() == 2 {
            return ("C:".to_owned(), "");
        }
        if bytes[2] == b'\\' {
            return (s[..2].to_owned(), &s[3..]);
        }
        // `C:foo` is drive-relative: the root is not split and it is not confused with `C:\foo`.
        return (String::new(), s);
    }
    if let Some(rest) = s.strip_prefix('\\') {
        return (r"\".to_owned(), rest);
    }
    (String::new(), s)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The prefix, separator, `..`, ASCII uppercase and Turkish-trap table.
    #[test]
    fn normalization_table_matches_the_spec() {
        let cases: &[(&str, &str)] = &[
            // The verbatim prefix is dropped; ASCII uppercase (Kitap -> KITAP).
            (r"\\?\C:\Kitap\A.pdf", r"C:\KITAP\A.PDF"),
            (r"\\.\D:\a\b.PDF", r"D:\A\B.PDF"),
            (r"\\?\c:\a.pdf", r"C:\A.PDF"),
            // Separators.
            ("c:/kitap/a.pdf", r"C:\KITAP\A.PDF"),
            ("C:\\a//b.pdf", r"C:\A\B.PDF"),
            // `.` / `..` are resolved as pure text; the root cannot be escaped.
            (r"C:\a\.\b.pdf", r"C:\A\B.PDF"),
            (r"C:\a\..\c.pdf", r"C:\C.PDF"),
            (r"C:\..\x.pdf", r"C:\X.PDF"),
            (r"C:\a\..\..\b.pdf", r"C:\B.PDF"),
            (r"a\..\b.pdf", "B.PDF"),
            (r"..\a.pdf", r"..\A.PDF"),
            (r"a\..\..\b.pdf", r"..\B.PDF"),
            // Empty and repeated separators.
            (r"C:\a\\b.pdf", r"C:\A\B.PDF"),
            (r"C:\a\b.pdf\", r"C:\A\B.PDF"),
            // UNC: two spellings give the same key.
            (r"\\?\UNC\Sunucu\Pay\a.pdf", r"\\SUNUCU\PAY\A.PDF"),
            (r"\\sunucu\pay\a.pdf", r"\\SUNUCU\PAY\A.PDF"),
            (r"//Sunucu/Pay/a.pdf", r"\\SUNUCU\PAY\A.PDF"),
            // Root boundaries: drive root, UNC share root, root-relative path.
            ("c:/", "C:"),
            (r"C:\", "C:"),
            (r"\\?\C:", "C:"),
            (r"\foo\bar.pdf", r"\FOO\BAR.PDF"),
            (r"\\sunucu", r"\\SUNUCU"),
            (r"\\?\UNC\sunucu", r"\\SUNUCU"),
            (r"\\?\UNC\sunucu\pay", r"\\SUNUCU\PAY"),
            // The prefix is case-insensitive; a leading `..` pair is kept.
            (r"\\?\unc\Sunucu\Pay\a.pdf", r"\\SUNUCU\PAY\A.PDF"),
            (r"..\..\a.pdf", r"..\..\A.PDF"),
            // A drive-relative path does not count as absolute.
            ("C:foo", "C:FOO"),
            (r"C:\foo", r"C:\FOO"),
            // Non-ASCII characters stay as they are (no Unicode uppercase).
            (r"C:\İstanbul\ı.pdf", r"C:\İSTANBUL\ı.PDF"),
            ("istanbul", "ISTANBUL"),
            ("İstanbul", "İSTANBUL"),
        ];
        for (input, expected) in cases {
            assert_eq!(path_key_windows(input), *expected, "girdi: {input}");
            #[cfg(windows)]
            assert_eq!(path_key(input), *expected, "girdi: {input}");
        }
    }

    #[test]
    fn posix_normalization_respects_case_sensitivity() {
        assert_eq!(
            path_key_posix("/home/user/Kitap/../A.pdf", false),
            "/home/user/A.pdf"
        );
        assert_ne!(
            path_key_posix("/home/user/Book.pdf", false),
            path_key_posix("/home/user/book.pdf", false),
            "Linux case-sensitive"
        );
        assert_eq!(
            path_key_posix("/Users/Ada/Book.pdf", true),
            "/USERS/ADA/BOOK.PDF"
        );
        assert_eq!(path_key_posix("/../../x.pdf", false), "/x.pdf");
        assert_eq!(path_key_posix("/", false), "/");
        #[cfg(target_os = "linux")]
        assert_ne!(
            path_key("/home/user/Book.pdf"),
            path_key("/home/user/book.pdf")
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            path_key("/Users/Ada/Book.pdf"),
            path_key("/users/ada/book.pdf")
        );
    }

    #[test]
    fn turkish_i_is_not_unicode_lowercased() {
        // `İ` is kept; `i` becomes `I` as ASCII. If Unicode lowercase were used,
        // `İ` would expand into two code points and this equality would break.
        assert_eq!(path_key_windows("İstanbul"), "İSTANBUL");
        assert_eq!(path_key_windows("istanbul"), "ISTANBUL");
        assert_ne!(path_key_windows("İstanbul"), path_key_windows("istanbul"));
        assert_eq!(path_key_windows("ıI"), "ıI".to_ascii_uppercase());
    }

    #[test]
    fn path_key_is_idempotent() {
        for input in [
            r"\\?\C:\Kitap\A.pdf",
            "c:/kitap/../kitap/a.pdf",
            r"\\sunucu\pay\a.pdf",
            r"C:\İstanbul\ı.pdf",
        ] {
            let once = path_key_windows(input);
            assert_eq!(path_key_windows(&once), once, "girdi: {input}");
        }
    }

    #[test]
    fn empty_and_verbatim_only_inputs_are_empty() {
        assert_eq!(path_key_windows(""), "");
        assert_eq!(path_key_windows(r"\\?\"), "");
        assert_eq!(path_key_windows(r"\\?\."), "");
        assert_eq!(path_key(""), "");
    }
}
