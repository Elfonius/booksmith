# Security policy

## Supported versions

BookSmith is an early preview (v0.1.0). Only the latest release and the `main` branch receive security fixes; there are no backports.

## Reporting a vulnerability

Please report vulnerabilities **privately** through GitHub private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the problem.

Do not open a public issue, and do not post exploit details, a malicious book file or personal data publicly.

Please include:

- the affected version or commit, the operating system, and the theme/language if relevant;
- what an attacker can do and which file or action triggers it;
- minimal reproduction steps or a synthetic file (no personal documents);
- whether the issue is already public.

Please allow reasonable time for a fix and a coordinated disclosure date before publishing details. This is a small project maintained by one person: there is no bug bounty, no response-time guarantee and no security certification.

## Scope

BookSmith is a local-first desktop application (Windows, macOS and Linux). It has no account, cloud or telemetry, and by default makes no network requests. The optional Apprentice (AI) feature is off by default and only contacts the provider you configure, after you enable it. BookSmith reads user-selected PDF, EPUB, CBZ, CBR, TXT, Markdown and DOCX files, writes only to its own application data folders, and serves book bytes to its web view through a custom protocol.

In scope:

- path traversal or unexpected file access through the `bsasset` protocol, the command line or the file dialog;
- CSP bypass, script execution from book content, or escaping the renderer sandbox;
- injection through imported JSON, exported Markdown or notes;
- IPC validation gaps between the web view and the Rust shell;
- unsafe handling of archives, DOCX files or theme packages;
- secrets or personal data written to logs or exports.

Out of scope:

- physical access to an unlocked machine, a compromised user account, or vulnerabilities in the operating system or the WebView runtime themselves;
- the content of a book the user chooses to open (a malicious book is in scope as an input, but its content alone is not a BookSmith vulnerability);
- network activity of the operating-system WebView component itself (for example WebView2 contacting its vendor), which is outside BookSmith's own code; see [`docs/security.md`](docs/security.md).

The threat model and test contract are in [`docs/security.md`](docs/security.md).
