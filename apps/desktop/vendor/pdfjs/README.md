# Vendored pdf.js runtime

- Source package: `pdfjs-dist@4.10.38` (Apache-2.0, see `LICENSE`)
- Files kept: `pdf.min.mjs`, `pdf.worker.min.mjs`, `LICENSE`
- Rationale:
  - Full `pdfjs-dist@4.10.38` npm package is ~37.4 MB (355 files); `pdfjs-dist@6.5.438` is ~37.6 MB (570 files) and uses Chrome 145/146 APIs (`Map.prototype.getOrInsertComputed`, `Math.sumPrecise`) incompatible with Electron 36 (Chromium 136).
  - Vendoring only the minified ES module runtime + worker keeps the packaged desktop delta at ~1.7 MB, avoids adding `dependencies` / mutating `package-lock.json`, and keeps Windows CI `npm ci` unchanged.
  - Electron `printToPDF` embeds font subsets (`Identity-H` + `ToUnicode`), so `cmaps/` and `standard_fonts/` are omitted.
