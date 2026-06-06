# SEPA — Initial Brief / Iteration 0 / Plan r4-api-documents v1.2

**Persisted:** 2026-06-05
**Subagent path:** Fallback (`general-purpose` reading SEPA file at invocation — Primary registry resolution would fail mid-session per implementation-prompt.md guidance)
**SEPA file:** `.claude/agents/implement-r4-api-documents-2026-06-05/sepa.md`
**Verdict:** SEPA-ROLE-ACCEPTED (clean — no CRITICAL/MAJOR before iteration 1)

## Plan recap
- This slice (21 tasks across Phases 0-6) delivers `@usetheo/rag-api` `/v1/documents` async ingest at thousands-of-users scale: pg-boss queue + separate worker process + 4-state status machine + per-stage Postgres checkpoints + SHA256 idempotency + token-bucket backpressure + collection_id tenancy + in-tree graceful drain, proven by `DOGFOOD_PASS` on new scenario `s002-document-ingest-async` (3 sub-cases).

## Findings
- INFO — initial brief complete; plan v1.2, ADR D1-D10, 5 absorbed MUST FIX (EC-1..EC-5), 6 SHOULD TEST (EC-7..EC-13), 3 DOCUMENT (EC-14..EC-16) and `/deps-audit` PASS_WITH_CAVEATS (caveat dropped by v1.2 swap) are internally consistent. Cross-checks pass:
  - ADR D2 v1.2 swap consistently reflected in T1.1 AC (`@ladjs/graceful` NOT in deps), T2.6 (new in-tree `graceful-drain.ts`), and Coverage Matrix row 2.
  - EC-1 chain: T2.5 declares `assertPublicUrl`; T4.2 explicitly cites pre-fetch invocation in deep dive.
  - EC-2 chain: T4.2 try/catch 23505 + cached-via-race-recovery header is verbatim in deep dive; T5.1 scenario 12 covers concurrent path.
  - EC-3 chain: T2.4 `deleting` state + `isCancellable` helper; T4.2 cancel-before-cascade ordering documented; T4.1 worker pre-stage status check explicitly pseudo-coded.
  - EC-4 chain: ADR D5 SINGLE-WORKER MVP CAP block + T5.3 `replicas: 1` + inline comment requirement + Accepted Risk #6.
  - EC-5 chain: T0.1 (container+EXT only) split from T0.2 (db:push post-T1.2); Dependency Graph reflects.
- INFO — Dependency Graph correctly places T2.6 in the T2.x parallel branch with T4.1 as its caller; drain order `[boss.stop, pool.end]` pinned in T4.1 RED test `test_worker_drain_calls_boss_stop_then_pool_end_in_order`.
- INFO — Coverage Matrix is 15/15 (100%); plan-confidence hard cap (coverage < 100%) does not fire.
- INFO — Deps audit confirms pg-boss sole new dep, 0 CVE; v1.2 swap eliminates the `outdated_major_npm` caveat as forecast in T1.1 DoD.

## Recommended action
- Halt-loop may proceed to iteration 1 starting at task T0.1 (Phase 0 / pgvector container + EXTENSION verification). T0.1 is infrastructure-only (no RED test; smoke gate per plan), so first TDD-shape iteration begins at T2.1 (sha256-hash) once T0.1/T1.1/T1.2/T0.2 preflight gates pass. SEPA will be re-consulted pre-RED on the first code-bearing task.

SEPA-ROLE-ACCEPTED
