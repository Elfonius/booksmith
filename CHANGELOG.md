# Changelog

All notable changes to BookSmith are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/) (0.x means the app is still changing quickly).

## [Unreleased]

Nothing yet.

## [0.1.4] - 2026-12-02

### Fixed

- EPUB 3 books whose package file closes `<meta>` elements explicitly (for example all Standard Ebooks titles) failed to open with an invalid-archive error.

## [0.1.3] - 2026-11-29

### Added

- Hardware acceleration setting (Settings, Appearance).
- A one-time offer to turn hardware acceleration off after an unclean exit while reading a comic.
- "Copy diagnostics" in Settings, About (local only, no paths or titles).

### Fixed

- Large comic archives (CBR) could freeze the app and use excessive memory when resuming from the Reading screen: page decoding is now serialized and cached within a memory budget, and pages are decoded at display size.

## [0.1.2] - 2026-11-29

### Added

- 32 new pixel-art cover designs: 16 for articles (TXT/MD), 8 for comics, 8 for books, so covers repeat far less often.

## [0.1.1] - 2026-11-28

### Added

- On-demand side drawer in the Smithy library with an **Also reading** list of up to three other in-progress books.

### Fixed

- Removed the doubled sleeping cat in the winter smithy scene by rendering from a cat-less base plate.
- Backed the built-in **Books**, **Comics**, and **Articles** tabs with real system shelves that accept manually added books alongside format matches.
- Fixed empty-state copy so empty shelves and non-search filters no longer show the search spelling hint.
- Scaled shelf pixel art in whole device pixels on large windows to preserve laptop density.
- Made arrow-key scrolling in the reader slightly faster and smoother on held keys.

## [0.1.0] - 2026-11-27

First public preview (early preview). Expect rough edges; the builds are unsigned and there is no auto-update.

### Reading

- One local library for **PDF, EPUB, CBZ, CBR, TXT, Markdown and DOCX** (comic archives open without conversion; DOCX is converted to safe text and read like Markdown, with images shown as placeholders).
- Reading position is saved continuously and restored after a crash or forced close.
- PDF: paged, double-page and continuous modes, text selection, in-book search with Turkish-aware folding (`isik` finds "ışık"), region notes for scanned pages.
- EPUB: paged and scrolling reflow, with untrusted content sandboxed (no scripts, no external resources).
- Comics: right-to-left, double-page and long-strip reading.

### Highlights, notes and the Notebook (Defter)

- Highlights in meaning-based colors, notes attached to a passage or a region, bookmarks and collections.
- The Notebook gathers highlights and notes across books; JSON and Markdown export (Obsidian-ready) with a tested JSON round trip.
- Anchor repair never deletes or silently moves a note; orphaned notes stay visible.

### The Room (Oda)

- Optional reading ambience (hearth and workshop sounds) and a focus timer, both off until you turn them on. No streaks and no guilt counters.

### Apprentice (Çırak), optional AI

- Off by default. You bring your own provider and key; the key is kept in the operating system's credential store.
- Answers are labeled by source: your reading memory, the model's own view, or background knowledge. It stays spoiler-aware.
- Nothing is sent anywhere unless you enable it.

### Appearance and languages

- Themes: **Smithy** (warm pixel-art workshop, day and night) and **Minimal** (light and dark), plus per-book reading themes.
- English (default) and Turkish are both first-class.
- The toolbar quietly hides while you read.

### Privacy and safety

- Local-first: no account, no cloud, no telemetry, and no network requests by default.
- Library files are opened read-only; the app writes only to its own data folders and to export targets you choose.

### Platforms

- Windows 11 (primary), macOS and Linux. Builds are **unsigned**: Windows SmartScreen and macOS Gatekeeper will warn. Tagged releases are built by the release workflow (NSIS installer, DMG, .deb and AppImage) and attached to a draft GitHub Release with SHA-256 checksums. The macOS and Linux packages have not been tested by hand.

### Known limitations

- Early preview: some screens and flows have only been exercised on Windows 11. macOS and Linux builds are less tested.
- No auto-update; install newer builds manually.
- License: Business Source License 1.1 (source-available); each version becomes Apache-2.0 on its change date. See `LICENSE`.

[Unreleased]: https://github.com/Elfonius/booksmith/compare/v0.1.4...HEAD
[0.1.4]: https://github.com/Elfonius/booksmith/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/Elfonius/booksmith/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Elfonius/booksmith/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Elfonius/booksmith/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Elfonius/booksmith/releases/tag/v0.1.0
