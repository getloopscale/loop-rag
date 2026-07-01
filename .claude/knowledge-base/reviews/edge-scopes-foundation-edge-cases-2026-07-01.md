# Discover Edge Case Review — edge-scopes-foundation (M10)

Date: 2026-07-01
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/edge-scopes-foundation-plan.md
Research questions analyzed: 7
Edge cases found: 5 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: `Principal` has SIX construction sites, not the "4-file verifier chain" Q2 implies
- **Affected question:** Q2
- **Family:** Interpretation / Coverage
- **Scenario:** Adding a REQUIRED `scopes` field to `Principal` (`auth-verifier.ts:40`) makes TypeScript error at EVERY site that builds a `Principal` literal. Q2 enumerates the api-key verifier chain but MISSES two middleware defaults: `middleware/auth.ts:31` (`getPrincipal` fallback) and `middleware/auth.ts:85-87` (dev-mode injected default Principal). If the blueprint lists only the verifier files, `/implement` hits typecheck errors mid-loop.
- **Impact:** Incomplete add-point list → typecheck fails; a rushed fix might make `scopes` optional (weakening the invariant-3 guarantee that every Principal carries scopes).
- **Suggested fix:** Q2's answer MUST enumerate ALL SIX sites: `auth-verifier.ts:40` (interface), `api-key-verifier.ts:58` (ApiKeyAuthVerifier), `api-key-pg-verifier.ts` (lookup SELECT + row-map), `bearer-verifier.ts:57` (legacy), `middleware/auth.ts:31` (getPrincipal default), `middleware/auth.ts:85-87` (dev-mode default). `scopes` stays REQUIRED (typecheck is the enumerator).

### EC-2: Migration number is 0010 (0009 is the last), not left unpinned
- **Affected question:** Q3
- **Family:** Reference / Format
- **Scenario:** M8/M9 already created `0008`/`0009`. The blueprint must pin the next as `0010_*.sql` generated via `pnpm db:generate` (drizzle-kit auto-numbers), NOT hand-name a colliding number.
- **Impact:** A hand-named colliding migration corrupts the migration ledger.
- **Suggested fix:** Q3/Q7 answer: run `pnpm db:generate` (it emits the next `0010_*.sql`); never hand-number.

## SHOULD TEST

### EC-3: Nullable-tolerant read MUST NOT widen an explicitly-limited key
- **Affected question:** Q4
- **Suggested halt-loop checkpoint / test:** `scopes IS NULL` → `RAG_DATA_SCOPES` (backfill), BUT a non-null stored `['rag:read']` MUST stay `['rag:read']` (a future M12 mint with limited scopes must never be silently widened to full data). Test both: NULL row → 3 data scopes; `['rag:read']` row → exactly `['rag:read']`.

### EC-4: Every Principal-construction site's scope value must be the RIGHT set
- **Affected question:** Q2, Q4
- **Suggested test:** legacy `THEORAG_API_KEY` (bearer-verifier) → `RAG_DATA_SCOPES`; dev-mode default (middleware) → `RAG_DATA_SCOPES` (dev "just works" for data verbs, but NOT platform-admin); a DB key with NULL scopes → `RAG_DATA_SCOPES`; a DB key with stored scopes → as-stored. Assert none of these paths grants `rag:admin`/`rag:platform-admin` implicitly.

## DOCUMENT

### EC-5: Two-axis model (role + scope) — legacy/dev keys keep role='owner' AND get RAG_DATA_SCOPES
- **Accepted risk / note:** the legacy env key + dev default resolve to `role: 'owner'` (existing behavior — they can reach role-gated admin surfaces via `requireRole`). M10 additionally gives them `scopes: RAG_DATA_SCOPES` (data verbs). These are TWO independent axes: role gates workspace-management (M11 keeps `requireRole('admin')` there), scope gates data verbs. A legacy owner key does NOT need `rag:admin` in its scope set because its admin power comes from the role axis. Record this so M11/M12 don't conflate them. Also: do NOT copy theo-memory's `@see .claude/knowledge-base/plans/model-b-platform-admin-mint-plan.md` docstring line — that path is theo-memory's, not theo-rag's.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q2 | 2 | 1 (EC-1) | 1 (EC-4) | 1 (EC-5) |
| Q3 | 1 | 1 (EC-2) | 0 | 0 |
| Q4 | 2 | 0 | 2 (EC-3,4) | 1 (EC-5) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 2 MUST FIX absorb into v1.1: EC-1 (enumerate all 6 Principal-construction sites, `scopes` REQUIRED) + EC-2 (migration 0010 via `db:generate`). EC-3/EC-4 fold into the Q5 test plan; EC-5 documented. The plan is otherwise sound (4/4 corners, 7 ≤ 15, reference verified: theo-memory `scope-hierarchy.ts` + `scope-hierarchy.test.ts` both exist to copy).
