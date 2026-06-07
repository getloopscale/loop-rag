# Review: r4-api-worker-pipeline-wiring (re-review post-absorption)

**Date:** 2026-06-07
**Branch:** develop (diff base `origin/main`)
**Plan:** `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.3 (attestation `f86242cd...`)
**Reviewers (spawned agents):** 6 — architecture · tests · wiring · cross-validation · domain-data-pipeline · domain-infrastructure
**Findings:** **46 total** — **BLOCKER: 0** · HIGH: 2 · MEDIUM: 9 · LOW: 8 · INFO: 27
**Verdict:** **NEEDS_FIXES** (loop back for v1.4 absorption batch)

> Verdict cap per `cycle-review.md § Verdicts`: "More than 2 HIGH → HALT unless every HIGH is explicitly dismissed with ADR-style rationale; **up to 2 HIGH with documented mitigation MAY emit READY_TO_MERGE**." We have exactly 2 HIGH but neither is yet mitigated — both are genuine defects with cheap fixes (each < 15 LoC). Honest verdict: NEEDS_FIXES, with v1.4 absorption batch following immediately.

---

## Why NEEDS_FIXES — the 2 HIGH cluster

Both HIGHs are partial-absorption defects from the v1.2 BLOCKER + v1.3 HIGH batches. The previous /review's recommended fixes were applied but each missed a narrow path:

### F-dom-inf-2026-06-07-2 — F-inf-2 catch lane has 2 leaks OUTSIDE the try

- **Severity:** HIGH (domain-infrastructure)
- **File:** `packages/api/src/worker.ts:184-192` (writes) + `:215-302` (try/catch scope)
- **Plan reference:** F-inf-2 absorption (BLOCKER → fixed in v1.2)
- **Evidence:** The pending→processing transition at line 184 (`docsRepo.update`) AND the first webhook write at lines 185-192 sit OUTSIDE the `try` block. If either throws:
  1. (line 184) → no processing→failed write fires; the doc stays in 'pending' forever (`POST /retry` won't help — it depends on the 'failed' lane the catch was meant to materialize)
  2. (lines 185-192) → the doc DID transition to 'processing' in the DB but the handler re-throws and the catch is never entered; row stuck in 'processing' until manual recovery
- **Recommended action:** Extend the `try` scope to cover the pending→processing write + the first webhook write. The original v1.2 absorption stopped the try at the stage loop — should have started it at the entry transitions.

### F-dom-pipe-NEW-1 — silent fake-ready resurfaces in the worker path

- **Severity:** HIGH (domain-data-pipeline)
- **Files:** `packages/api/src/worker-stage-executor.ts:139` + `packages/api/src/server/handlers/documents.ts:239`
- **Plan reference:** Plan v1.2 Goal renegotiation line 28 — slice's measurable closure is integration-level `chunks+embeddings > 0`; Risk 7 (F-pipe-6/15 — placeholder fake-ready) is the central failure mode this slice exists to eliminate.
- **Evidence:** `packages/rag/src/pipeline/stages/chunk-stage.ts:9-11` explicitly says "zero chunks is an error" semantics live in the orchestrator. `ingest.ts` honors this with an empty-vectors guard. But `worker-stage-executor.ts` does NOT — the parsing branch passes the chunked envelope through unchecked, and `handlers/documents.ts` accepts empty `body.content`. End-to-end: `POST /v1/documents/raw {content: ""}` → handler accepts → worker runs → status='ready' with 0 chunks/0 embeddings. That is precisely the silent fake-ready failure mode the slice exists to eliminate.
- **Recommended action:** Either (a) add a zero-fragment check in `worker-stage-executor.ts:140` (after `chunkStage` returns; throw → handler catches → transitions to 'failed'), OR (b) validate empty `body.content` at the handler entry (`handlers/documents.ts:POST /raw`) returning 400 before ever enqueuing the job. Either closes the regression of the central slice purpose.

---

## Findings summary by severity

| Severity | Count | Delta vs 2026-06-06 |
|---|---|---|
| BLOCKER | 0 | **−7** ✅ |
| HIGH | 2 | **−12** |
| MEDIUM | 9 | −7 |
| LOW | 8 | 0 |
| INFO | 27 | −1 |
| **TOTAL** | **46** | **−27** |

Per agent:

| Agent | BLOCKER | HIGH | MEDIUM | LOW | INFO | Total | Verdict (own) |
|---|---|---|---|---|---|---|---|
| architecture | 0 | 0 | 2 | 2 | 18 | 22 | READY_TO_MERGE-with-caveats |
| tests | 0 | 0 | 1 | 2 | 3 | 6 | READY_TO_MERGE |
| wiring | 0 | 0 | 1 | 1 | 1 | 3 | READY_TO_MERGE |
| cross-validation | 0 | 0 | 0 | 0 | 3 | 3 | READY_TO_MERGE (clean) |
| domain-data-pipeline | 0 | 1 | 2 | 1 | 1 | 5 | NEEDS_FIXES (1 HIGH) |
| domain-infrastructure | 0 | 1 | 3 | 2 | 1 | 7 | NEEDS_FIXES (1 HIGH) |
| **TOTAL** | **0** | **2** | **9** | **8** | **27** | **46** | **NEEDS_FIXES** |

---

## MEDIUM findings (9 — selected, others linked)

### F-arch-06: `worker.ts` now 515 LoC, breaches plan's ≤ 500 LoC budget
- File: `packages/api/src/worker.ts:515`
- Plan reference: Global DoD line 1298 — "File-size budget respected (every new/changed file ≤ 500 LoC per .claude/rules/architecture.md)"
- Recommended action: Either split via follow-up slice `r4-api-worker-handler-boot-split` OR amend plan to record the breach + rationale (same pattern as F-xval-5 for ingest.ts).

### F-arch-07: prior F-arch-12 "accepted" without backlog tracking
- File: `packages/api/src/worker.ts:101` (PipelineCtx unknown + 2 casts at executor)
- Recommended action: Convert "accepted" to backlog item `r4-api-worker-pipeline-ctx-typed-envelopes` OR fix in this slice's continuation (~10 LoC change).

### F-dom-inf-2026-06-07-1: terminology error — "pg-boss DLQ" doesn't exist in v10
- Files: `packages/api/src/worker.ts` + `packages/api/src/server/lib/queue.ts` comments
- Recommended action: 6-line comment patch replacing "DLQ" → "failed-state retention" (pg-boss v10 jobs land in 'failed' state, not a DLQ).

### F-dom-inf-2026-06-07-3: `clearInterval` in `finally` runs AFTER catch's failed-state-transition writes
- File: `packages/api/src/worker.ts`
- Evidence: `finally { clearInterval(pollTimer) }` runs LAST. While `catch` is awaiting the failed-state transition + webhook write, a poll tick can race for the same pg-pool connection slot.
- Recommended action: Move `clearInterval(pollTimer)` to the very top of `catch` (before the failed-state transition writes).

### F-dom-pipe-NEW-2: missing EMBEDDINGS_DIM parity guard in worker path
- File: `packages/api/src/worker-stage-executor.ts`
- Evidence: `ingest.ts` has parity guard before STORE; worker-stage-executor.ts does not. If a future embedder switch produces wrong dims, only pgvector schema CHECK catches it (late, expensive).
- Recommended action: Add a `vectors[0].length !== EMBEDDINGS_DIM` check in the embedding branch.

### Other MEDIUM (F-tests-r2-1, F-wire-7, F-dom-inf-2026-06-07-4, F-dom-pipe-NEW-3)
Full enumeration in `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/findings/*.yaml`.

---

## LOW / INFO (35 — advisory)

Cosmetic + observation-style (test naming "and" patterns, dead `seedDocument` helper, dynamic-import circular hazard naturally resolved by F-arch-06 split, etc.).

---

## Cross-validation summary

| Status | Count | Notes |
|---|---|---|
| Plan tasks declared (baseline + v1.2/v1.3 absorption + MEDIUM triage) | 35 | T0.1 + T1.1-T1.4 + T2.1-T2.3 + T3.1-T3.4 + T4.1 + T5.1-T5.3 + T6.1-T6.3 + 5 v1.2 + 9 v1.3 + 2 MEDIUM |
| Fully implemented | 33 | |
| Partial — accepted with rationale | 2 | F-xval-5 (ingest.ts 144 LoC); T5.3 sub-case 5 (Option B Goal renegotiation) |
| Missing | 0 | |
| Diverged | 0 | |

Plan drift: 2 amendments (v1.1 → v1.2 → v1.3) — each documented inline; no silent contract violations.

---

## Quality gates summary

- `pnpm -r typecheck`: **PASS**
- `pnpm -r lint`: **PASS** (0 warnings)
- `pnpm --filter @usetheo/rag-api test`: **PASS** — 17 files / 159 tests + 2 todos
- `pnpm --filter @usetheo/rag test`: **PASS** — 303 tests
- `pnpm --filter @usetheo/rag test:integration` (with `THEORAG_PG_URI`): **PASS** — 32 files / 235 + 4 skipped
- `pnpm --filter @usetheo/rag-api test:integration` (with `THEORAG_PG_URI`): **PASS** — 5 files / 28 tests
- `pnpm --filter @usetheo/rag-api dogfood-run` (SLICE_SLUG + THEORAG_PG_URI): **DOGFOOD_PASS_WITH_CAVEATS** (89) — Goal renegotiation honest per v1.2 Option B
- `/code-quality`: **PASS** (score 100)
- `validate.py overall_status`: **PARTIAL** — 4 PASS, 1 WARN (dogfood_run env-only), 2 SKIP (coverage / wiring_triad — pre-existing infrastructure)

---

## Spawned agents (audit trail)

- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/architecture.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/tests.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/wiring.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/cross-validation.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/domain-data-pipeline.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-07/domain-infrastructure.md`

Each emitted a YAML finding file at `findings/*.yaml` in the same directory.

---

## Handoff decision

**Verdict: NEEDS_FIXES** — loop back for v1.4 absorption batch.

Per `cycle-review.md § Verdicts`: 2 HIGH without documented mitigation → does NOT meet the "≤ 2 HIGH with documented mitigation MAY emit READY_TO_MERGE" criterion. Both HIGHs are cheap fixes (< 30 LoC total) so the right action is absorb-and-recheck.

**Recommended absorption plan** (estimated 1-2 hours):

1. **F-dom-inf-2026-06-07-2** — Extend `worker.ts` `try` block to cover the pending→processing transition writes (lines 184-192). Move `clearInterval(pollTimer)` from `finally` to the top of `catch` (closes F-dom-inf-2026-06-07-3 as well).
2. **F-dom-pipe-NEW-1** — Add empty `body.content` validation at `handlers/documents.ts:POST /raw` (returns 400 before enqueue). Alternative: add zero-fragment guard at `worker-stage-executor.ts:140` (throws → handler catches → 'failed'). Pick the handler validation; it's cheaper + matches HTTP semantics.
3. **F-dom-inf-2026-06-07-1** — 6-line comment patch: "pg-boss DLQ" → "failed-state retention" across `worker.ts` + `queue.ts`.
4. **F-dom-pipe-NEW-2** — Add `EMBEDDINGS_DIM` parity guard in worker-stage-executor.ts embedding branch.
5. **F-arch-06** — Amend plan v1.3 → v1.4 honestly documenting `worker.ts` 515 LoC breach (defer split to backlog `r4-api-worker-handler-boot-split`).
6. **F-arch-07** — Add backlog entry `r4-api-worker-pipeline-ctx-typed-envelopes` (tracks the prior "accepted" trade-off).

Remaining MEDIUM (4 items) + LOW (8) + INFO (27) acceptable as PR-description caveats per cycle-review.md.
