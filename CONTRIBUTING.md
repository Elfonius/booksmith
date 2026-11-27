# Contributing to BookSmith

Thank you for your interest in BookSmith.

## Pull requests are not accepted for now

**Issues are welcome. Pull requests are not accepted at this time.** Pull requests opened against this repository will be closed without review.

Why: BookSmith is released under the Business Source License 1.1 (see [`LICENSE`](LICENSE)), and the licensor offers separate commercial licenses. Accepting code from other people would require a contributor license agreement (CLA) and a final decision on the licensing terms for contributions. Both are still pending. Until they are settled, accepting outside code would put contributors and the project in an unclear legal position. This is a temporary rule, not a judgement of your work; this file will be updated when it changes.

You are free to fork the project and modify it for your own use under the terms of the license (see the Additional Use Grant in [`LICENSE`](LICENSE)).

## What you can do

- **Report a bug:** open an issue with the "Bug report" template. Include your operating system, the BookSmith version, the file format involved and steps to reproduce. Please use a synthetic or public-domain file rather than a personal document.
- **Suggest a feature:** open an issue with the "Feature request" template. Describe the problem you want solved before the solution.
- **Ask about a commercial license:** open an issue with the "Commercial license request" template. Do not post private business details; the maintainer will ask for them in a way that suits the situation.
- **Report a security problem:** do not open a public issue. Follow [`SECURITY.md`](SECURITY.md).

## Ground rules for issues

- Be kind. The [Code of Conduct](CODE_OF_CONDUCT.md) applies in every issue and discussion.
- Search existing issues first.
- One problem per issue.
- Never attach personal books, notes, API keys or screenshots that show private content.

## For people reading the code

The project is a Tauri 2 desktop app (Rust workspace under `crates/` and `src-tauri/`, React 19 and TypeScript under `src/`). Architecture notes are in [`docs/architecture.md`](docs/architecture.md) and the threat model is in [`docs/security.md`](docs/security.md). Useful checks:

```
pnpm install
pnpm verify          # lint, format check, art sync check, typecheck, unit tests, build
pnpm test:scripts    # script tests
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```

These are provided so you can study and build the project, not as an invitation to send patches.

For maintainers: the release steps, including the per-release `LICENSE` update that the Business Source License requires, are in [`docs/release/checklist.md`](docs/release/checklist.md). An overview of the documentation is in [`docs/README.md`](docs/README.md).
