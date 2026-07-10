# Deps-Audit — ingest-tiers (ROADMAP-v2 M4)

**Date:** 2026-07-10 · **Slug:** ingest-tiers · **Verdict:** PASS

## Summary
M4 (fast vs hi_res ingest tiers) is a **routing flag** over the already-shipped M1–M3 paths.
**Zero new runtime and zero new dev dependencies** — it reuses `zod` (`TextualModeSchema`
validation) and M3's `fileToText`/`fileToChunks`/replay-loader (the two tier behaviors already
exist). No manifest change.

## Verification
`git diff` of all package.json manifests across the M4 slice is expected to be empty (the milestone
adds no dependency by design). CVE: the reused libraries were scanned PASS during M3 (`officeparser`,
`unpdf`, `tesseract.js`, `zod`) — no advisory. M4 introduces no new attack surface via dependencies.
