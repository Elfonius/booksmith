# Release checklist (maintainers)

BookSmith releases are built by [`release.yml`](../../.github/workflows/release.yml) when a tag starting with `v` is pushed (or when the workflow is started manually with the tag). The workflow creates a **draft** GitHub Release; nothing is published until you press "Publish release".

1. **Bump the version** to the same value in all four places: `package.json`, the workspace `Cargo.toml` (`[workspace.package]`), `src-tauri/tauri.conf.json` and the `Licensed Work` line in [`LICENSE`](../../LICENSE). The Business Source License applies per version, so `LICENSE` must name the version being released and its Change Date. The release workflow refuses to run when the tag does not match the `package.json` version.
2. **Update the changelog:** move the `[Unreleased]` entries into a new dated section in [`CHANGELOG.md`](../../CHANGELOG.md) and fix the compare links at the bottom.
3. **Regenerate the third-party notices:** `pnpm legal:notices`, then confirm `pnpm legal:check` passes.
4. **Run the checks:** `pnpm verify`, `pnpm test:scripts`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo fmt --all -- --check`. For a Windows build, also run `pnpm smoke:real`.
5. **Tag and push:** `git tag vX.Y.Z && git push origin vX.Y.Z`. Watch the `release` workflow until all three platform jobs and the draft-release job are green.
6. **Review the draft:** check that the Windows `.exe`, the macOS `.dmg`, the Linux `.deb` and `.AppImage` and `SHA256SUMS.txt` are attached, replace the placeholder notes with the release notes, and install at least the Windows build once by hand.
7. **Publish** the release.
