# Installing BookSmith on Windows

> **Status:** BookSmith 0.1.0 is an early preview. The Windows installer is built by the [release workflow](../../.github/workflows/release.yml) and attached to the [GitHub Releases page](https://github.com/Elfonius/booksmith/releases); it is **not code-signed**. The macOS and Linux packages are covered in the [README](../../README.md#download--install).

**Artifact:** `BookSmith_0.1.0_x64-setup.exe` — unsigned, per-user NSIS. It does **not** require administrator rights.

**Install**

1. Run the setup file. Because the installer is unsigned, SmartScreen shows “Windows protected your PC”; choose **More info → Run anyway**.
2. Choose the installer language (English or Turkish).
3. Keep the default folder `%LOCALAPPDATA%\BookSmith` (or choose another). Windows 11 ships WebView2; the embedded bootstrapper only runs, and only then needs a network connection, if WebView2 is missing.
4. BookSmith is added to the Start menu under **BookSmith**.

**Where your data lives**

- `%APPDATA%\BookSmith` — `booksmith.db`, highlights, notes, progress and backups.
- `%LOCALAPPDATA%\BookSmith` — the application files and the WebView2 cache.
- Your books stay wherever they are. BookSmith opens library files read-only.

**Uninstall**

Settings → Apps → Installed apps → BookSmith → Uninstall (or run `%LOCALAPPDATA%\BookSmith\uninstall.exe`). The uninstaller shows a **Delete the application data** checkbox; it is **unchecked by default**. Leave it unchecked to keep your notes and progress.

**Updates**

There is no auto-update: no updater plugin and no update feed. Install a newer build manually when one is published.

**License**

Business Source License 1.1. The full text is the `LICENSE` file at the repository root and is shown by the installer. The install folder also contains `LICENSE.txt` (the same text) and `THIRD-PARTY-NOTICES.md` (licenses of every bundled component, including the UnRAR notice; see also [`docs/legal/THIRD-PARTY-NOTICES.md`](../legal/THIRD-PARTY-NOTICES.md)). Both are also shown offline in the app under Settings → About (License, Third-party licenses). Regenerate the notices with `pnpm legal:notices`; `pnpm legal:check` fails when they are stale.

**File association**

The installer is configured to add an additive “Open with” entry for `.pdf`, `.epub`, `.cbz`, `.cbr`, `.txt`, `.md` and `.docx` under the current user (no administrator rights). It does not change your default application for any of them: choose BookSmith from “Open with” in File Explorer; the book opens in the reader, and if BookSmith is already running it opens in that window. Uninstalling removes only these entries. (Not yet verified on a real install: the Explorer "Open with" list has not been checked.)
