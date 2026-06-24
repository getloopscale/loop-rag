# Discover Edge Case Review — mcp-server

Date: 2026-06-23
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/mcp-server-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 1, SHOULD TEST: 0, DOCUMENT: 2)

Citation pre-validation (all run against the clone at the pinned tag):
- `package.json` version = **1.29.0** ✅ (D3 pin holds)
- `src/types.ts` exists; `CallToolResult`/`isError` present (11 hits) ✅ (Q2)
- `src/server/stdio.ts` + `src/server/mcp.ts` import **no** express/hono/jose ✅ (Q3 isolation claim holds at source level)
- `src/inMemory.ts` → `InMemoryTransport.createLinkedPair()` ✅ (Q6)
- `src/server/mcp.ts:72,1052,111`, `src/server/stdio.ts:12` ✅ (Q1)

## MUST FIX

### EC-1: Q6's primary Fase-B target (a server `.test.ts`) does not exist in the v1.29.0 clone
- **Affected question:** Q6
- **Family:** Reference path / Method
- **Scenario:** Q6 Fase A greps for `src/**/*.test.ts`; the v1.29.0 tag tree (shallow `--filter=blob:none`) contains **0 `.test.ts` files** (`find src -name '*.test.ts'` → 0). The "Read one server `.test.ts`" method will find nothing and Q6 stalls.
- **Impact:** Q6 (the test-pattern question, the only Integration-tests-corner driver besides Q5) returns BLOCKED, dropping the corner's depth and risking a thin blueprint test section.
- **Suggested fix:** Pivot Q6 Fase B to the present artifacts — `src/examples/server/toolWithSampleServer.ts` (+ siblings under `src/examples/server/`) for real `registerTool` usage, and `src/inMemory.ts` for `createLinkedPair()`; make the blueprint's **recommended** unit-test pattern "invoke the tool callback directly against a fake SDK client" (KISS — no transport needed), with the in-memory linked-pair as the documented alternative for an end-to-end seam.

## DOCUMENT

### EC-2: `/deps-audit` will flag CVEs in express/hono/jose even though stdio never imports them
- **Affected question:** Q3
- **Accepted risk:** Q3 confirms stdio.ts/mcp.ts do **not** import the HTTP-transport deps at source level, but `@modelcontextprotocol/sdk@1.29.0` still declares express/hono/jose as runtime `dependencies`, so they install into `node_modules` and the lockfile. `/deps-audit` scans the manifest/lockfile, so a CVE in (e.g.) express **will** surface against our package even though it is never on our runtime path. The blueprint MUST record this so M6's deps-audit verdict is read correctly (installed-but-not-imported ≠ exploitable in a stdio-only server) — and so we do not over-react by forking the SDK. This is an honest documentation duty, not a code fix.

### EC-3: Repo HEAD is `2.0.0-alpha`; accidental re-pin to HEAD would mis-cite the API
- **Affected question:** all (Q1, Q2, Q3, Q6 touch the SDK)
- **Accepted risk:** Already mitigated by ADR D3 + the "Version-pin guard" halt-loop checkpoint. Documented here for completeness: any `git pull`/re-clone of `mcp-typescript-sdk` lands on the 2.0 alpha multi-package layout (`@modelcontextprotocol/server`/`core`/`client`, Apache-2.0) whose API diverges from the stable v1.29.0 single-package `./server` subpath we depend on. The execute phase must re-assert `git switch --detach v1.29.0` if the working tree drifts.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 0 (citations verified) | 0 | 0 | 0 |
| Q2 | 0 (types verified) | 0 | 0 | 0 |
| Q3 | 1 | 0 | 0 | 1 (EC-2) |
| Q4 | 0 | 0 | 0 | 0 |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 1 | 1 (EC-1) | 0 | 0 |
| all | 1 | 0 | 0 | 1 (EC-3) |

**Verdict:** DISCOVERY PLAN OK — the single MUST FIX (EC-1) is a Fase-B method pivot to artifacts that demonstrably exist in the clone (`src/examples/server/*.ts` + `src/inMemory.ts`), not a structural rewrite. EC-2/EC-3 are documentation duties for the blueprint, already partly mitigated.
