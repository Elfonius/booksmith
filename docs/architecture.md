# BookSmith architecture overview

This page describes how BookSmith 0.1.0 is put together. It names modules rather than line numbers, so it stays accurate as the code moves. For the threat model see [`security.md`](security.md); for individual decisions see the records in [`adr/`](adr/).

## 1. Layers

BookSmith is a Tauri 2 desktop app: a Rust backend, a WebView front end written in React 19 and TypeScript, and a local SQLite database.

| Layer | Location | Responsibility |
|---|---|---|
| `booksmith-core` | `crates/booksmith-core` | Domain types, locators, the Turkish-aware `fold()` used for search and sorting, the export schema, path-safety rules (`pathguard`) and the reading-memory model. No UI, file system or SQL. |
| `booksmith-store` | `crates/booksmith-store` | SQLite schema, forward-only migrations, queries, FTS5 indexes, backups and restore. Library files are never touched; the store writes only its own database. |
| `booksmith-adapters` | `crates/booksmith-adapters` | Opening book files read-only: CBZ and CBR (comics), TXT/Markdown, DOCX (converted to Markdown-like pages) and a safe read-only ZIP reader. |
| `booksmith-import` | `crates/booksmith-import` | Folder scanning, hashing, duplicate and moved-file detection, metadata extraction and covers. |
| `booksmith-ai` | `crates/booksmith-ai` | The Apprentice's single network gate: the only crate that contains an HTTP client and the API-key store. While the Apprentice is disabled no client is built. |
| `src-tauri` | `src-tauri` | The Tauri shell: window, IPC commands, the `bsasset` protocol, file pickers and drag-and-drop, single-instance handling, diagnostics. |
| `src` | `src` | The React interface: screens, the reader shell and one reader engine per format under `src/readers/`, i18n and themes. |

The React code holds no business rules. Anything that must persist or be validated is a Rust command with a test; the front end calls it through the adapter in `src/ipc/`.

## 2. Reading a book

The reader contract has two sides:

- Rust recognises and serves the file: metadata, cover and a byte stream. PDF and EPUB bytes are served over the `bsasset` protocol; comics, text and DOCX are turned into images or pages on request by the adapters.
- A TypeScript `ReaderEngine` in `src/readers/<format>/` renders the content and produces and consumes positions (locators). There are engines for PDF (PDF.js, vendored under `public/pdfjs/`), EPUB, comics and text.

The shared reader shell (toolbar, side panel, progress, highlights) talks only to the `ReaderEngine` interface, so every format gets the same notes, bookmarks and resume behaviour. Selecting text produces a locator in the engine; validating it, storing it and repairing anchors are decided in Rust. Anchor repair never deletes, merges or silently moves a note: a note whose passage can no longer be found stays visible as an orphan.

EPUB content is treated as untrusted HTML and CSS: scripts do not run, external resources are blocked, and book styles are sanitised and scoped (`src/readers/epub/`).

## 3. IPC

The front end reaches Rust only through `src/ipc/`:

- `contract.ts` holds the hand-written table of command names, arguments and results (`CallMap`) and the event names.
- Argument and result types are generated from Rust `serde` types by `ts-rs` into `src/ipc/generated/`. CI regenerates them and fails on any difference from the committed files.
- Two implementations share the same types: a Tauri adapter for the desktop app, and a mock adapter used by `pnpm dev` in a plain browser and by the unit tests.
- A test (`ipc_command_names_match_call_map` in `src/ipc/contract.test.ts`) checks that the table and the commands registered in the shell match.

Commands do not accept raw file paths from the renderer. File-system access goes through single-use grants created by Rust-side pickers (see [`security.md`](security.md), section 6).

## 4. Storage

All state is in one SQLite database in `%APPDATA%\BookSmith` (on macOS and Linux, the Tauri app-data directory). The connection uses WAL, `foreign_keys=ON`, a busy timeout and `synchronous=FULL` for notes and progress. The schema version lives in `PRAGMA user_version`; migrations run forward only and take a `VACUUM INTO` backup first.

Main tables: `books`, `reading_progress`, `annotations` (with the `annotations_fts` full-text index), `shelves` and `book_shelves`, `library_roots`, `reading_sessions`, `settings`, `book_preferences`, the Apprentice's `ai_*` tables and the reading-memory `mem_*` tables (with `mem_pages_fts`). Search text is folded with the same `fold()` as queries, so Turkish `İ`/`I` and `ı`/`i` match as users expect.

Notes and progress are written in a single transaction; exports are written to a temporary file and renamed into place. JSON export (schema v2) is covered by a round-trip test; Markdown export is meant for tools such as Obsidian.

## 5. Shell and security boundaries

- Only the app's own data folders are written to, plus export targets the user picks in a save dialog.
- The `bsasset` protocol accepts a book id, never a path, and serves limited byte ranges with a CORS policy restricted to the app origin.
- A strict Content Security Policy applies to the main window; the PDF.js worker is started from a `blob:` module under the same policy.
- On Windows, a second launch hands its command-line file to the running instance through a named pipe that verifies the sender, and then exits.
- There is no network access by default. The one exception, the optional Apprentice, lives entirely in `booksmith-ai`, is off until enabled, and keeps its key in the operating system's credential store.

## 6. Interface

The sidebar has four areas: Library, Room, Notebook (Defter) and Settings. Visual tokens (colours, sizes, fonts, durations) are CSS variables prefixed `--bs-`; components use no hard-coded colours or pixel sizes. The Smithy pixel-art identity (day and night) and the Minimal theme (light and dark) are first-class, as are English and Turkish: user-facing strings come from `src/i18n/`, and a lint rule forbids embedded text. The design record, identity assets and interactive prototype are described in [`design/system.md`](design/system.md).

## 7. Quality checks

| Purpose | Command |
|---|---|
| Lint, format check, art-sync check, typecheck, unit tests, build | `pnpm verify` |
| Script tests | `pnpm test:scripts` |
| Rust tests, lint, format | `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check` |
| Real-app smoke run (Windows, builds the exe) | `pnpm smoke:real` |
| Dependency audit | `pnpm audit --audit-level=high` |

What CI runs on every push and pull request is defined in [`ci.yml`](../.github/workflows/ci.yml); release packages are built by [`release.yml`](../.github/workflows/release.yml).

## 8. Not implemented in 0.1.0

- Automatic updates and code signing (the installers are unsigned).
- A WebView2 version warning and a `booksmith://` deep-link handler.
- Importing theme packs (themes are built in).
- The security tests that [`security.md`](security.md) lists as missing.
