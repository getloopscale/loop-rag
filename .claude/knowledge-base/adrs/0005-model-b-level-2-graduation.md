# ADR 0005 — looprag graduates to Level-2 (Model B) with all 6 invariants closed

- **Status:** Accepted
- **Date:** 2026-07-02
- **Deciders:** project owner
- **Context source:** `ROADMAP-edge-integration.md` (M10–M20); the data-plane pattern contract in `loopscale-data/CLAUDE.md § Inviolable invariants`

## Context

looprag exposes an HTTP API and needed to plug into the unified LoopScale edge as a
**tenant-isolated data-plane capability**, the way `loopmem` (the reference
implementation) is `/v1/memory`. The `loopscale-data` pattern (`loopscale-data/README.md`,
`loopscale-data/CLAUDE.md`) defines two integration levels:

- **Level 1** — an edge route only (no per-tenant isolation).
- **Level 2 (Model B)** — the edge's ForwardAuth broker mints a **per-request,
  per-tenant** key and Del-then-sets it upstream, so the customer key never reaches
  the service; the service enforces **scope per verb**. This is the level that closes
  CWE-441 (confused-deputy) and provides real multi-tenant isolation.

looprag serves multiple tenants' documents and answers, so Level 2 is mandatory —
a Level-1 route would let one tenant's credential reach another tenant's data. The
`ROADMAP-edge-integration.md` roadmap (M10–M20) drove the integration to completion;
this ADR records the decision and the **closure evidence** for each of the six
inviolable invariants, so a reader can verify the graduation against the shipped code
without spelunking.

## Decision

**looprag is a graduated Level-2 (Model B) capability at `/v1/rag/*`.** The decision
and its proof are the six-invariant closure below (`loopscale-data/CLAUDE.md § Inviolable
invariants`). Each row cites the shipped `file:line` that closes the invariant.

### Edge path + scope model

- **Edge path:** `/v1/rag/*` (rewrite `^/v1/rag/(.*) → /v1/$1` at the edge — primary source `loopscale-workspace dev/traefik/dynamic.yml`, `rag-edge` router + `rag-rewrite` middleware; described in `ROADMAP-edge-integration.md:249,254`).
- **Per-verb scopes** (`requireScopeOnPrincipal`): `rag:read`, `rag:write`, `rag:delete` on the data routes; `rag:admin` on the key-lifecycle routes (`/v1/admin/keys*`).
- **Anti-escalation:** `rag:platform-admin` (the gateway's minting key) implies **only** `rag:admin`, never a data scope — least privilege (NIST AC-6). `packages/api/src/server/auth/scope-hierarchy.ts:19-21` (`SCOPE_IMPLIES = { 'rag:platform-admin': ['rag:admin'] }`); proven in `scope-hierarchy.test.ts`, `middleware/auth.test.ts`.

> Path note: the auth middleware (`requireScopeOnPrincipal`, `bearerAuth`, `getPrincipal`, the `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` logic) lives at `packages/api/src/server/middleware/auth.ts`; the per-route data handlers live at `packages/api/src/server/handlers/*.ts`; the scope hierarchy at `packages/api/src/server/auth/scope-hierarchy.ts`. Citations below are grep-findable by the named symbol + scope string even if line numbers drift.

### Six-invariant closure

| # | Invariant (`loopscale-data/CLAUDE.md`) | Closed by | Evidence (file:line) |
|---|---|---|---|
| 1 | CWE-441 BOTH halves (edge strips customer key; service enforces scope per verb) | edge half: loop-console ForwardAuth Del-then-set; **data half (M11):** per-verb guard on every data route | data half: `middleware/auth.ts:104` (`requireScopeOnPrincipal` def) + every route guard (row 4); edge: `loop-console/internal/routes/forward_auth.go` |
| 2 | `workspace_id == tenant_id` (isolate by workspace, no account knowledge) | collections/documents/members/webhooks/analytics/api_keys: `workspace_id` predicate at the store layer. `chunks`/`elements`/`document_checkpoints` now carry a `workspace_id` column with a store-layer predicate (**[#60](https://github.com/getloopscale/loop-rag/issues/60)**, closed) — a cross-tenant `getById` returns empty even with the handler gate bypassed. The hot retrieval path (keyword + vector retrievers) adds `AND c.workspace_id = $ws` as a matching second layer (**[#61](https://github.com/getloopscale/loop-rag/issues/61)**, closed). **Parity with loopmem reached — two layers (store predicate + handler gate) on every entity and the retrieval path; no remaining caveat.** | store backstop: `store/chunks-store-pg.ts:73`, `elements-store-pg.ts`, `checkpoints-store-pg.ts:95`; test: `tests/integration/workspace-store-backstop.integration.test.ts` (5 green); retriever layer: `core/.../keyword-retriever.ts:82`, `vector-retriever.ts:137` wired from `handlers/retrievals.ts:239` + `answers.ts:316`; SQL-shape test `core/.../build-retrieve-sql.test.ts:64` + behavioral cross-tenant test `tests/integration/retriever-workspace-isolation-pg.integration.test.ts` (2 green — ws-a cannot surface ws-b's chunk for the same collection) |
| 3 | Resolve a `Principal`, never trust the body | `bearerAuth` resolves `Principal{workspaceId, role, scopes}` from the credential + sets it on context; handlers read `getPrincipal(c)` | `middleware/auth.ts` (`bearerAuth`), `middleware/auth.ts:30` (`getPrincipal`), `handlers/admin-keys.ts` (usage) |
| 4 | Per-verb scope enforcement; `platform-admin` implies only `admin` | `requireScopeOnPrincipal(rag:read\|write\|delete)` on every data route; `rag:admin` on key lifecycle | `handlers/{collections,documents,retrievals,answers,answers-stream,chunks,elements,webhooks,analytics,admin-keys}.ts` — verified `requireScopeOnPrincipal('<scope>')` guard invocations: `rag:read` ×18, `rag:write` ×12, `rag:delete` ×3, `rag:admin` ×4 (37 total, non-test); hierarchy `auth/scope-hierarchy.ts:19-21` |
| 5 | Fail closed (missing/unresolvable credential → 401, never a privileged default) | `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true` → 401 CREDENTIAL_REQUIRED on missing; 503 on auth-backend failure; never a default Principal | `middleware/auth.ts:124,154` (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` parse + fail-closed logic); `middleware/auth.test.ts` (require + 503 cases) |
| 6 | Prove isolation through the REAL edge | **M18** hermetic ForwardAuth e2e (real Traefik + real ForwardAuth + real looprag container, 5/5 green) + **M19** live dogfood (ingest→cited answer through the real edge, per-tenant, real OpenAI, REST + MCP) | M18: `loop-console/tests/e2e/edge_rag_forward_auth_e2e_test.go`; M19: `loopscale-workspace/.claude/knowledge-base/dogfood/evidence/2026-07-02-rag-edge-live/run.md` |

## Consequences

**Positive**

- looprag is registered in `loopscale-data/README.md § 1` as Level-2 (Model B) with the edge path + scopes — the loop from the pattern contract to the shipped capability is closed.
- The invariant closure is auditable: each row points at real code/tests, so a future reviewer verifies "did we actually close CWE-441?" without re-deriving the pattern.
- A single decision record (this ADR) is the durable source for the Model-B choice; the roadmap remains the process log.

**Negative / risks**

- **Doc drift.** These citations rot as code moves. Mitigation: scope strings + guard names are cited alongside line numbers, so a moved line is still grep-findable.
- **Invariant #6 proof is READY_TO_MERGE, not yet merged to `main`.** At authoring time, M18 (`loop-console` PR) and M19 (`loopscale-workspace` PR) are green and READY_TO_MERGE with release PRs in flight — the proof EXISTS and is reviewed, but is not yet on `main`. This ADR states that honestly rather than claiming "shipped to main". When those PRs merge, #6's proof is on the release line; the closure evidence (the test + the dogfood file) is unchanged.

## References

- Pattern contract: `loopscale-data/CLAUDE.md § Inviolable invariants`; `loopscale-data/README.md § 1`
- Roadmap: `ROADMAP-edge-integration.md` (M10–M20)
- Reference implementation: `loopmem` (the row this graduation matches)
- M18 review: `loop-console/.claude/knowledge-base/reviews/edge-rag-hermetic-e2e-review-2026-07-02.md`
- M19 review: `loopscale-workspace/.claude/knowledge-base/reviews/rag-edge-live-dogfood-review-2026-07-02.md`
