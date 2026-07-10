# Deps-Audit — hi-res-extraction (ROADMAP-v2 M3)

**Date:** 2026-07-10
**Slug:** hi-res-extraction
**Verdict:** PASS

## Summary

M3 (hi-res table + embedded-image extraction) adds **zero new runtime and zero new dev
dependencies**. Every capability reuses a dependency already declared in
`packages/core/package.json` (Unbreakable Rule 9 — do not reinvent, reuse what's installed).

## Zero-new-deps verification

`git diff` of both manifests across the entire M3 slice (`60a63ff~1..HEAD`) is **empty**:

```
git diff 60a63ff~1..HEAD -- packages/core/package.json packages/api/package.json
(no output — no dependency added or changed)
```

## Dependencies reused (Rule-9 justification)

| Dependency | Version | Declared | Used for | Rule-9 note |
|---|---|---|---|---|
| `officeparser` | ^7.2.1 | `packages/core` (optional) | DOCX/PPTX/XLSX AST walk → tables (`table`/`row`/`cell` nodes) + embedded images (`attachments[]`) | AST already exposes typed table nodes + Base64 image attachments; no replacement needed |
| `unpdf` | ~1.6.2 | `packages/core` | PDF embedded-image extraction via `getDocumentProxy` + `extractImages` (raw pixels) | already the PDF text engine; its `extractImages` avoids a manual pdfjs operator-list |
| `tesseract.js` | ^7.0.0 | `packages/core` (optional) | OCR of embedded images (via the M0 `createOcrLoader`) | reused M0 OCR loader; no new OCR dependency |
| stdlib `Buffer` | — | Node | raw pixels → uncompressed 24-bit BMP (`encodeBmp`) so tesseract can decode embedded PDF images | the heavy native `sharp` (unpdf's docs' choice) rejected on the same grounds as M2's `ffmpeg-static`; `bmp-js`/`pngjs` are undeclared phantom deps — a ~55-line stdlib encoder is the KISS-correct choice |

## CVE scan

`npm audit --omit=dev` on `packages/core`: **`vulnerabilities: {}`** (zero) across the three
reused libraries and their transitive trees. No advisory, no allowlist entry required.

## Notes

- The stdlib BMP encoder is NOT a reinvented parser with an external spec-lib alternative that
  fits the constraints: the only pure-JS candidates (`bmp-js`, `pngjs`) are undeclared, and the
  native `sharp` is a heavy binary rejected per the M2 `ffmpeg-static` precedent. Encoding an
  uncompressed BMP from a raw pixel buffer is a bounded serializer, unit-tested against the BMP
  spec (header offsets, BGR bottom-up, row padding) — an acceptable KISS/Rule-9 tradeoff
  (`CLAUDE.md § Não Reinvente vs KISS`).
