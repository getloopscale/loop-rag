# Edge Case Review — r4-api-worker-pipeline-wiring

**Date:** 2026-06-06
**Plan:** `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.0
**Reviewer mode:** pragmatic (KISS prevails; flag only realistic risks; each MUST FIX ≤3 lines of code or ≤1 sentence of plan change)
**Tasks analyzed:** 13 (T0.1 / T1.1-T1.4 / T2.1-T2.3 / T3.1-T3.4 / T4.1 / T5.1-T5.3 / T6.1-T6.3)
**Edge cases found:** 17 (MUST FIX: 5, SHOULD TEST: 6, DOCUMENT: 6)

---

## MUST FIX (5)

### EC-1: Poll callback can throw on transient DB error → polling halts silently
- **Affected task:** T3.2 (AbortController + setInterval(500) status poll)
- **Family:** Resource / Error handling
- **Scenario:** Background `setInterval(500)` callback does `await deps.docsRepo.get(docId)`. If pg has a transient blip (connection drop, statement timeout during a slow query under load), the `get()` rejects → callback throws → unhandled promise rejection. Depending on Node version + handler shape, the interval may continue to fire but the AbortController never gets triggered for THIS job → embedder runs to completion paying full OpenAI cost for a doc that may have been marked `deleting` seconds ago.
- **Impact:** Mid-stage cancellation (F-dom-8 absorbed) silently disabled on the worst day (when pg is under stress). Defeats the purpose of the slice's main safety feature.
- **Suggested fix:** Wrap the poll callback in `try { ... } catch (err) { deps.logger.error({err, docId}, 'status poll error; continuing'); }` so the interval stays alive but transient errors don't disable abort. (~3 lines)

### EC-2: Poll observes `get(docId) === undefined` (doc deleted) but does NOT abort
- **Affected task:** T3.2
- **Family:** State / Concurrency
- **Scenario:** DELETE handler calls `deleteAtomic(id, true)` which TRANSITIONS to `deleting` + DELETEs the row in one tx. There's a window (microseconds) between the worker entering `embedStage` (with cached doc reference) and the DELETE completing. After DELETE, the poll's next tick calls `get(docId)` which returns `undefined` (row gone) — the current plan reads `if (fresh?.status === 'deleting') controller.abort()` which DOES NOT match `undefined`. Abort never fires. Embedder finishes the batch and storeStage hits FK 23503 (related to EC-3).
- **Impact:** Cost burn on cancelled doc + ungraceful error path on storeStage.
- **Suggested fix:** Treat `undefined` as `deleting` semantically — `if (fresh === undefined || fresh.status === 'deleting') controller.abort()`. (~1 line edit in T3.2 Deep Dives)

### EC-3: `storeStage` raises 23503 on FK-violated `documents.id` when row was deleted mid-job
- **Affected task:** T1.4 (storeStage)
- **Family:** State / Race / Error handling
- **Scenario:** After EC-2 race window (or independently, if a collection DELETE cascades to documents during embedding), `storeStage` runs `INSERT INTO chunks (document_id, ...)` and pg raises 23503 foreign-key violation. Current plan does NOT handle this; the orchestrator catches it as a generic error and re-throws → worker writes `documents.status='failed'` → BUT the row no longer exists, so the UPDATE is a no-op. Eventually pg-boss puts the job in DLQ with a 23503 message that operators can't correlate to a doc.
- **Impact:** DLQ noise; operator sees "ingest_document failed: 23503" without correlation; not data corruption.
- **Suggested fix:** In `storeStage` BEGIN/COMMIT block, catch 23503 on chunks INSERT specifically via existing `isForeignKeyViolation(err, 'chunks_document_id_documents_id_fk')` from `pg-errors.ts`; treat as "doc deleted during ingest — abort cleanly" → ROLLBACK + return a sentinel `{chunk_count: 0, embedding_dim: 0, aborted: true}`. Orchestrator skips the final `status='ready'` transition when `result.aborted === true`. (~5 LoC; uses existing isForeignKeyViolation helper)

### EC-4: `doc_id` runtime guard accepts whitespace-only string
- **Affected task:** T2.2 (IngestInput.doc_id required + runtime guard)
- **Family:** Input validation
- **Scenario:** Plan's runtime guard reads `if (typeof input.doc_id !== 'string' || !input.doc_id)`. `!input.doc_id` is `false` for `'   '` (any non-empty string is truthy). A caller passing whitespace-only id silently proceeds; storeStage attempts INSERT with `document_id = '   '` → 23503 FK violation (no row has that id) → error path. Worse: in a fuzzed-input scenario, this is the cheap way to trigger the EC-3 path on demand.
- **Impact:** Garbage-in propagation; cheap DoS vector that fills DLQ with 23503 entries.
- **Suggested fix:** Change guard to `if (typeof input.doc_id !== 'string' || input.doc_id.trim().length === 0)`. (~1 LoC)

### EC-5: Worker `executeStage` switch has no default branch
- **Affected task:** T3.1 (worker.ts executeStage switch)
- **Family:** Boundary / Format
- **Scenario:** Plan T3.1 Deep Dives describes `switch(stage) { case 'parsing': ... case 'embedding': ... case 'storing': ... }`. If a future code path (or a bug in `nextStage()` / IngestStage type) passes an unknown stage name, switch falls through silently — `executeStage` returns `undefined` (no return statement hit), worker's STAGES loop thinks the stage succeeded with `outputRef=undefined`, writeCheckpoint persists a row with null outputRef for a stage that didn't run. Hidden corruption.
- **Impact:** Silent skip of a stage; doc reaches `status='ready'` without chunks/embeddings.
- **Suggested fix:** Add `default: throw new Error(\`executeStage: unknown stage \${stage}\`);` arm — fail-fast loud. (~1 LoC)

---

## SHOULD TEST (6)

### EC-6: `embedStage` should reject embedder returning shorter vectors array than fragments
- **Affected task:** T1.3 (embedStage)
- **Suggested test:** `test_embedStage_throws_when_embedder_returns_partial_vectors` — stub embedder returns `[v1, v2]` for 5 fragments; embedStage must throw an error referencing the parity invariant. Currently T1.3 RED includes "one vector per fragment (length parity invariant)" but the wording is ambiguous on whether this is happy-path or also handles short returns. Make the negative case explicit.

### EC-7: Verify `clearInterval` runs on ALL exit paths (normal, throw, abort)
- **Affected task:** T3.2 (AbortController + setInterval lifecycle)
- **Suggested test:** `test_handler_clears_interval_when_stage_throws` + `test_handler_clears_interval_when_aborted` + `test_handler_clears_interval_on_normal_completion`. Each test asserts the timer object passed to `setInterval` was the same one passed to `clearInterval` after the handler returned/threw. Catches the case where someone refactors the try/finally and inadvertently leaks intervals.

### EC-8: `storeStage` second-run RETURNING ids are byte-equal to first-run
- **Affected task:** T1.4 (storeStage)
- **Suggested test:** `test_storeStage_second_run_returns_identical_chunk_ids` — assert `JSON.stringify(secondRun.chunk_ids) === JSON.stringify(firstRun.chunk_ids)`. Plan has a similar integration scenario but it doesn't explicitly compare arrays element-by-element; weaker assertion may hide cases where order differs but counts match.

### EC-9: Poll handles non-`deleting` non-`processing` terminal states gracefully
- **Affected task:** T3.2
- **Suggested test:** `test_poll_skips_abort_on_terminal_status_ready_or_failed` — set up doc with `status='ready'` (or `status='failed'`); poll observes terminal state; `controller.abort()` is NOT called; handler completes without abort signal interfering with downstream stages. Without this test, a misbehaving previous worker run that left a doc in `'failed'` could trigger an abort on the current run for a different doc id (unlikely but possible if id reuse).

### EC-10: `ingestImpl` defensive dim-mismatch guard handles empty `vectors[]`
- **Affected task:** T2.1 (ingestImpl thin orchestrator)
- **Suggested test:** `test_ingestImpl_throws_PipelineError_on_empty_embedder_response` — embedder returns `[]`; current dim-mismatch guard reads `vectors[0]!.length` which throws TypeError on empty access. Should be PipelineError with clear context, not TypeError. Tighten the guard: `if (vectors.length === 0 || vectors[0].length !== EMBEDDINGS_DIM) throw new PipelineError(...)`.

### EC-11: Dogfood sub-case 5 emits clear timeout reason when polling exhausts 30s budget
- **Affected task:** T5.3 (dogfood s002 sub-case 5)
- **Suggested test:** `test_dogfood_subcase5_timeout_reports_status_at_failure` — when status stays `processing` past 30s, the sub-case's `error` field MUST include "polling exhausted; last observed status=processing" so operator can debug. Otherwise the failure surfaces as a generic "assertion failed" without context, which is the kind of thing that wastes an hour in production.

---

## DOCUMENT (6)

### EC-12: lib stages trust `doc_id` to refer to an existing row
- **Accepted risk:** Per ADR D4, api handler is the sole owner of documents row creation. Lib stages have NO way (and should NOT have) to validate row existence cheaply — that would be a SELECT-before-INSERT pattern that doubles round-trips. If a buggy caller passes a non-existent `doc_id`, storeStage hits FK 23503 loudly. EC-3 handles this gracefully. No additional code needed in lib.

### EC-13: Dogfood sub-case 5 cost cap honored via existing `DOGFOOD_USD_CAP` env
- **Accepted risk:** `dogfood-run-golden-rule.md § 2` already defines `DOGFOOD_USD_CAP` semantics (emits `DOGFOOD_PASS_WITH_CAVEATS` when run cost > cap). The runner's existing instrumentation applies; this slice doesn't need new cap logic. Operator sets `DOGFOOD_USD_CAP=$0.10` to bound a single dogfood-run.

### EC-14: AbortController.abort() called multiple times during fast status transitions is safe
- **Accepted risk:** Web spec — `AbortController.abort()` is idempotent. Calling it twice = no-op for the second call. The `setInterval` poll may observe `deleting` on two consecutive ticks before the embedder unwinds; both calls are benign.

### EC-15: Concurrent `storeStage` on same `doc_id` serializes via Postgres unique idx
- **Accepted risk:** Worker contract is one-active-job-per-doc (pg-boss `singletonKey: docId` is NOT set today but EC-15 is moot under EC-4 single-worker MVP cap). If somehow two storeStage calls hit the same doc simultaneously, they serialize on `(document_id, index)` UNIQUE idx — one writes, the other observes ON CONFLICT path. Acceptable per ADR D5.

### EC-16: Background poll adds ~2 SELECT/sec per active job under EC-4 single-worker cap
- **Accepted risk:** Already in plan's Accepted Risks (Risk 3). With single-worker MVP (R4.1.3 EC-4), max active jobs is 1 → 2 SELECT/sec on `documents.id` PK lookup is trivial load. Backlog `r4-api-worker-horizontal-scale` revisits with Postgres NOTIFY/LISTEN substitute.

### EC-17: Embedder vector dimension mismatch (e.g., 1535 instead of 1536) caught at orchestrator boundary
- **Accepted risk:** `ingestImpl` retains the existing dim-mismatch defensive guard between embedStage and storeStage (per T2.1 Deep Dives). pgvector column rejects wrong-dim inserts at the DB level too as a belt-and-suspenders. No additional check in storeStage itself.

---

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T1.1 (parseStage) | 0 | 0 | 0 | 0 |
| T1.2 (chunkStage) | 0 | 0 | 0 | 0 |
| T1.3 (embedStage) | 2 | 0 | 1 (EC-6) | 1 (EC-13) |
| T1.4 (storeStage) | 4 | 1 (EC-3) | 1 (EC-8) | 2 (EC-15, EC-17) |
| T2.1 (ingestImpl orchestrator) | 2 | 0 | 1 (EC-10) | 1 (EC-12) |
| T2.2 (doc_id guard) | 1 | 1 (EC-4) | 0 | 0 |
| T2.3 (in-tree consumers) | 0 | 0 | 0 | 0 |
| T3.1 (worker switch) | 1 | 1 (EC-5) | 0 | 0 |
| T3.2 (AbortController + poll) | 5 | 2 (EC-1, EC-2) | 2 (EC-7, EC-9) | 1 (EC-14) |
| T3.3 (tokenBucket relocate) | 0 | 0 | 0 | 0 |
| T3.4 (listCompletedStages removal) | 0 | 0 | 0 | 0 |
| T4.1 (boot gate removal) | 0 | 0 | 0 | 0 |
| T5.1 (worker-pipeline integration) | 0 | 0 | 0 | 0 |
| T5.2 (abort integration) | 0 | 0 | 0 | 0 |
| T5.3 (dogfood sub-case 5) | 1 | 0 | 1 (EC-11) | 1 (EC-16) |
| T6.x (docs) | 0 | 0 | 0 | 0 |
| **TOTAL** | **17** | **5** | **6** | **6** |

**Verdict:** **PLAN NEEDS ADJUSTMENT** — 5 MUST FIX items must be absorbed into v1.0 → v1.1 before `/plan-confidence` re-scores. Each fix is ≤5 LoC or ≤1 plan-edit; total absorption effort < 30 min.

### Absorption checklist for v1.0 → v1.1

- [ ] **EC-1** — T3.2 Deep Dives: add `try/catch` wrapper to poll callback with logger.error + continue
- [ ] **EC-2** — T3.2 Deep Dives: change abort condition to `fresh === undefined || fresh.status === 'deleting'`
- [ ] **EC-3** — T1.4 Deep Dives + Tasks: add 23503 FK catch in storeStage BEGIN/COMMIT; return `{aborted: true}` sentinel; T2.1 orchestrator skips final status transition when aborted
- [ ] **EC-4** — T2.2 Deep Dives: change runtime guard to `doc_id.trim().length === 0`
- [ ] **EC-5** — T3.1 Deep Dives: add `default: throw new Error(...)` in switch

### SHOULD TEST absorption (T-level test additions)

- [ ] EC-6 → T1.3 TDD adds explicit negative-parity test
- [ ] EC-7 → T3.2 TDD adds 3 clearInterval verification tests
- [ ] EC-8 → T1.4 integration TDD strengthens equality assertion
- [ ] EC-9 → T3.2 TDD adds terminal-status poll test
- [ ] EC-10 → T2.1 TDD adds empty-vectors guard test
- [ ] EC-11 → T5.3 TDD asserts timeout error message format

### DOCUMENT absorption (Accepted Risks section additions)

EC-12, EC-13, EC-14, EC-15, EC-16, EC-17 — add to plan's `## Accepted Risks` as Risk 6-11 (or absorb into existing risks where overlap exists; e.g., EC-16 is already Risk 3).
