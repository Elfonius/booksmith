# BookSmith documentation

- [Architecture](architecture.md): layers, reading flow, IPC and storage.
- [Security and threat model](security.md): controls, status of each control and the tests that verify them.
- [Architecture decision records](adr/): the decisions behind the PDF engine, the shell and IPC, the security model and the license.
- [Installing on Windows](release/install.md): installer, data locations, uninstall.
- [Release checklist](release/checklist.md): how maintainers cut a release.
- [Design system](design/system.md): tokens, themes and art rules. The design assets live next to it: `design/identity/` (the visual identity, tokens and pixel-art sets), `design/north-star/` (an interactive prototype and its checks) and `design/tools/` (contrast checks).
- [Third-party notices](legal/THIRD-PARTY-NOTICES.md): licenses of every bundled component.

Other places worth knowing:

- `public/art/` is a generated copy of `docs/design/identity/art-v2/`; `pnpm sync:art` refreshes it and CI checks that it is current.
- [`../scripts/README.md`](../scripts/README.md) describes the development scripts and the real-app smoke tests.
- [`../test-corpus/README.md`](../test-corpus/README.md) describes the test corpus.
- `media/` holds the images used by the README.
