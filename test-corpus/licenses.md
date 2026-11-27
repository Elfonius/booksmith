# Public-domain corpus license records

This table mirrors `test-corpus/manifests/public.json`. The files are not in git (`test-corpus/public/pdf/`); regenerate them with `node scripts/corpus/fetch-public.mjs` (sha256 and size are verified). A license that is not stated explicitly on the source page is not recorded.

| id | source URL | license | license evidence | download date | sha256 | size (bytes) |
|---|---|---|---|---|---|---|
| pd-text-chinawhoswho-1922 | https://archive.org/download/chinawhoswho1922/chinawhoswho1922.pdf (page: https://archive.org/details/chinawhoswho1922) | Public Domain | the page shows "Public Domain Mark 1.0" (http://creativecommons.org/publicdomain/mark/1.0/); the metadata `licenseurl` matches | 2026-10-27 | 037455352164d7f7f2af2e35e9562086bb74969aab12d0b0d1a86f2583f80f65 | 31135783 |
| pd-scan-greek-roman-biography-vol1 | https://archive.org/download/DictionaryOfGreekAndRomanBiographyAndMythology/Dictionary%20of%20Greek%20and%20Roman%20Biography%20and%20Mythology%20-%20Vol%201.pdf (page: https://archive.org/details/DictionaryOfGreekAndRomanBiographyAndMythology) | Public Domain | the page shows "Public Domain Mark 1.0" (http://creativecommons.org/publicdomain/mark/1.0/); the metadata `licenseurl` matches | 2026-10-27 | 5b40409f027020225f85dc6d8355bb6957786de5bea22a576cbc5b54156a1772 | 199379830 |
| pd-encrypted-pdfjs-issue3371 | https://raw.githubusercontent.com/mozilla/pdf.js/8e62d2475645a9a625b3e98964fc241d3f9c144f/test/pdfs/issue3371.pdf | Apache-2.0 | repository LICENSE (commit 8e62d24…): "Apache License / Version 2.0, January 2004", https://raw.githubusercontent.com/mozilla/pdf.js/8e62d2475645a9a625b3e98964fc241d3f9c144f/LICENSE . Note: the file's own origin was not verified separately | 2026-10-27 | 0c3fb45d9b61ea762b4b3298c8c47e5375e83d151d356d87d740bcb85d953473 | 12323 |

## Not included

- Large scanned book: no further candidate in the 150-300 MB range was searched for; the 199 MB file above is sufficient.
- Turkish-language book: no clearly public-domain Turkish book with verifiable publication rights was found, so the corpus has no Turkish public-domain entry. Turkish text handling is covered by the synthetic PDFs instead.
