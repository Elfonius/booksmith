# ADR-023: Project license — Business Source License 1.1

- **Status:** Accepted
- **Date:** 2026-10-29
- **Supersedes:** an earlier plan to use MIT
- **Note:** This document is not legal advice. A lawyer review of the Additional Use Grant is still open (see "Open items").

## Context

When published, BookSmith should be free for anyone to download and use (including at work), but anyone who markets or commercialises BookSmith to make money must make a commercial agreement with the copyright holder. MIT does not provide this (it lets anyone sell and close the code). By definition no OSI "open source" license may restrict commercial use, so the project is published as **source-available**, and old versions turn into real open source over time.

## Options

| Option | Closed commercial fork | Open-source commercial fork | Use at work allowed | Duration | OSI open source |
|---|---|---|---|---|---|
| **BUSL-1.1 + custom Additional Use Grant (chosen)** | Agreement needed | Agreement needed | **Yes** (via the grant) | Each version converts to Apache-2.0 after 4 years | After conversion |
| PolyForm Noncommercial 1.0.0 | Agreement needed | Agreement needed | No (use at work also counts as commercial) | Indefinite | No |
| AGPL-3.0 + commercial dual license | Agreement needed | **Not needed** | Yes | Indefinite | Yes |
| FSL-1.1 | Partly (competing use only) | Partly | Yes | Apache/MIT after 2 years | After conversion |
| Elastic License 2.0 | No | No | Yes | Indefinite | No |
| Commons Clause + MIT | Ambiguous | Ambiguous | Yes | Indefinite | No |
| Custom license | Yes | Yes | Yes | Indefinite | No |

## Decision

**Business Source License 1.1 (BUSL-1.1)** with these parameters:

- **Licensor:** Elfonius. **Licensed Work:** BookSmith, starting with BookSmith 0.1.0; later versions are covered by the same license.
- **Additional Use Grant:** personal, educational, research and **internal/organisational** use (including employees, contractors and members) and free copying, modification and redistribution are permitted, **except for a Commercial Offering**. A Commercial Offering means: offering BookSmith, a modified version or a derivative to third parties for a fee or other consideration, or as part of a product or service that is sold, offered by subscription, offered as paid hosting, or monetised through advertising, partnership or data revenue; bundling it with sold hardware or software; or paid support, training or consulting whose main value is BookSmith. Voluntary donations or sponsorship do not by themselves make free distribution commercial.
- **Change Date:** 2030-11-27 (four years after the first public release) for BookSmith 0.1.0. Each later version gets its own Change Date, four years after that version's first public distribution (the license's own upper limit). **Change License:** Apache License 2.0 (it satisfies the license's compatibility requirement with GPL 2.0+ and includes a patent grant).
- **Commercial licenses:** anyone who wants commercial use agrees terms with the Licensor. Requests are made through the GitHub issue template **"Commercial license request"**.
- **The official text is not modified:** the license's "Covenants of Licensor" clause allows changing only the `Parameters` section. The text is the unmodified SPDX text of BUSL-1.1 (see the `LICENSE` file at the repository root).
- **The Additional Use Grant can only be a permission** (it cannot add restrictions; the license's second covenant): the rule is therefore written as "any use is permitted unless it is a Commercial Offering".

Additional measures:

- **Contributions:** pull requests are not accepted for now. A contributor license agreement (CLA) is still pending; once one exists, every outside contribution will be accepted with the right for the Licensor to license it commercially, because otherwise contributors could block a commercial agreement. See `CONTRIBUTING.md`.
- **Name and logo:** BUSL grants no trademark rights; the name "BookSmith", the logo and the Smithy visual identity may not be used in forks.
- **Third-party components** keep their own licenses and are listed in [`docs/legal/THIRD-PARTY-NOTICES.md`](../legal/THIRD-PARTY-NOTICES.md) (pdf.js Apache-2.0, fonts OFL, MPL-2.0 crates, and so on); BUSL covers only the code we wrote and our original assets. Copying AGPL/GPL code remains forbidden.

## Consequences and honest costs

- **It is not correct to call it "open source"** ("source-available" is right): when a version converts to Apache-2.0 after its Change Date, that version becomes real open source and **from that point anyone may use it, commercially too**. Newer versions stay protected. Do not expect revenue from old versions.
- **Leverage and enforcement:** the practical value of the protection is that anyone who wants to commercialise has to come to an agreement with the Licensor; chasing a violator is the (costly) job of the copyright holder.
- **Ideas and behaviour are not protected:** the license covers only code and original assets; it does not stop someone from writing a similar application from scratch.
- **Contributions** may decrease, and some distribution channels may not accept a non-OSI license (BookSmith targets Windows 11 first; channel policies are to be verified at publication).
- **AI-generated artwork:** works generated entirely by AI may lack copyright protection in many jurisdictions (for example the United States), so exclusive rights in the artwork are not promised; the protected parts are the code, the name and the logo. Prompts referenced third-party game styles as inspiration; the scenes are not those games' assets, but a one-time lawyer review is recommended before publication. Details are tracked in [`docs/design/identity/art-v2/PROVENANCE.md`](../design/identity/art-v2/PROVENANCE.md). This is not a publication blocker; the artwork is called out separately in the license text.
- **MPL-2.0 dependencies** carry file-level copyleft and do not conflict with this license (binary distribution without modifying their sources, with notices).

## Open items

- A lawyer review of the Additional Use Grant (definition and edge cases), the CLA and the commercial license template is still open.
- A CLA is still pending; until then pull requests are not accepted.
