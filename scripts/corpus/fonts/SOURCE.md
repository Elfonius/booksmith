# Font source

`SourceSerif4-Regular.ttf` is used only by the synthetic PDF generator (`../generate-pdf.mjs`); it is not part of the application.

| Field | Value |
|---|---|
| Source | https://github.com/adobe-fonts/source-serif (official Adobe repository) |
| Release tag | `4.005R` (shown as "latest" on the release page, checked on 2026-10-27) |
| Download URL | https://github.com/adobe-fonts/source-serif/releases/download/4.005R/source-serif-4.005_Desktop.zip |
| Download date | 2026-10-27 |
| Zip sha256 | `549fdb8f9a682bd06944298621404969f6de77c2e422ff3b8244a1dcd6a0c425` |
| Path inside the zip | `source-serif-4.005_Desktop/TTF/SourceSerif4-Regular.ttf` |
| TTF sha256 | `e5a4ee6a3d87bb9024796be390c6771e2a0eb1883dae25effaf57ca01668e24b` (261,868 bytes) |
| License | SIL OFL 1.1; `LICENSE.md` inside the zip, stored here as `OFL-LICENSE.md` (sha256 `75784a295293a8992f5a8d99210566e0064a012e6dab6731305e3787f15896c7`) |

The font's `name` table (read with `@pdf-lib/fontkit` 1.1.1):

- Family: `Source Serif 4`, subfamily: `Regular`, PostScript name: `SourceSerif4-Regular`
- Version: `Version 4.005;hotconv 1.1.0;makeotfexe 2.6.0`
- Copyright: `© 2014 - 2023 Adobe (http://www.adobe.com/), with Reserved Font Name ‘Source’.`
- License URL: http://scripts.sil.org/OFL

The TTF was chosen for Windows: the release notes recommend the TTF over the CFF2 variable OTFs because of a text-corruption bug in Windows 10/11 with CFF2 fonts.
