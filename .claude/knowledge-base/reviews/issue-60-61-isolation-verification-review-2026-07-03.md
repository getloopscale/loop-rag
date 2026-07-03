# Review: #60 + #61 tenant-isolation verification

**Date:** 2026-07-03
**Reviewers (spawned agents):** 2 — security/tests, cross-validation
**Slice:** `94d287b` (ADR + CHANGELOG) → `9e7d186` (behavioral test) → ADR evidence pointer fix on `develop`
**Verdict:** READY_TO_MERGE

## Honesty framing (Rule 3)

#60 (store-layer `workspace_id` backstop) and #61 (retriever 2nd layer) were **already implemented, tested, reviewed READY_TO_MERGE, and released in prior cycles** — #60 in rc.50–52 (commit `23f67d8`), #61 via PR #62 (commit `2fb0414`). The issues were simply never closed. **Re-implementing would have been re-work** (forbidden). This slice therefore (a) closed the one genuine loose end — the stale ADR 0005 invariant-2 caveat, an explicit #60 acceptance criterion — and (b) closed the one genuine test gap: #61's acceptance demanded a *behavioral* cross-tenant regression test, but only *SQL-shape* unit tests existed. Both are legitimate completions, not fabricated re-work; cross-validation independently confirmed the code predates this session.

## Findings summary

| Severity | Count | Disposition |
|---|---|---|
| BLOCKER / HIGH / MEDIUM | 0 | — |
| LOW | 1 | filed as #73 (CI gap, out of scope) |
| INFO | 1 | fixed (ADR evidence pointer) |

## What was verified (with executed evidence)

| Criterion | Status | Evidence |
|---|---|---|
| #60(a) store reads scoped by `workspace_id` at SQL | MET | `chunks-store-pg.ts:73`, `elements-store-pg.ts`, `checkpoints-store-pg.ts:95` |
| #60(b) cross-tenant store fetch returns empty (handler bypassed) | MET | `workspace-store-backstop.integration.test.ts` — **5 green** vs real PG |
| #60(c) ADR 0005 parity note updated | MET | ADR row 2 caveat closed (`94d287b`) |
| #61(a) both retrievers filter by `workspace_id` at SQL, wired from Principal | MET | `keyword-retriever.ts:82` + `vector-retriever.ts:139`; `retrievals.ts:239` + `answers.ts:316` |
| #61(b) behavioral cross-tenant retrieval returns nothing (handler bypassed) | MET | `retriever-workspace-isolation-pg.integration.test.ts` (`9e7d186`) — **2 green** vs real PG |

## Security review — mutation-tested (SEC_CLEAN)

The security reviewer did not trust the green suite — it ran **mutation experiments**:
- **Baseline:** 2/2 green.
- **Mutation A** (predicate removed, bind kept): both tests FAIL (fails closed).
- **Mutation B** (clean refactor dropping vector predicate + bind): the cross-tenant call **leaked exactly 1 row** (`expected length 0, got 1`) — the test caught the exact regression it guards. Repo restored + rebuilt.

This proves the behavioral test is a **genuine, non-vacuous regression guard**: the owner positive-control assertion proves the seed is real; the cross vs owner calls differ only in `workspaceId`; and the shared-collection design means removing the `#61` predicate makes it fail closed. Both vector and keyword covered. Determinism confirmed (stub embedder, `setupCleanDb` per-test truncation, cuid2 ids).

## LOW — filed as #73

**Sec F6:** the entire integration suite (105 tests incl. the #60/#61 isolation guards) is **never run in CI** — `describeIntegration` skips without `LOOPKNOWLEDGE_PG_URI`, and the only workflow (`security-sast.yml`) provisions no pgvector service. A security regression guard that silently no-ops in CI protects nothing there. Pre-existing + suite-wide (not a defect in this slice's code). **Filed as [#73](https://github.com/getloopscale/loop-rag/issues/73)** with a required-integration-job fix recommendation, rather than scope-creeping this verification.

## INFO — fixed

**Xval INFO:** the ADR cited the SQL-shape test as the #61 retriever evidence (the ADR was committed before the behavioral test). Fixed — the ADR now also cites `retriever-workspace-isolation-pg.integration.test.ts` (the stronger behavioral proof).

## Quality gates

- Store backstop 5 + behavioral retriever 2 + full integration 105 green (24 files); core 581 + api 858 green.
- `pnpm -r typecheck`: 0. Lint: 0 on changed files. `/code-quality`: PASS.
- Commits on `develop`, no Co-Authored-By. CHANGELOG traceability note present.

## Handoff decision

**READY_TO_MERGE** — invariant #2 (`workspace_id == tenant_id`) is now **two-layered on every entity store AND the retrieval path**, matching loopmem; the retriever 2nd layer is **behaviorally proven** (mutation-tested) to isolate cross-tenant even with the handler gate bypassed. #60 + #61 verified complete and closed with evidence; the CI-coverage gap that would let these guards silently regress is filed as #73.
