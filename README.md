<div align="center">

<img src="docs/media/hero.png" alt="BookSmith: a cozy pixel-art smithy where books are forged and read" width="100%">

# BookSmith

**A calm room that remembers what you read.**
A local-first desktop reader for your PDFs, EPUBs, comics and notes.

[![CI](https://github.com/Elfonius/booksmith/actions/workflows/ci.yml/badge.svg)](https://github.com/Elfonius/booksmith/actions/workflows/ci.yml)
[![License: BUSL-1.1](https://img.shields.io/badge/license-BUSL--1.1-8a5a2b)](LICENSE)
[![Platforms: Windows | macOS | Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-4b6a78)](#download--install)
[![Status: early preview](https://img.shields.io/badge/status-early%20preview%20v0.1.4-c28a2c)](#project-status--known-limitations)
[![Built with Tauri 2, Rust and React](https://img.shields.io/badge/built%20with-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React-5b7a4a)](#build-from-source)

**English** | [Türkçe](README.tr.md)

[![Get it from Microsoft Store](https://img.shields.io/badge/Microsoft%20Store-Get%20it-2b5d8c?style=for-the-badge&logo=microsoft&logoColor=white)](https://apps.microsoft.com/detail/9NHTHBG727ZH)
[![Download for Windows](https://img.shields.io/badge/Download%20for%20Windows-4b6a78?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_x64-setup.exe)
[![Download for macOS](https://img.shields.io/badge/Download%20for%20macOS-8a5a2b?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_universal.dmg)
[![Download for Linux .deb](https://img.shields.io/badge/Download%20for%20Linux%20.deb-c28a2c?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.deb)
[![Download for Linux AppImage](https://img.shields.io/badge/Download%20for%20Linux%20AppImage-5b7a4a?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.AppImage)

<sub>v0.1.4 · unsigned early preview · [all downloads & checksums](https://github.com/Elfonius/booksmith/releases/latest)</sub>

</div>

BookSmith keeps all your reading in one quiet place. Open a book, read, highlight, write a note, close the window, and come back tomorrow to exactly where you stopped. Your library, notes and progress live on your own computer: there is no account, no cloud and no telemetry, and the app makes no network requests unless you deliberately turn on the optional Apprentice. BookSmith is **source-available** (Business Source License 1.1), not OSI-approved open source; see [License](#license).

<p align="center">
  <img src="docs/media/screenshots/library-night.png" alt="The BookSmith library after dark in the Smithy night theme, with covers, progress and a where-you-left-off card" width="100%">
  <br>
  <sub>Your shelf after dark: the Smithy night theme with covers, progress and "where you left off".</sub>
</p>

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-night.png" alt="Reading an EPUB at night with highlights and a note collected in the side panel">
      <br><sub>Reading by lamplight: highlights and a note collected in the side panel.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-night-selection.png" alt="Selecting text in the reader opens a bubble with Highlight, Note and colour choices">
      <br><sub>Select text and a bubble offers Highlight, Note and colours.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/notebook-night.png" alt="The Notebook screen listing highlights and notes gathered from several books">
      <br><sub>The Notebook gathers every highlight and note across your books.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/apprentice-night.png" alt="The Apprentice answering in labelled sections with clickable source chips">
      <br><sub>The optional Apprentice answers in labelled sections with clickable source chips. Off by default.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/room-night.png" alt="The Room screen: the workshop by the fire, with optional ambient sound">
      <br><sub>The Workshop by the fire, with optional ambient sound.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/library-day.png" alt="The same library by daylight in the Smithy day theme">
      <br><sub>The same shelf by daylight in the Smithy day theme.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/reader-day.png" alt="Daytime reading with highlights and notes in the side panel">
      <br><sub>Daytime reading with highlights and notes in the panel.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/media/screenshots/apprentice-day.png" alt="The Apprentice in the Smithy day theme">
      <br><sub>The Apprentice in the day theme.</sub>
    </td>
  </tr>
</table>

<sub>All screenshots show invented, original-text books (CC0) in a test library, taken from the real app. In the Apprentice shots the reply is scripted by a local test provider, not a real model. There is also a plain **Minimal** theme (light and dark) that keeps everything and drops the decoration.</sub>

## Features

### Reading

- One local library for **PDF, EPUB, CBZ, CBR, TXT, Markdown and DOCX**. Comic archives open without conversion; DOCX is converted to safe text and read like Markdown, with images shown as placeholders.
- Your reading position is saved continuously and restored after a crash or a forced close.
- PDF: paged, double-page and continuous modes, text selection, in-book search, and region notes for scanned pages.
- EPUB: paged and scrolling reflow. Book content is treated as untrusted: no scripts and no external resources.
- Comics: right-to-left, double-page and long-strip reading.
- The toolbar quietly hides while you read.

### Library

- Books stay where they are. BookSmith opens your files read-only and never moves or edits them.
- Collections, bookmarks and a "where you left off" card.
- Turkish-aware search: typing `isik` finds "ışık".

### Notes and the Notebook

- Highlights in meaning-based colours, notes attached to a passage or to a region, and bookmarks.
- The Notebook (Defter) gathers highlights and notes across all your books. Export to JSON or Markdown (Obsidian-ready); the JSON export is tested to round-trip.
- Anchor repair never deletes or silently moves a note. If a passage can no longer be found, the note stays visible as an orphan.

### The Room

- Optional reading ambience (hearth and workshop sounds) and a focus timer. Both are off until you turn them on. There are no streaks and no guilt counters.

### Apprentice (optional AI)

- Off by default. You bring your own provider and key; the key is kept in your operating system's credential store.
- Answers are labelled by where they come from: from the text, from memory (your own notes and reading), a comment, or general knowledge.
- It is spoiler-aware, keeping to your reading position.
- Nothing is sent anywhere unless you enable it and configure a provider.

### Themes and languages

- **Smithy** (a warm pixel-art workshop, day and night) and **Minimal** (light and dark), plus per-book reading themes.
- English (default) and Turkish are both first-class, in the interface and in search.

### Privacy

- Local-first: no account, no cloud, no telemetry. No network requests by default; the only exception is the Apprentice, and only after you enable it.
- The app writes only to its own data folders and to export locations you choose.
- On Windows, the operating system's WebView2 component may contact Microsoft services on its own; that is outside BookSmith's code. See [`docs/security.md`](docs/security.md).

## Download & install

Every release on the [Releases page](https://github.com/Elfonius/booksmith/releases) lists one package per system, built by the project's [release workflow](.github/workflows/release.yml), together with a `SHA256SUMS.txt` file: a Windows installer (`.exe`), a macOS disk image (`.dmg`) and Linux packages (`.deb` and `.AppImage`). This is an early preview and the GitHub installers are **not code-signed**, so your operating system will warn you the first time. To check a download, compare its SHA-256 with `SHA256SUMS.txt` (`Get-FileHash <file> -Algorithm SHA256` on Windows, `shasum -a 256 <file>` on macOS and Linux).

Downloads (v0.1.4):

- Windows (recommended): [Microsoft Store — BookSmith Reader](https://apps.microsoft.com/detail/9NHTHBG727ZH)
- Windows: [`BookSmith_0.1.4_x64-setup.exe`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_x64-setup.exe)
- macOS: [`BookSmith_0.1.4_universal.dmg`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_universal.dmg)
- Linux: [`BookSmith_0.1.4_amd64.deb`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.deb) or [`BookSmith_0.1.4_amd64.AppImage`](https://github.com/Elfonius/booksmith/releases/latest/download/BookSmith_0.1.4_amd64.AppImage)
- Checksums: [`SHA256SUMS.txt`](https://github.com/Elfonius/booksmith/releases/latest/download/SHA256SUMS.txt)

**Microsoft Store (recommended).** On Windows, install [BookSmith Reader from the Microsoft Store](https://apps.microsoft.com/detail/9NHTHBG727ZH). The Store copy is signed by Microsoft, so SmartScreen does not warn, and updates come from the Store. It keeps its data in `%APPDATA%\BookSmith-Store`, separate from the installer copy. Move notes between the copies with Notebook JSON export and import.

**Windows 11 installer** (`BookSmith_0.1.4_x64-setup.exe`)

1. Run the installer. It installs for the current user and needs no administrator rights.
2. If SmartScreen shows "Windows protected your PC", choose **More info → Run anyway**.
3. Pick the installer language (English or Turkish) and finish the setup.

Your data lives in `%APPDATA%\BookSmith`. To uninstall, use Settings → Apps; the uninstaller keeps your notes and progress unless you tick the data-removal box. More details: [`docs/release/install.md`](docs/release/install.md).

**macOS** (`.dmg`, macOS 11 or newer)

1. Open the disk image and drag BookSmith to Applications.
2. Because the app is not signed, Gatekeeper may refuse to open it. Right-click (or Control-click) the app and choose **Open**, or go to System Settings → Privacy & Security and choose **Open Anyway**.

**Linux** (`.deb` or `.AppImage`)

- `.deb`: install it with your package manager, for example `sudo apt install ./<downloaded-file>.deb`. It depends on `libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1` and `libsecret-1-0`.
- AppImage: make it executable (`chmod +x`) and run it. It may need `libfuse2`.

The macOS and Linux packages are built by the release workflow but have not yet been tested by hand.

## Build from source

You will need:

- Node.js 24 and pnpm 11 (the repository pins `pnpm@11.24.0`)
- Rust 1.90 or newer (the workspace uses Rust edition 2024; `rust-version` is declared in `Cargo.toml`)
- Windows: the Microsoft C++ Build Tools (Visual Studio Build Tools with the "Desktop development with C++" workload) and WebView2 (included with Windows 11)
- macOS: the Xcode Command Line Tools (`xcode-select --install`)
- Linux: the Tauri system libraries, as installed in CI:

```sh
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libsecret-1-dev pkg-config build-essential libfuse2 patchelf squashfs-tools
```

Then:

```sh
pnpm install
pnpm dev          # browser preview with mock IPC
pnpm tauri dev    # desktop window
pnpm tauri build  # production build and installers
```

`pnpm verify` runs lint, format check, typecheck, unit tests and a build; `cargo test --workspace` runs the Rust tests. Architecture notes are in [`docs/architecture.md`](docs/architecture.md).

## Project status & known limitations

BookSmith is an **early preview (v0.1.4)**. It is usable, but expect rough edges. See the [changelog](CHANGELOG.md) for details.

- **Unsigned installers.** The GitHub installers are not code-signed: Windows SmartScreen and macOS Gatekeeper will warn. The Microsoft Store version on Windows is signed by Microsoft and does not warn.
- **macOS and Linux are less tested.** Packages are built by the release workflow, but most of the testing so far has been on Windows 11.
- **No auto-update.** Install newer builds manually.
- **Apprentice (AI) is optional, off by default and has rough edges.** It needs a provider and key that you supply.
- **CBR and DOCX are supported with limits.** CBR files that are encrypted or split across several volumes are not opened. DOCX is converted to a Markdown-like text subset: text boxes, floating objects, headers and footers, comments and page layout are skipped, and images appear as placeholders.
- The installer's "Open with" entries for supported formats are not yet verified on a real install.

## Contributing

Issues are welcome: bug reports, feature requests and questions about commercial licensing all have templates. **Pull requests are not accepted yet** and will be closed without review, because contributor terms are still undecided. Details are in [`CONTRIBUTING.md`](CONTRIBUTING.md), and the [Code of Conduct](CODE_OF_CONDUCT.md) applies everywhere.

## Security

Please report vulnerabilities privately through GitHub's private vulnerability reporting (Security tab → **Report a vulnerability**), not in a public issue. See [`SECURITY.md`](SECURITY.md) and the threat model in [`docs/security.md`](docs/security.md).

## License

BookSmith is **source-available**, not OSI-approved open source: it is licensed under the [Business Source License 1.1](LICENSE). Personal, educational, research and internal use are free; selling it or offering it as part of a paid product or service needs a commercial license; and each version becomes Apache-2.0 on its Change Date. In more detail, with [`LICENSE`](LICENSE) as the authoritative text, the Additional Use Grant reads:

> You may make production use of the Licensed Work for your own personal, educational, research, internal business or organizational purposes, including use by your employees, contractors and members, and you may copy, modify and redistribute the Licensed Work free of charge, provided that your use does not include a Commercial Offering.

A "Commercial Offering" means making BookSmith, a modified version or a derived work available to third parties for payment or other consideration, or as part of, or in support of, a product or service that is sold, licensed, subscribed to, hosted for a fee or otherwise monetized (including through advertising, affiliate or data-derived revenue, bundling with hardware or other software that is sold, or paid support, training or consulting whose principal value is BookSmith). Voluntary donations or sponsorships received for free, non-commercial distribution do not by themselves make a distribution commercial.

If you want to do something that counts as a Commercial Offering, you need a separate commercial license: open a "Commercial license request" [issue](https://github.com/Elfonius/booksmith/issues/new/choose). On **2030-11-27** this version converts to the Apache License 2.0. The name "BookSmith" and the Smithy visual identity are not licensed for use as a trademark or logo (see [`NOTICE`](NOTICE)).

## Acknowledgements

BookSmith stands on the shoulders of open-source work, among others [Tauri](https://tauri.app/), [PDF.js](https://mozilla.github.io/pdf.js/), React, SQLite, the UnRAR source (read-only extraction of CBR archives) and several open-licensed fonts. The full list with licenses is in [`docs/legal/THIRD-PARTY-NOTICES.md`](docs/legal/THIRD-PARTY-NOTICES.md) and inside the app under Settings → About.

The pixel art, including the images in `docs/media`, was generated with AI tooling for BookSmith and then processed in this repository; see [`NOTICE`](NOTICE).

Made by Elfonius.
