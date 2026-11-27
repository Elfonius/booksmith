# ADR-011: Shell, typed IPC and the `bsasset` protocol

**Status:** Proposed

## Context

The application shell is built on Tauri 2 + WebView2. The load-bearing risks (startup time, typed IPC, local SQLite, large-file serving, "Open with") were measured with a throw-away test harness (not part of this repository). IPC types must be generated from a single source (Rust `serde` types); there were two candidates: `tauri-specta` and `ts-rs`.

## Decision

IPC types are generated from Rust `serde` types with **`ts-rs` 12.0.1** (stable, MIT); command and event calls go through a small, hand-written, typed `call<K>()` / `on<K>()` adapter in `src/ipc/` (a command-name → argument/return-type table); `tauri-specta` is not used until a stable 2.0 is released. The custom protocol `bsasset` (`http://bsasset.localhost/book/<book_id>`) serves only registered identifiers, accepts no paths, is limited to GET/HEAD/OPTIONS, sets CORS `Allow-Origin` only to `http://tauri.localhost` (plus the Vite origin in debug builds only, never `*`), allows a single range, clamps the end, answers 416 when start >= size, caps responses at 16 MB, answers 416 to an unranged GET on files > 16 MB, and uses HEAD for the size; reading happens on a separate thread. For "Open with", Tauri's built-in `fileAssociations` registration is not used; instead an additive registration (`.pdf\OpenWithProgids` + `Applications\…`) is written through NSIS `installerHooks`.

## Alternatives

- **`tauri-specta` 2.0.0-rc.26:** also generates the command wrappers (command-name/argument drift becomes a compile error) — a real advantage. It was tried and worked, but it is only an RC; it needs exact version equality with `specta` (`=2.0.0-rc.26`; the next RC breaks resolution), commands cannot be `pub` at the library root, and the generated runtime contains `any` (which conflicts with the project's rule against `any` and would require exempting a generated file). Not chosen. It will be reconsidered at stable 2.0; the migration cost is low (the types are already `specta`-like `serde` types).
- **Hand-written TypeScript types:** not a single source, drift risk; rejected.
- **Built-in Tauri file association:** it overrides the `.pdf` default ProgId, does not write an "Open with" registration, and leaves two leftovers on silent uninstall (measured); rejected. It was re-evaluated later with the same conclusion, and the additive NSIS hook was extended to seven extensions.
- **Serving the full body for unranged GET:** reads a 200 MB file fully into memory; rejected (see Consequences).

## Consequences

Positive: types are generated during `cargo test` and there are 0 `any` in TypeScript; the protocol rules were verified with 28 Rust tests plus a live WebView test; on a 200 MB file, 5 runs returned 206 with first byte in 5.2–65 ms (the first run 65 ms, the rest <= 5.8 ms); SQLite (WAL, FK, FTS5, migration) search over 10,000 rows takes <= 6.6 ms in Rust (JS round-trip median <= 11.6 ms); uninstall leaves 0 registry differences.

Negative / follow-up:
1. `ts-rs` does not generate command names/arguments; the `Commands` table is maintained by hand. A test that checks the Rust command list against the table should be added.
2. **PDF.js's first request is an unranged GET** (`pdfjs-dist` 6.4.299); the Tauri protocol body does not stream. `url:` mode works only for files <= 16 MB; for larger files `PDFDataRangeTransport` (length from HEAD, data from `Range`) must be used. This is exercised in [ADR-003](ADR-003-pdf-engine.md).
3. **The warm-start target was missed:** empty shell warm p95 1.74 s, median 1.19 s (target < 1 s); cold p95 1.87 s (target < 2.5 s, passed). The interpretation of the target (median or p95) and the improvement (starting with the window hidden, WebView2 pre-launch) remain to be decided. A true cold measurement after a reboot was not taken.
4. **The WebView2 runtime makes outbound connections independent of application code** (OS connection list: Microsoft and DoH addresses on :443); CDP does not show this; common Chromium flags did not block it. See [ADR-012](ADR-012-security-model.md) and [`docs/security.md`](../security.md).
5. The WebView2 data directory by default writes to `%LOCALAPPDATA%\<identifier>`; it should be moved under `BookSmith` with `data_directory` (not tried).
6. An optional checkbox in the installer is not possible with a hook; a custom template is needed (inferred from reading the template; not tried).
7. Two lifecycle details: path validation must happen after the single-instance check; silent uninstall does not remove the template's vendor/product key, so the hook deletes it manually.

Cost of reversal is low: the IPC adapter is in a single directory; moving to `tauri-specta` touches only `src/ipc/` and the Rust derive attributes.

## Evidence

- Measured with a throw-away test harness (not part of this repository; criterion table, raw JSON, registry before/after, `cargo test` and clippy output, the `tauri-specta` trial; none of it is published). The numbers above are the measured results.

## Date

2026-10-27
