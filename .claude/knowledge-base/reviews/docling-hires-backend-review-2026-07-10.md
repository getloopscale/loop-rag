# Review: docling-hires-backend (ROADMAP-v3 M4 — two-tier PDF hi_res)

**Date:** 2026-07-10
**Reviewers (spawned agents):** 2 lenses — (architecture + wiring + domain) and (tests + cross-validation)
**Findings:** 3 CRITICAL (all found by the cross-validation lens, all RESOLVED in-loop), 0 outstanding
**Verdict:** READY_TO_MERGE (after the review-fix)

## Disagreement protocol — the review caught a real bug

The two lenses **disagreed**: the architecture lens returned CLEAN / approved; the cross-validation lens
found **3 CRITICAL** issues. Per honesty (Rule 3) the disagreement was **independently verified, not
trusted** — and the cross-validation lens was **RIGHT**:

- I had relied on vitest's `Type Errors no errors` line, which only typechecks `*.test-d.ts`. Running the
  real `pnpm --filter @usetheo/rag typecheck` (tsc over all src) confirmed the failure the cross-validation
  agent flagged. This is exactly why review disagreements are verified, not adjudicated by vote.

## CRITICAL findings (all RESOLVED)

### F-1: `mapDoclingToChunks` built `LoadedChunk` with `meta: {}` — missing required `sourceUri`/`chunkIndex` (tsc TS2739)
- **Severity:** CRITICAL → resolved. `LoadedChunkMeta.sourceUri` + `chunkIndex` are REQUIRED
  (`packages/core/src/domain/loaders/types.ts`); the pure mapping produced incomplete metas → `tsc` failed
  (masked by vitest's narrower test-d typecheck).
- **Fix:** `mapDoclingToChunks` now returns a loader-agnostic `DoclingChunk` (text + optional type/table);
  `createDoclingLoader.load` enriches `sourceUri` + monotonic `chunkIndex` when yielding — the standard
  loader contract. Commit `fix(loaders): M4 review — docling chunks enrich sourceUri/chunkIndex`.

### F-2: unused `_opts` in `createDoclingLoader.load` → lint error
- **Severity:** CRITICAL (CI blocker) → resolved. The fix consumes `opts.sourceUri` for enrichment (F-1),
  so the parameter is now used.

### F-3: no test asserted the loader satisfies the LoadedChunk contract (sourceUri/chunkIndex)
- **Severity:** CRITICAL (test gap that let F-1 through) → resolved. Added
  `test_loader_enriches_chunks_with_sourceUri_and_chunkIndex` asserting sourceUri + monotonic chunkIndex on
  every yielded chunk.

## What both lenses agreed on (verified correct)

- **DIP / boundary:** `pdf-tables.ts` / `docling-map.ts` / `docling-types.ts` import no docling/HTTP
  (grep = 0); HTTP only in `docling-loader.ts` (client) + `file-to-text.ts` (composition root).
- **Tier routing:** docling gated on `!textOnly && mime==='application/pdf' && doclingConvert!==undefined`;
  fail-soft degrade to the default on docling failure (document never lost); byte-for-byte unchanged when
  `THEORAG_DOCLING_URL` is unset.
- **Geometry (tier-1):** conservative false-positive guards (prose / 2-row blocks NOT tables); table items
  removed from the text stream (no duplication); async docling lifecycle (submit→poll→result) correct with
  typed errors.
- **Honesty:** the heuristic ceiling (borderless tables → escalate to opt-in docling) is stated, not
  over-asserted; zero new npm dependency.

## Quality gates (post-fix)

- `pnpm --filter @usetheo/rag test`: 95 files, **701 passed**, 0 type errors. `pnpm --filter @usetheo/rag typecheck`: **PASS**. API typecheck + lint: **PASS**. Core lint: **PASS**.
- API contract (`file-to-text`): 26/26 (docling used-when-configured / fail-soft-degrade / unchanged-when-unconfigured). Integration: hi_res real-PDF (uber 10-K) coherent; docling smoke SKIPs cleanly.
- `/code-quality`: PASS. Wiring triad complete; zero dead exports; zero new dependency.

## Handoff

**READY_TO_MERGE.** The 3 CRITICAL typecheck/lint/contract bugs the cross-validation lens caught are fixed
+ re-verified (core & API typecheck + lint green, 701 tests). Proceed to `/release`.
