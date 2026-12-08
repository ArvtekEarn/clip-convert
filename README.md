# Clip Studio Paint → PSD, PNG

Free in-browser converter for Clip Studio Paint `.clip` files: layered PSD (names, folders, opacity, visibility, blend
modes, clipping, alpha lock, layer masks also on folders), flat PNG drawn from the layers, or every layer as a PNG in a
ZIP. Nothing is uploaded; plain JavaScript, no WebAssembly (zlib through the browser's DecompressionStream, own
read-only SQLite reader). Pages in EN, FR, DE, IT, NL.

- `python3 build.py` → `dist/` (base URL https://arvtekearn.github.io/clip-convert/, sitemap.xml, robots.txt): the converter in 5 languages plus guide pages from `i18n/routes.json`. `python3 tests/seo_check.py [--live]` checks titles, canonicals, hreflang and the sitemap.
- Tests: `sh tests/fetch_corpus.sh && REF=/tmp/clip-reftool sh tests/fetch_corpus.sh` (once), then
  `CORPUS=/tmp/clip-corpus REF=/tmp/clip-reftool sh tests/run_all.sh` (node 20, python3 with psd-tools, pillow, numpy,
  playwright). Without CORPUS/REF it runs on the 740 KB fixture only.
- Code: `lib/sqlite.js` SQLite reader, `lib/clip.js` .clip reader (chunks, tiles, layer tree), `lib/composite.js`
  flattening with blend modes, `lib/convert.js` PSD / PNG / layer PNGs, `lib/psd.js` + `lib/zip.js` from procreate-convert.
- Format knowledge from clip_to_psd, clip_studio_paint_tool and clipstudio.js (all MIT), see NOTICE.

Not affiliated with Celsys. Clip Studio Paint is their trademark. MIT licence.
