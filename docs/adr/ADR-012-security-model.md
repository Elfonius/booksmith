# ADR-012: Security model

- **Status:** Accepted for the CSP (a) and the export/path rules (d); Proposed for the PDF.js worker CSP (b) and the WebView2 network flags (c), which are measured but not yet verified in the product; implementation verification is pending.

> Threats and test names are tabulated in [`docs/security.md`](../security.md). This ADR holds the decisions that are not recorded elsewhere.

## Context

BookSmith continuously processes untrusted files (PDF, EPUB, archives, theme packs, import JSON) and operating-system inputs (command-line paths, `booksmith://`); render code inside WebView2 is assumed to be compromisable. The following were left open: (a) the directive-level content of the CSP, (b) the allowed PDF external-link schemes, (c) the WebView2 version check, (d) the limit of data-directory protection, (e) the accepted residual risks.

## Decision

1. **CSP directives (application WebView):** `default-src 'self'`; `script-src 'self'` (no `'unsafe-eval'`, no script `'unsafe-inline'`); `object-src 'none'`; **`base-uri 'none'`**; **`frame-ancestors 'none'`**; **`form-action 'none'`**; `connect-src` only the IPC and `bsasset` origin; `worker-src 'self'` (`'self'` is the application origin `http://tauri.localhost`; since `bsasset` is a different origin, see the `worker-src` value under (b) if (b) is accepted). `'wasm-unsafe-eval'` is added only if the PDF engine measurement shows it is required (see [ADR-003](ADR-003-pdf-engine.md)). Rationale: `base-uri` prevents `<base>` from redirecting relative URLs to an attacker origin; `form-action` prevents data leaking through form submission; `frame-ancestors` prevents the app from being framed. The EPUB iframe uses a narrower set with `default-src 'none'` / `script-src 'none'`, and its sandbox does not include `allow-top-navigation`.
2. **PDF.js version floor:** `pdfjs-dist` >= 6.2.108, exact version pinned, `pnpm audit --audit-level=high` as a CI gate. The defence does not rest on one layer: version floor + CSP + `enableScripting: false` + `isEvalSupported: false` together. `isEvalSupported: false` alone is not considered sufficient (CVE-2026-16633 is independent of settings).
3. **PDF external links:** only an `http:`/`https:` allowlist; other schemes are rejected; even an allowed link opens only after user confirmation and through Rust.
4. **WebView2 version check:** at startup the runtime version is read and a non-blocking warning is shown below a minimum; the minimum value is written from a measurement at implementation time (no number is invented now).
5. **Data-directory boundary:** the protection is Windows's user-profile ACL; BookSmith does not extend it. Reads by other processes in the same account and the unencrypted storage of note text are out of scope and a known limit; an encrypted DB is not targeted.
6. **Theme fonts:** only relative `woff2` files inside the pack; parsing validation is mandatory; remote font URLs are rejected.
7. **Process:** every security row comes with a test name; a new untrusted input type is not written without adding a row to `docs/security.md`.

### Additions after the PDF engine and WebView2 network measurements

The following items (a)–(d) add to 1–7 and do not change them. (b) and (c) are proposed decisions; implementation verification is still pending.

- **(a) CSP finalised.** The document CSP of the application WebView is the set in item 1; no `'unsafe-eval'` and no `'unsafe-inline'`. The measured document header contains 8 `sha256` script digests added by Tauri; no inline script is used. `'wasm-unsafe-eval'` was **not added**: on the main thread, strict + `useWasm:false`, strict + `useWasm:true` and the `wasm` variant all gave 0 violations, and a 323-page document rendered with the same content digest in all three. Conditional: if a CSP is applied to the worker and `useWasm:true` is used, the worker CSP may need `'wasm-unsafe-eval'`; a probe at implementation time verifies it.
- **(b) The PDF.js worker is outside the document CSP (measured).** `new Function` ran in the worker (value 7) and `WebAssembly.compile` succeeded. A `no-cors` fetch from the worker to a local address outside `connect-src` resolved (opaque response); the same fetch was blocked on the main thread. So the document CSP is not applied to the worker. **Decision (proposed):** the worker script is served from the custom protocol with its own `Content-Security-Policy` header: `default-src 'none'; script-src 'self'; connect-src` only the `bsasset` origin. Caveat: it has not been verified that the PDF.js worker itself fetches its cmap, font and wasm assets; if it does, `'self'` is added to `connect-src`, otherwise PDF loading may break. **`worker-src` consistency:** when the worker script is loaded from the `bsasset` origin (`http://bsasset.localhost`), `worker-src 'self'` in the document CSP does not cover it; if (b) is applied, `worker-src` must be `'self' http://bsasset.localhost`. The value used in the test harness (`worker-src 'self'`) covers only Blob/app origin. The Blob fallback needs `worker-src blob:`. In either case the value is written in one place in the configuration and verified with a probe. Fallback candidate: a Blob-URL worker (`worker-src blob:`; inherits the document CSP). Both were tried only in a Chromium 153 reference (with the unprotected setup, eval and cross-origin fetch were open; with the other two they were blocked). In WebView2 the Blob worker was blocked by `worker-src 'self'`; the custom-protocol path was not tried in WebView2. **First acceptance test at implementation time:** a probe inside the worker proving that `eval`, wasm and cross-origin `fetch` are blocked. It should be green before a release.
- **(c) WebView2 OS-level outbound connections.** Measurement: the WebView2 runtime without flags connected to four targets within 90 s: an Edge configuration fetch (A), a component update (B), a Chromium DoH probe (C), and a Microsoft account/identity connection from the browser process (D; the target service could not be verified, it is related to OneAuth/WAM, medium confidence). **Decision (proposed):** the product WebView window starts with `additional_browser_args` (to be verified at implementation time) containing these two flags: `--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost"` and `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msOneAuthWAM`. Evidence: 0 external TCP connections in a 90-second OS connection list, for both a minimal and a wider flag set; in all 21 runs the window, IPC and PDF opening worked and CDP external requests stayed 0. What had no effect in the measurement is not adopted: `DnsOverHttps`, `--dns-over-https-mode=off`, `AsyncDns`, a dead proxy, telemetry features. The flags are Edge-specific names; the network measurement driver is re-run at every gate and every WebView2 major version; acceptance: 0 external connections. **Not closable:** the OS-level update service of the WebView2 runtime (`MicrosoftEdgeUpdate`) was not affected by these flags and was not measured. Text to tell the user: "BookSmith itself makes no network requests; Windows's WebView2 component may connect to Microsoft services." Any future network use by the application itself (for example an update check) is made from Rust rather than from the WebView, off by default and visible.
- **(d) Export and path safety.** In Markdown export, raw HTML is escaped; `https:` and `javascript:` link syntax is converted to plain text; the only link type is the `booksmith://` back-link. UNC (`\\server\…`, `\\?\UNC\…`) and device paths (`\\?\`, `\\.\`, GLOBALROOT, `\??\`) are rejected or require confirmation before any I/O.

## Alternatives

- **PDF.js with `'unsafe-eval'`:** rejected; the widest CSP relaxation.
- **Only `isEvalSupported: false`:** rejected; a version vulnerability (CVE-2026-16633) is not closed by a setting.
- **Deliberate script permission in EPUB (interactive EPUB):** rejected. The target sandbox is `allow-same-origin` only; `allow-top-navigation`, `allow-popups`, `allow-forms` and `allow-modals` are never present. If the EPUB engine required `allow-scripts`, the `allow-scripts` + `allow-same-origin` combination would stop the sandbox being a security boundary; in that case the only boundary would be the iframe CSP (`script-src 'none'`), which would be justified in the EPUB-engine ADR and proved with an `epub_script_never_runs` test.
- **CSS files in theme packs:** rejected; injection cannot be prevented.
- **A denylist for PDF external links:** rejected; Windows's range of schemes (`ms-*:`, `search-ms:`) is too wide to close, so an allowlist is safe.
- **DB encryption (SQLCipher):** rejected for now; key management is a cost that conflicts with the local-first, accountless model. To be revisited later.
- **Validation in TypeScript only:** rejected; the render process is assumed compromised.

## Consequences

- Every claim is tied to a test or a measurement (`docs/security.md`, 24 rows); tests are written in the relevant slice and run at that gate.
- The exact CSP string is finalised with the PDF engine decision; `'wasm-unsafe-eval'` is conditional.
- The version floor rises when a new advisory appears; the `pdfjs_version_not_vulnerable` test enforces it. The PDF engine choice (ADR-003) must use a version above this floor.
- **Accepted residual risks:** (a) processes in the same user account can read the data directory; (b) a compromised render process reaches the IPC surface, and the last defence is Rust validation; (c) if the user grants a UNC confirmation, Windows may send the user's credentials to the server, and the confirmation text says so explicitly; (d) an unsigned installer triggers a SmartScreen warning.
- Future AI connectors and cloud features require a separate ADR and a table row.

## Evidence

- PDF.js advisory: GitHub advisory record GHSA-hq66-cqwq-w95j (CVE-2026-16633; high; affected >= 5.6.83 < 6.2.108; patched 6.2.108; published 2026-08-06), verified on 2026-10-27 with `gh api "/advisories?ecosystem=npm&affects=pdfjs-dist"`. CVE-2024-4367 (<= 4.1.392, patched 4.2.67) from the same query.
- Threat table and test contract: [`docs/security.md`](../security.md).
- **(a)–(b) PDF.js and CSP:** measured during the PDF engine selection (see [ADR-003](ADR-003-pdf-engine.md)): CSP variants, worker probe, Chromium reference.
- **(c) WebView2 network:** measured with a network-measurement driver over a 90-second OS connection list across several flag sets (21 runs).
- **(d) Export and path:** tests for UNC and device paths (`cli_path_unc_requires_confirm_before_any_io`, `cli_path_unc_and_device_variants_never_reach_io`); Markdown re-parse test.

## Date

2026-10-27; additions 2026-10-29.
