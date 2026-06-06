# Discover Edge Case Review — r4-api-documents-ingest-at-scale

**Date:** 2026-06-05
**Discovery plan analyzed:** `.claude/knowledge-base/discoveries/plans/r4-api-documents-ingest-at-scale-plan.md` (v1.1; prereqs executed)
**Research questions analyzed:** 7 (RQ1-RQ7) + cross-cutting
**Edge cases found:** 12 (MUST FIX: 2, SHOULD TEST: 5, DOCUMENT: 5)

## MUST FIX

### EC-1: `llama-index` clone is 827MB; risk of disk-pressure / slow-clone hits on operator first-run

- **Affected question:** Cross-cutting (prerequisites checklist + ADR D1)
- **Family:** Reference path
- **Scenario:** Operator runs the 6 `git clone --depth=1` commands in the order given. The first 5 finish in seconds (~125MB total). The 6th — `llama-index` — pulls 827MB. On constrained dev machines (laptops with <10GB free; CI runners with disk quotas; slow corporate networks) this hits disk-full mid-clone OR exceeds CI time budget.
- **Impact:** Prereqs step fails partway; operator must intervene; `/discover-execute` won't start.
- **Suggested fix:** Bump plan v1.1→v1.2: add `--filter=blob:none` to the llama-index clone (blobless partial clone; only fetches referenced blobs on Read). Reduces initial clone from 827MB to ~50MB. Update prerequisites checklist in ADR D1 block + note that the trade-off is that the first `Read` of a llama-index file pays network cost (acceptable since only 2 specific files are read per RQ4 method).

### EC-2: `osv.dev` referenced as supplement for CVE check but NOT in `discover-web-allowlist.txt`

- **Affected question:** RQ6 (Dependencies + CVE audit)
- **Family:** Citation
- **Scenario:** During `/discover-execute` of RQ6, halt-loop tries to supplement GitHub Advisories HTML-parsing with `osv.dev/list?q=pg-boss` (cleaner JSON API). Allowlist gate rejects the fetch because `osv.dev` is not seeded. Falls back to GitHub Advisories HTML only, which (per EC-RQ6-1 DOCUMENT below) has parser-fragility risk → false negatives on CVE detection.
- **Impact:** RQ6 answer may miss real CVEs that osv.dev would have surfaced. The blueprint's Dependency audit becomes weaker.
- **Suggested fix:** Bump plan v1.1→v1.2: add `osv.dev` to the allowlist seed (1 line in `discover-web-allowlist.txt` + 1 line in plan ADR D2 list).

## SHOULD TEST

### EC-3: RQ1's `Read directory tree` of `r2r/py/core/main/orchestration/` is vague — r2r's orchestration dir likely has 5+ files; method needs a focus criterion

- **Affected question:** RQ1 (r2r ingestion architecture)
- **Suggested halt-loop checkpoint:** Before reading individual orchestration files, run `ls .claude/knowledge-base/references/r2r/py/core/main/orchestration/` + select top-3 by import-frequency (Grep `from .orchestration` references in `py/core/main/services/` if exists, OR file size). Document the selection criterion in the iteration log so the answer is reproducible.

### EC-4: RQ2 packs TWO concerns (multi-tenancy AND idempotency) — risk of weakly answering both

- **Affected question:** RQ2 (AnythingLLM multi-tenancy + idempotency)
- **Suggested halt-loop checkpoint:** Before marking RQ2 `done`, verify the blueprint section has TWO sub-headings (Multi-tenancy + Idempotency) each with ≥1 file:line citation. If only one has evidence, RQ2 stays `in_progress` and time-budget extends or RQ2-b is deferred to follow-up discovery with explicit ADR.

### EC-5: RQ3 assumes the 3 libs converge on a comparable rate-limit primitive — they don't (pg-boss has concurrency only; BullMQ has token-bucket; Inngest has cloud-side throttle)

- **Affected question:** RQ3 (backpressure cross-lib)
- **Suggested halt-loop checkpoint:** RQ3's expected-answer "side-by-side table" should NOT assume convergence. Relax table headers to "primitive shape per lib" (concurrency-cap / token-bucket / cloud-throttled). If a lib has NO native primitive, the cell reads `not native — must layer externally` with a recommendation note.

### EC-6: RQ3 — Inngest is SaaS; its rate-limit semantics live in the cloud, not in the SDK source

- **Affected question:** RQ3 (Inngest portion)
- **Suggested halt-loop checkpoint:** If `Read .claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts` doesn't surface backpressure pattern, fall back to `WebFetch https://www.inngest.com/docs/functions/concurrency` + `https://www.inngest.com/docs/functions/throttling`. The plan already allowlists `www.inngest.com` so the fallback is gate-safe.

### EC-7: RQ5 — r2r tests may require Hatchet + Postgres container + 7+ deps to run; method "Read top 3 test files" surfaces fixtures but not orchestration overhead

- **Affected question:** RQ5 (integration test patterns)
- **Suggested halt-loop checkpoint:** After reading top-3 test files per project, ALSO read pytest `conftest.py` (r2r) + `docker-compose.test.yml` (if exists, both projects). Capture: (a) what services boot for the test; (b) how embeddings are stubbed vs real; (c) wall-clock cost of a single async-ingest test. Document in blueprint as part of RQ5 answer.

## DOCUMENT

### EC-8: r2r may use Hatchet (managed workflow service); pattern less transferable to our Node+Postgres stack

- **Accepted risk:** r2r's architecture answer in RQ1 may surface a managed-workflow-service pattern. Hatchet is a separate dependency r2r may pull in. We are NOT going to adopt Hatchet (Node+Postgres-only stack); transferability is interpretation-step. Blueprint MUST surface this caveat in RQ1 answer + Recommended pattern section MUST be normalized to "without managed workflow service" assumption.

### EC-9: AnythingLLM "multi-tenancy" is workspace-level (single-team-app shape), NOT collection-level (multi-customer SaaS shape) like ours

- **Accepted risk:** RQ2 may surface tenancy primitives that don't map cleanly to our `collection_id`-as-tenant-boundary model. Blueprint MUST note the model gap + emit a transferability score per finding (high / medium / low).

### EC-10: llama_index is library-style (in-process iterator), NOT distributed worker — partial-failure pattern may be exception-bubbles-up rather than DLQ/retry

- **Accepted risk:** RQ4 answer may be "llama_index uses Python `try/except` per stage; caller decides whether to retry" — that's NOT directly transferable to our async-worker model. Blueprint MUST add a normalization step ("how would this look in a worker context?") with explicit rationale.

### EC-11: GitHub Advisories HTML scraping via WebFetch is fragile; query result parsing may yield false negatives

- **Accepted risk:** EC-2 above adds osv.dev as supplement. EC-11 documents that GitHub Advisories alone is insufficient; osv.dev is the primary recommended source. RQ6 method order should be: osv.dev first, GitHub Advisories as confirmation.

### EC-12: `--depth=1` clones are floating-HEAD snapshots; if a ref maintainer pushes a refactor between now and `/discover-execute` running, paths cited may go stale

- **Accepted risk:** Plan v1.1 already encountered this exact failure mode (r2r services→providers refactor invalidated v1.0 paths). Accepting that further refactors may surface during execution. Per cycle-discover.md halt-loop checkpoint contract, the executor MUST verify each path resolves before reading. If a path goes stale mid-execution, the executor halts and asks operator. Acceptable risk; mitigation is the halt-loop itself.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|---|---|---|---|---|
| RQ1 r2r architecture | 2 | 0 | 1 (EC-3) | 1 (EC-8) |
| RQ2 AnythingLLM tenancy+idempotency | 2 | 0 | 1 (EC-4) | 1 (EC-9) |
| RQ3 backpressure cross-lib | 2 | 0 | 2 (EC-5, EC-6) | 0 |
| RQ4 llama_index partial-failure | 1 | 0 | 0 | 1 (EC-10) |
| RQ5 integration test patterns | 1 | 0 | 1 (EC-7) | 0 |
| RQ6 deps + CVE audit | 2 | 1 (EC-2) | 0 | 1 (EC-11) |
| RQ7 dev/CI shape | 0 | 0 | 0 | 0 |
| Cross-cutting | 2 | 1 (EC-1) | 0 | 1 (EC-12) |
| **Total** | **12** | **2** | **5** | **5** |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT

2 MUST FIX block `/discover-execute`:

1. **EC-1** — llama-index 827MB clone: bump plan v1.1→v1.2 with `--filter=blob:none` flag in clone command (~10 char change). Re-execute that single clone (operator deletes existing llama-index dir + re-runs blobless clone).
2. **EC-2** — osv.dev not allowlisted: add 1 line to `discover-web-allowlist.txt` + 1 line to plan ADR D2. Re-trip the allowlist load on next `/discover-execute` start.

5 SHOULD TEST surface as halt-loop checkpoints (plan v1.2 can list them in `## Halt-loop checkpoints` section or executor enforces by convention).

5 DOCUMENT items become caveats in the eventual blueprint (each RQ answer's "Transferability" sub-section per the standard execute output template).

After v1.1→v1.2 fixes, proceed to `/discover-plan-confidence`.
