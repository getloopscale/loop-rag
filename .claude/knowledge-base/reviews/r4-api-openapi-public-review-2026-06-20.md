# Review: r4-api-openapi-public

**Date:** 2026-06-20
**Reviewers (spawned agents):** 6 — architecture, tests, wiring, cross-validation, domain-api-design, domain-testing
**Diff base:** `59c0472..HEAD` (this slice only)
**Findings:** 1 HIGH (waived), 4 MEDIUM, 4 LOW, rest INFO
**Verdict:** READY_TO_MERGE (with documented caveats — ADR 0004)

## Summary

The slice delivers the complete public OpenAPI contract: `GET /v1/openapi.json` now documents **36 operations** (was 3) across 24 path keys, with a `bearerAuth` security scheme and per-route security tags; `/v1/healthz` stays auth-exempt. Register-only (ADR D1): handlers unchanged, **zero behavior/status-code/error-shape regression** — independently confirmed (full suite 531 passed; 74×422 bespoke error contracts intact; no request validator mounted). Path-form duality ({param}↔:param) verified 1:1 across all 33 routes by the domain reviewer; wiring confirmed no dead const / no double-register / no zero-register.

## BLOCKER findings

None.

## HIGH findings

### F-xval-1 — `documents.ts` exceeds the ≤500 LoC DoD (WAIVED)
- Severity: HIGH → **waived by project owner** (explicit bypass during review)
- Found by: cross-validation
- File: `packages/api/src/server/handlers/documents.ts` (685 LoC)
- Plan ref: T2.1 Acceptance Criteria "size ≤ 500" + Global DoD
- Disposition: the slice's new content was extracted to `documents.routes.ts` (79 LoC, within budget) — the plan's named remedy. The residual overflow is **100% pre-existing** (baseline 681 LoC; slice added 1 import line); reducing it requires refactoring untouched handlers, contradicting "handlers unchanged" + "sem re-trabalho". Recorded in **ADR 0004**; tracked as backlog `r-api-documents-ts-srp-split`.

## MEDIUM findings (accepted WITH_CAVEATS)

- **F-xval-2 / F-arch-2** — retrievals/answers route defs register unconditionally in `app.ts` (not inside their conditionally-invoked register fns) so the public spec is deps-independent. **Correct behavior**; documented in ADR 0004.
- **F-arch-1** — `bearerAuth` tuple + error-envelope schema duplicated across the 8 handlers. Deferred to backlog `r-api-openapi-shared-helpers` (Rule-of-3; documentation-only; low risk).
- **F-xval-3** — no implementation summary existed. Resolved: `knowledge-base/implementations/r4-api-openapi-public-implementation.md` written.

## LOW findings

- F-arch-3 — multipart `file` typed `oz.any()` (could be `format: binary`); documentation-only.
- F-arch-4 — three handlers import Zod twice (`z` + `z as oz`); deliberate disambiguation.
- F-dom-1 — `X-Total-Count` response header set at runtime but not in spec.
- F-dom-2 — `mode`/`strategy` documented as bare string instead of enum.
- F-tests / F-dom-testing — drift net is a hand-maintained literal (mitigated by the "no more, no fewer" count test) + single-commit vs declared per-phase RED (adequate coverage; weak audit trail).

## Edge-case coverage report

- Path-form duality ({param}): covered — all 33 routes verified 1:1.
- Security tagging: covered — 35/35 protected routes carry bearerAuth; healthz exempt.
- Status-code regression: covered — full suite green, 74×422 intact.
- Spec completeness regardless of runtime deps: covered — retrievals/answers present under `createApp({})`.

## Cross-validation summary

- Plan tasks: 8 (T0.1, T1.1, T2.1, T2.2, T3.1, T4.1, T5.1, T6.1)
- Fully implemented: 8 (T2.1 size DoD waived per ADR 0004)
- Partial: 0 | Missing: 0 | Diverged (documented): 1 (registration locus — ADR 0004)
- Route count: 5+10+3+1+1+6+3+4 = 33 new + 3 existing = 36 — exact match against live spec (0 missing, 0 extra)

## Quality gates summary

- `pnpm -r typecheck`: PASS
- `pnpm --filter @usetheo/rag-api lint`: PASS (0 warnings)
- `pnpm --filter @usetheo/rag-api test`: 531 passed | 3 todo (47 files)
- `openapi.contract.test.ts`: 80 tests PASS (it.each 36 routes + security + count)
- Wiring triad: 8/8 new RouteDefs reach a registerPath caller; 36/36 operations observable in spec

## Spawned agents (audit trail)

- `.claude/agents/review-r4-api-openapi-public-2026-06-20/architecture.md`
- `.claude/agents/review-r4-api-openapi-public-2026-06-20/tests.md`
- `.claude/agents/review-r4-api-openapi-public-2026-06-20/wiring.md`
- `.claude/agents/review-r4-api-openapi-public-2026-06-20/cross-validation.md`
- `.claude/agents/review-r4-api-openapi-public-2026-06-20/domain-api-design.md`
- `.claude/agents/review-r4-api-openapi-public-2026-06-20/domain-testing.md`

## Handoff decision

**READY_TO_MERGE.** No BLOCKER; the single HIGH is a pre-existing file-size overflow explicitly waived by the project owner and tracked in ADR 0004 + backlog. MEDIUM/LOW findings are documentation-quality caveats recorded in the backlog. Proceed to `/release` when desired.
