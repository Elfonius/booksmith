# Publishing BookSmith to the Microsoft Store

The Windows build is currently distributed as an unsigned NSIS installer. Windows SmartScreen warns about that installer because it carries no trusted signature. The Microsoft Store solves that distribution problem differently: the Store validates and re-signs every MSIX package after certification, so the package uploaded from this repository stays unsigned. Microsoft documents this in [App package requirements for MSIX](https://learn.microsoft.com/windows/apps/publish/app-package-requirements-msix): the Store re-signs the package after certification. BookSmith therefore needs a reproducible MSIX builder, not a local signing setup.

## Store name

Partner Center reserves the name **BookSmith Reader**. The MSIX package DisplayName and the Start menu tile use BookSmith Reader, while the application keeps the name BookSmith in its interface, executable and data folder. The file type association description stays "BookSmith documents".

## Building the package in CI

The store workflow is manual. In GitHub, open Actions, choose store, choose Run workflow, and enter the tag or branch to package, for example v0.1.4. The workflow checks out that ref, installs the JavaScript dependencies, builds the executable with `pnpm tauri build --no-bundle`, packs the MSIX and uploads the `store-msix` artifact. Download that artifact and upload the .msix file in Partner Center. The workflow has read-only repository permissions and does not create, edit or attach a GitHub release. The unsigned MSIX cannot be installed by end users, and the Store re-signs it after certification.

## What the packaging script does

`scripts/store/pack-msix.ps1` builds an unsigned x64 MSIX from an existing Tauri release executable. It locates the newest `x64\makeappx.exe` under `Windows Kits\10\bin` unless `-MakeAppx` points at a specific copy. It cleans only `<OutDir>\layout`, copies the executable as `BookSmith.exe`, copies `LICENSE` as `LICENSE.txt` and `docs/legal/THIRD-PARTY-NOTICES.md` as `THIRD-PARTY-NOTICES.md`, creates the four Store logos from the existing pixel-art icons without resampling them, fills `packaging/msix/AppxManifest.template.xml`, writes the manifest as UTF-8 without a byte order mark, and packs `BookSmith_<Version>_x64.msix`.

Run it from the repository root after `pnpm tauri build`. The three Partner Center values are required. `-Version` is optional; when it is omitted the script reads the version from `src-tauri/tauri.conf.json` and appends the fourth part, so version `0.1.4` becomes `0.1.4.0`.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\store\pack-msix.ps1 `
  -ExePath target\release\booksmith-tauri.exe `
  -OutDir target\msix `
  -IdentityName "Elfonius.BookSmithReader" `
  -Publisher "CN=AB236934-FF3B-4497-8B97-C2F238F56AD0" `
  -PublisherDisplayName "Elfonius"
```

The script writes the package path and its SHA-256 digest at the end. It does not sign the package, create signing material or install the package. The output is an upload artifact, not a file that a user double-clicks on a development machine.

## Values from Partner Center

The three identity values come from Partner Center and are public identifiers, not secrets. The reserved product uses `Elfonius.BookSmithReader` as `Package/Identity/Name`, `CN=AB236934-FF3B-4497-8B97-C2F238F56AD0` as `Package/Identity/Publisher` and `Elfonius` as `Package/Properties/PublisherDisplayName`. The same values are recorded in the store workflow. Open Partner Center, select the BookSmith Reader product, and go to **Product management > Product identity** to check them.

The script escapes each value for XML before writing it into the manifest. The version must have four numeric parts and the fourth part must be zero, which is the Microsoft Store version rule; the script stops with an error instead of packing an invalid version.

## The runFullTrust capability

BookSmith is a desktop application, not a Universal Windows Platform application. Its shell is a Rust process that hosts the WebView2 runtime and opens local book files, so the package declares `Windows.FullTrustApplication` and the restricted capability `runFullTrust`. Microsoft requires a justification for restricted capabilities during submission. A suitable text for the submission form is:

> BookSmith is a local-first desktop reading application built with Tauri. It needs full trust to start its Rust executable, read the book files the user selects from disk, and store its reading database in the user's application data folder. It does not use the capability to install services, drivers or other software.

Only `runFullTrust` is declared. No other restricted capability, broad file system capability or startup task is requested.

## File associations

The manifest registers one file type association named `booksmith.documents` for `.pdf`, `.epub`, `.cbz`, `.cbr`, `.txt`, `.md` and `.docx`. This adds BookSmith to the Windows **Open with** experience. It does not silently change the default application for those formats, and Windows still lets the user choose. This matches the NSIS installer decision recorded in `src-tauri/windows/installer-hooks.nsh`: BookSmith joins the list and never forces itself to become the default.

## Data when both copies are installed

The Store copy uses the data folder `BookSmith-Store` instead of `BookSmith`; the runtime package check in `app_dir` makes that choice, so the unpackaged NSIS build, development runs and tests keep the `BookSmith` folder unchanged. Specifically, the database and backups are under `%APPDATA%\BookSmith-Store`, and the log and WebView2 data are under `%LOCALAPPDATA%\BookSmith-Store`. Windows places new files that a packaged application writes under `AppData` in the package's private container, so the Store copy and the NSIS copy keep separate libraries, settings, notes and logs. The two copies do not share the library or its database.

The separate folder is required for SQLite consistency, not only for tidiness. Windows redirects newly created AppData files into the package container but modifies existing files in place. If both copies used `%APPDATA%\BookSmith`, the Store copy would edit the existing `booksmith.db` in place while its `-wal` and `-shm` files were created in the package container. Running both copies, or recovering after a crash, could then leave the database without a consistent journal. With `BookSmith-Store` every database file is new, so the whole set is redirected together. Microsoft describes the redirect behavior in [Behind the scenes of packaged desktop apps](https://learn.microsoft.com/windows/msix/desktop/desktop-to-uwp-behind-the-scenes).

Microsoft also documents that Windows removes the package's redirected AppData writes when the package is uninstalled, so removing the Store copy removes its `BookSmith-Store` data. The NSIS copy is not affected. The Notebook JSON export and import can carry highlights, notes and reading progress to the other copy; the packaging script and the two installations do not migrate the database automatically.

## Privacy

The Store listing must link to a privacy policy. The repository policy is [PRIVACY.md](../../PRIVACY.md): reading data stays local, there is no account, cloud or telemetry, and the only network exception is the optional Apprentice that the user enables with their own provider and key.
