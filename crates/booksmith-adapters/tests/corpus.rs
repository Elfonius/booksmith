//! Readability of the synthetic corpus files (Node generators) by the real parsers.
//!
//! Reads the outputs of `scripts/corpus/generate-cbr.mjs` and `generate-docx.mjs` from the `BS_FORMAT_CORPUS`
//! directory; if the variable is unset the test passes silently (no corpus is generated in CI). Usage:
//! `node scripts/corpus/generate-cbr.mjs --out D; node scripts/corpus/generate-docx.mjs --out D;`
//! `BS_FORMAT_CORPUS=D cargo test -p booksmith-adapters --test corpus`.

use std::path::PathBuf;

use booksmith_adapters::AdapterError;
use booksmith_adapters::comic::ComicSource;
use booksmith_adapters::text::TextSource;

fn corpus() -> Option<PathBuf> {
    std::env::var_os("BS_FORMAT_CORPUS").map(PathBuf::from)
}

#[test]
fn generated_cbr_files_open_or_fail_with_the_expected_code() {
    let Some(dir) = corpus() else { return };
    let names = |source: &ComicSource| -> Vec<String> {
        (0..source.page_count())
            .map(|page| source.page_name(page).expect("name").to_owned())
            .collect()
    };

    let twelve = ComicSource::open(&dir.join("synthetic-cbr-12p.cbr")).expect("12p");
    assert!(matches!(twelve, ComicSource::Cbr(_)));
    assert_eq!(twelve.page_count(), 12);
    for page in 0..12 {
        assert_eq!(twelve.read_page(page).expect("page").mime, "image/png");
    }

    let nested = ComicSource::open(&dir.join("synthetic-cbr-rar4-nested.cbr")).expect("nested");
    assert_eq!(
        names(&nested),
        [
            "Chapter 2/page1.png",
            "Chapter 2/page2.png",
            "Chapter 2/page10.png",
            "Chapter 10/page2.png",
            "Chapter 10/page10.png",
            "cover.png"
        ]
    );
    assert_eq!(nested.skipped_unsafe_entries(), 1);
    assert_eq!(
        nested.metadata().title.as_deref(),
        Some("Kızıl Haritacı #2")
    );
    assert_eq!(nested.metadata().author.as_deref(), Some("S. Dumas"));

    let zip = ComicSource::open(&dir.join("synthetic-cbr-actually-zip.cbr")).expect("zip");
    assert!(matches!(zip, ComicSource::Cbz(_)));
    assert_eq!(zip.page_count(), 4);

    for (file, code) in [
        ("synthetic-cbr-empty.cbr", "no-pages"),
        ("synthetic-cbr-encrypted.cbr", "encrypted-archive"),
        ("synthetic-cbr-volume.cbr", "multivolume-archive"),
        ("synthetic-cbr-corrupt.cbr", "invalid-archive"),
    ] {
        let error: AdapterError = ComicSource::open(&dir.join(file)).expect_err(file);
        assert_eq!(error.code(), code, "{file}");
    }
}

#[test]
fn generated_docx_files_open_or_fail_with_the_expected_code() {
    let Some(dir) = corpus() else { return };

    let tr = TextSource::open(&dir.join("synthetic-docx-tr.docx")).expect("docx tr");
    assert_eq!(
        tr.font_name(),
        Some("Georgia"),
        "docDefaults yazı tipi adı (ADR-054)"
    );
    assert!(tr.is_markdown() && tr.is_docx());
    assert!(tr.page_count() >= 4, "çok sayfalı: {}", tr.page_count());
    assert_eq!(tr.title(), Some("Kızıl Haritacı"));
    let all: String = (0..tr.page_count())
        .map(|page| tr.page(page).expect("page"))
        .collect::<Vec<_>>()
        .join("\n");
    for needle in [
        "**kalın başlangıç**",
        "*italik vurgu*",
        "- Birinci madde",
        "1. Önce harita",
        "Işıl | İzmir | 1999",
        "![Kırmızı bir harita](x)",
        "\\[1\\] Dipnot",
        "dar sokaklarında",
    ] {
        assert!(all.contains(needle), "{needle}");
    }
    assert!(tr.headings().len() >= 5);

    let hostile = TextSource::open(&dir.join("synthetic-docx-hostile.docx")).expect("hostile");
    let text = (0..hostile.page_count())
        .map(|page| hostile.page(page).expect("page"))
        .collect::<String>();
    assert!(text.contains("dış bağlantı metni ve alan sonucu"));
    assert!(text.contains("&b; &x; son"), "{text}");
    for secret in [
        "evil", "gizli", "GIZLI", "script", "MAKRO", "OLE", "ALTCHUNK", "AAAA",
    ] {
        assert!(!text.contains(secret), "{secret}");
    }

    for (file, code) in [
        ("synthetic-docx-corrupt.docx", "invalid-document"),
        ("synthetic-docx-encrypted.docx", "encrypted-document"),
        ("synthetic-docx-empty.docx", "empty-text"),
    ] {
        let error = TextSource::open(&dir.join(file)).expect_err(file);
        assert_eq!(error.code(), code, "{file}");
    }
}
