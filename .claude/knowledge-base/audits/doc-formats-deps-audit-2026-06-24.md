# Deps Audit: doc-formats

**Date:** 2026-06-24
**Mode:** plan-bound:doc-formats
**Verdict:** PASS
**Hard caps triggered:** (none)

## Summary
- 3 new optionalDependencies: `officeparser@7.2.1` (MIT), `papaparse@5.5.4` (MIT), `tesseract.js@7.0.0` (Apache-2.0)
- Vulnerabilities: 0 — `osv-scanner --lockfile=pnpm-lock.yaml` (full monorepo, post-install) → **"No issues found"** (exit 0)
- Per-package OSV API query at the resolved versions → clean (no advisories) for all three
- All permissive licenses; all latest

## Plan validation (Mode 2)

| Plan dep | Section | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|
| `officeparser` `^7.2.1` | NEW (optional) | yes | yes (rejected: mammoth+exceljs+pptx-lib = more deps; langchain = heavy) | OK |
| `papaparse` `^5.5.4` | NEW (optional) | yes | yes (rejected: hand-split csv — quoting edge cases) | OK |
| `tesseract.js` `^7.0.0` | NEW (optional) | yes | yes (rejected: native tesseract binding = system dep; cloud OCR = external API) | OK |

All three are `optionalDependencies` (install only what you use), lazy-imported. The tesseract wasm + trained-data model are runtime downloads, not an npm CVE surface.

## Next steps
1. No manifest fixes needed.
2. Proceed with `/plan-confidence doc-formats`.
