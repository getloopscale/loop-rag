# Review: r5-api-server-structure-reorg

**Date:** 2026-06-19
**Reviewers (spawned agents):** 5 — cross-validation, architecture, wiring, tests, behavior-preservation
**Diff base:** `f3e839f..HEAD` (7 r5 commits)
**Findings:** 24 total (BLOCKER: 0, HIGH: 0, MEDIUM: 0, LOW: 3, INFO: 21)
**Verdict:** **READY_TO_MERGE**

## Verdict rationale

Per `rules/cycle-review.md § Verdicts`: `READY_TO_MERGE` = no BLOCKER and ≤ 2 HIGH with documented mitigation. This slice has **0 BLOCKER, 0 HIGH, 0 MEDIUM**. The 3 LOW findings are either benign pattern notes or pre-existing issues already tracked as backlog (I1). All five reviewer dimensions returned a clean verdict.

| Reviewer | Verdict |
|---|---|
| cross-validation | COMPLETE (every plan task T0.1–T5.1 + 10/10 Coverage Matrix rows verified against commits) |
| architecture | SOUND (eliminates §6 catch-alls, DIP port added, L2 cycle gone, D1 honored, no new boundary violation) |
| wiring | WIRED (zero-residual, typecheck clean, `.js` preserved, re-exports consumed, madge 0) |
| tests | TESTS_INTACT (15 tests moved as renames, 0 lost, 0 disabled, 447 pass, runner glob intact) |
| behavior-preservation | BEHAVIOR_PRESERVED (32 renames; importer edits 100% import-only; dead-code removal verified harmless) |

## LOW findings (advisory; do not block merge)

### F-LOW-1 (cross-validation F-xval-10) — checkpoints adapter uses factory-return-type, not `class implements`
- File: `packages/api/src/server/store/checkpoints-store-pg.ts`
- The L3 port is satisfied via `createPostgresCheckpointsRepository(pool): CheckpointsRepository` (structural typecheck) rather than `class … implements`, matching the codebase's factory convention. DIP intent met. No action — the plan's `implements` pseudo-code was illustrative.

### F-LOW-2 (architecture ARCH-R5-07) — `handlers/documents.ts` → `persistence/pg-errors` coupling
- File: `packages/api/src/server/handlers/documents.ts:39`
- An interface-layer handler imports persistence primitives (`isUniqueViolation`/`isForeignKeyViolation`). **Pre-existing** — it imported `../lib/pg-errors.js` before the reorg; r5 only rewrote the path (`../persistence/pg-errors.js`). No new violation. Tracked as backlog **I1**.

### F-LOW-3 (tests TEST-R5-05) — integration suite pre-existing failures
- The PG-backed integration suite fails on develop independent of r5 (base `f3e839f` = 34 fail; r5 branch = 32 fail → **no regression**, fewer failures). Environmental (auth/workspace DB seed). ESM resolution of moved modules proven via clean `tsc --noEmit` reaching the integration layer. Suggest a separate `fix-integration-test-env` slice. Not an r5 blocker.

## Cross-validation summary

- Plan tasks: 11 (T0.1, T1.1, T2.1–T2.5, T3.1, T4.1, T4.2, T5.1) — **all fully implemented**.
- Coverage Matrix: **10/10 rows resolved** (M1, M2, L1, L2, L3, §9 steps 1/11/12/13, D1).
- Divergences: 0 behavioral; 1 benign pattern note (F-LOW-1).

## Quality gates summary

- `pnpm -r typecheck`: ✅ PASS (both packages)
- `pnpm --filter @usetheo/rag-api lint`: ✅ PASS (0 errors, 0 warnings)
- `pnpm --filter @usetheo/rag-api test`: ✅ 447 passed | 3 todo (46 files)
- `npx madge --circular --extensions ts packages/api/src`: ✅ 0 cycles (L2 resolved)
- Zero-residual import grep (src + tests + scripts + dogfood): ✅ clean
- `test ! -d server/lib && test ! -d server/_internal`: ✅ both removed; `handlers/_internal/helpers.ts` preserved (D4)
- `/code-quality`: ✅ PASS (cap 100, 0 caps)
- `/deps-audit`: ✅ PASS (0 CVEs, no new deps)
- Integration: ⚠️ pre-existing failures (NOT r5 regression — see F-LOW-3)

## Spawned agents (audit trail)

Findings persisted at `.claude/agents/review-r5-api-server-structure-reorg-2026-06-19/findings/`:
- cross-validation (COMPLETE)
- architecture (SOUND)
- wiring (WIRED)
- tests (TESTS_INTACT)
- behavior-preservation (BEHAVIOR_PRESERVED)

## Handoff decision

**READY_TO_MERGE.** Slice A (structural reorganization, findings M1/M2/L1/L2/L3) is complete and behavior-preserving. Next: Slice B (H1 Transactional Outbox) proceeds on this reorganized tree per the architecture audit's ordering.
