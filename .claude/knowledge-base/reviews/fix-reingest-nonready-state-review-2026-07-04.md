# Review: fix-reingest-nonready-state (issue #74)

**Date:** 2026-07-04
**Reviewers:** 3 parallel specialists (concurrency, architecture/tests, cross-validation) + 1 adversarial re-review (worker fencing) + 1 adversarial re-verify (catch-lane fix)
**Slice:** `3a4b3c6` → `(impl summary)` on `develop`
**Verdict:** READY_TO_MERGE

## Verdict trail

The change was reviewed in depth because legalizing the `processing→pending` re-ingest edge introduced concurrency surface. Two adversarial rounds each found a real HIGH defect; both were fixed and re-verified.

| Round | Finding | Severity | Resolution |
|---|---|---|---|
| 1 (3 agents) | Core transition-500 + stuck-in-pending fix confirmed correct; CONC-01 (stale worker races fresh job → doc corrupted to `failed`) | HIGH | Fixed: worker job-id fencing (entry stamp + stage/poll abort + fenced final CAS + catch ownership) |
| 1 | CONC-02 (cancel-failure strands the doc) | MEDIUM | Fixed: `tryCancelActiveJob` best-effort; always enqueue |
| 1 | CONC-03 (PUT /file un-aligned re-ingest path) | MEDIUM | Fixed the shared #74 defect (deleting fail-fast); filed **#76** for the #71-CAS parity gap |
| 1 | CONC-04, AT-4/5/6 | LOW/INFO | Documented / corrected (AT-4 reverted — the "dead else" is lint-required) |
| 2 (adversarial re-review) | CONC-01-RESIDUAL (catch lane marks a re-ingested doc `failed` in the reset window, because the reset preserved `job_id`) | HIGH | Fixed: the re-ingest reset now **clears `job_id`** (`reingestMetadata`); the worker catch lane requires **exact** ownership (`curJid === job.id`), no null-tolerance |
| 3 (adversarial re-verify) | — | — | **FIX_CORRECT** — the original reproduction no longer fires; F-arch-pass2-1 entry-throw preserved; no new hole; convergence to exactly one completion holds |

## What the review confirmed correct (round 1)

- `assertTransition` is the single enforcement point, genuinely shared by both stores; removing `_validateStateTransition` dropped no coverage (migrated to the state-machine test + the new in-memory fidelity test).
- In-memory fidelity restored with the correct async-reject contract + identical error shape/ordering to PG.
- Handler `deleting` fail-fast is a proper boundary validation; extractions are thin.
- Tests are real (edge + typed-negative), non-empty `job_id` asserted, EC-4 concurrency, deterministic.

## Residuals (INFO/LOW — documented, accepted)

- **CONC-01 double-window** (INFO): entry-throw before the enqueuer stamps `job_id` → `{pending, null}` → not marked `failed` → stalls `pending`. Needs two coinciding rare races; recoverable via a fresh re-ingest; not corruption.
- **CONC-01 dup-chunks** (LOW, carryover): a re-ingest landing mid-`storing` can let a stale job write chunks the fresh job re-writes — retrieval-quality noise, not a stuck state; bounded by the 500ms status poll + the store stage's abort-awareness.

## Cross-validation — every plan task + ADR + edge case MET

T1.1 (reset edges + in-memory fidelity), T2.1 (always-enqueue + deleting fail-fast), T3.1 (real-PG proof) each map to passing tests; ADR-1/2/3 implemented; EC-1..EC-4 each proven. Declared deviation (`{status,jobId}` CAS shape) honest. Governance clean: consumer-written `#74` CHANGELOG entry, no `main` commits, no `Co-Authored-By`.

## Quality gates

- unit+contract 870 passed | 3 todo; integration 118 passed (real pgvector); typecheck 0; lint 0 errors; `/code-quality` PASS.

## Handoff decision

**READY_TO_MERGE** — the re-ingest of a non-`ready` document now ends in `pending` with exactly one fresh job for every source state (never a 500, never stuck), `deleting` is a typed 409 on all three re-ingest paths, and the concurrency race the transition-legalization introduced is fenced at the worker and adversarially re-verified `FIX_CORRECT`. Two HIGH findings from two adversarial rounds were each fixed and re-verified; residuals are INFO/LOW and documented. Follow-up #76 filed for the pre-existing PUT /file CAS-parity gap.
