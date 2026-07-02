# Blueprint: Per-verb scope enforcement on every data route (CWE-441 data half) — M11 (edge-integration)

**Slug:** `edge-perverb-enforcement` · **Owner:** paulohenriquevn · **Created:** 2026-07-01
**Source plan:** `.claude/knowledge-base/discoveries/plans/edge-perverb-enforcement-plan.md` (SHIPPABLE 100)

## Context

M11 (deps M10, merged) is the **application half of CWE-441**: a credential may only do what its scope
allows. M10 shipped the model (`scopeSatisfies`, `Principal.scopes`, `RAG_DATA_SCOPES`,
`scope-hierarchy.ts`); M11 mounts a `requireScopeOnPrincipal(verb)` guard on EVERY data route and PROVES
completeness with a router-enumerating test. Reference: theo-memory `auth/middleware.ts:80-97` (copied,
Rule 9, `memory:`→`rag:`). Structural delta: theo-rag mounts routes INSIDE per-handler
`registerXRoutes(app, …)` functions, so the guard is applied inline per route mirroring the existing
`requireRole('admin')` precedent (`analytics.ts:65`, `api-keys.ts:56`). Sibling-repo reference (not a
`references/` clone) → citations are `theo-memory/…` + in-repo paths.

## Objective

Give M11's `/to-plan` a citation-backed design for: the `requireScopeOnPrincipal` middleware; the EXACT
route→verb assignment for every data route (all 9 data register functions); the guard-composition rule
(3 admin surfaces stay `requireRole`); and the router-completeness test (marker + allowlist).

## Coverage Corner 1 — Integration Tests

theo-rag co-locates contract tests under `packages/api/tests/contract/` (e.g. `api-keys.contract.test.ts`
uses a stub `AuthVerifier` returning a Principal per key). The M11 test set (per `.claude/rules/testing.md`
— both lenses):

- **Scope×verb matrix** (`per-verb-scope.contract.test.ts`, NEW): a `rag:read`-only key → 200 on a GET
  data route, **403 `INSUFFICIENT_SCOPE`** on a POST-write / DELETE route; a `rag:write` key → 200 write /
  **403 on delete**; a `rag:platform-admin` key → **403 on every data verb** (least-privilege — the
  gateway mint key never touches tenant data); a `member`-role data key → **403 on every admin surface**
  (`/v1/members`, `/v1/api_keys`, `/v1/analytics`).
- **webhook_endpoints newly-gated (EC-3, NEGATIVE):** a `rag:read` key → 403 on `POST /v1/webhook_endpoints`,
  200 on `GET /v1/webhook_endpoints` (closes the current ZERO-authz hole — verify the guard is ADDED, not
  allowlisted).
- **Router-completeness** (`router-scope-completeness.test.ts`, NEW): enumerate `createApp().routes`; for
  every CONCRETE `/v1/*` (method ∈ GET/POST/PATCH/PUT/DELETE, path has no `*`) assert the (method,path)
  group carries a `requireScopeOnPrincipal` marker OR is in the allowlist; FAIL listing any ungated route.
- **Marker self-test (EC-4, positive+negative control):** a probe app with one guarded + one unguarded
  route asserts the scanner finds the guard on the first and flags the second — proves the test itself works.

## Coverage Corner 2 — Dependencies

**Zero new runtime dependencies.** `requireScopeOnPrincipal` reuses Hono's `MiddlewareHandler` + M10's
`scopeSatisfies`/`getPrincipal` (already imported in `middleware/auth.ts`). The completeness test reads
Hono's public `app.routes` field. `/deps-audit` seed: no NEW row.

## Coverage Corner 3 — Tools

**No new tooling.** The two new tests are vitest files under `packages/api/tests/contract/` (auto-discovered
by the existing vitest config, same as `api-keys.contract.test.ts`). `createApp()` is already the standard
test entrypoint; `app.routes` is a public Hono field (no test-only export needed). No migration (M11 is
pure middleware wiring — no schema change).

## Coverage Corner 4 — Techniques

**(a) `requireScopeOnPrincipal` — copy theo-memory verbatim (Rule 9, ADR D1).**
theo-memory `auth/middleware.ts:80-97`:
```ts
export function requireScopeOnPrincipal(required: string): MiddlewareHandler {
  return async (c, next) => {
    const { scopes } = getPrincipal(c);
    if (!scopeSatisfies(scopes, required)) {
      return c.json({ code: 'INSUFFICIENT_SCOPE', message: `Required scope "${required}" not held by this credential.`, required, actual: scopes }, 403);
    }
    await next();
    return;
  };
}
```
theo-rag copies it into `packages/api/src/server/middleware/auth.ts` (beside `requireRole`), importing
`scopeSatisfies` from `../auth/scope-hierarchy.js` (M10). It returns 403 `INSUFFICIENT_SCOPE {required,
actual}`. Mounted AFTER `bearerAuth` (so 401 precedes 403). **Guard marker (ADR D3):** attach a detectable
property to the returned handler — `Object.assign(guard, { [SCOPE_GUARD_MARKER]: required })` where
`SCOPE_GUARD_MARKER` is a module-exported unique symbol — so the completeness test can find it in
`app.routes` deterministically (no brittle heuristic).

**(b) The complete route→verb table (EEC-1: verb by SEMANTICS, not HTTP method).**

| Register fn | Route | HTTP | Scope verb |
|---|---|---|---|
| collections | POST /v1/collections | POST | `rag:write` |
| collections | GET /v1/collections | GET | `rag:read` |
| collections | GET /v1/collections/:id | GET | `rag:read` |
| collections | PATCH /v1/collections/:id | PATCH | `rag:write` |
| collections | DELETE /v1/collections/:id | DELETE | `rag:delete` |
| documents | POST /v1/documents(/raw,/url,/:id/retry) | POST | `rag:write` |
| documents | GET /v1/documents, GET /v1/documents/:id | GET | `rag:read` |
| documents | PATCH /v1/documents/:id | PATCH | `rag:write` |
| documents | DELETE /v1/documents/:id | DELETE | `rag:delete` |
| documents | PUT /v1/documents/:id/raw, PUT /v1/documents/:id/url | PUT | `rag:write` |
| documents-content | GET /v1/documents/:id/content, GET …/summary | GET | `rag:read` |
| documents-content | **PUT /v1/documents/:id/file** | PUT | `rag:write` (EEC-2 special) |
| elements | GET /v1/documents/:doc_id/elements, GET /v1/elements/:id | GET | `rag:read` |
| chunks | GET /v1/documents/:doc_id/chunks, GET /v1/chunks/:id | GET | `rag:read` |
| retrievals | **POST /v1/retrievals** | POST | `rag:read` (EEC-1 semantics) |
| answers | **POST /v1/answers** | POST | `rag:read` (EEC-1 semantics) |
| answers-stream | **POST /v1/answers/stream** | POST | `rag:read` (EEC-1 semantics) |
| webhooks | POST /v1/webhook_endpoints | POST | `rag:write` (EEC-3 — was UNGATED) |
| webhooks | GET /v1/webhook_endpoints(/:id), GET /v1/webhook_deliveries | GET | `rag:read` |
| webhooks | PATCH /v1/webhook_endpoints/:id | PATCH | `rag:write` |
| webhooks | DELETE /v1/webhook_endpoints/:id | DELETE | `rag:delete` |

**Admin surfaces — STAY `requireRole('admin')` (ADR D2, NOT downgraded):** `/v1/analytics` (GET),
`/v1/api_keys` (POST/GET/DELETE), `/v1/members` (GET/POST/PATCH/DELETE). **Exempt:** `/v1/healthz`,
`/v1/openapi.json`.

**(c) Router-completeness test technique (EEC-2).** Enumerate `createApp().routes` (Hono public field:
`{path, method, handler}[]`). Filter to CONCRETE data routes: `path.startsWith('/v1/')` AND `!path.includes('*')`
AND `method !== 'ALL'`. For each (method,path) group, PASS if ANY handler carries `SCOPE_GUARD_MARKER`, ELSE
PASS if (method,path) ∈ the role/exempt allowlist (`ROLE_GATED = members|api_keys|analytics` + `EXEMPT =
healthz|openapi.json`), ELSE FAIL listing the route. This makes "a new ungated route" a build failure.

## Cross-cutting Comparison

| Dimension | theo-memory (reference) | theo-rag (M11 decision) |
|---|---|---|
| Guard middleware | `requireScopeOnPrincipal` (`middleware.ts:80-97`) | identical (prefix-swapped) |
| Mount site | flat in `app.ts` (`app.post('/v1/remember', requireScopeOnPrincipal('memory:write'), …)`) | inline inside each `registerXRoutes(app,…)` (mirrors theo-rag's own `requireRole` at `analytics.ts:65`) |
| Completeness proof | none (flat mount is eyeballed) | **router-enumerating test** (theo-rag original — routes spread across 9 register fns) |
| Guard detection | n/a | `SCOPE_GUARD_MARKER` symbol on the returned handler |
| Admin surfaces | `requireRole` | `requireRole('admin')` unchanged (analytics NOT downgraded) |
| New deps | none | none |

## ADRs

### D1 — Copy theo-memory `requireScopeOnPrincipal` verbatim (prefix swap)
**Decision:** copy `middleware.ts:80-97` with `memory:`→`rag:`; 403 `INSUFFICIENT_SCOPE {required, actual}`.
**Rationale:** production-validated (#77); re-deriving invites drift (Rule 9). Mirrors `requireRole` (same file).
**Alternatives:** a generic policy engine (rejected — YAGNI, one axis); reuse `requireRole` for scopes (rejected — role and scope are independent axes, ADR D3 of M10).

### D2 — Admin surfaces STAY `requireRole('admin')`; analytics NOT downgraded to `rag:read`
**Decision:** `/v1/members`, `/v1/api_keys`, `/v1/analytics` keep `requireRole('admin')`; they get NO scope guard.
**Rationale:** these are workspace-management/observability surfaces on the ROLE axis (M10 D3 two-axis). Downgrading analytics to `rag:read` would let any data key read cross-member aggregates — a privilege widening. The member-role-key→403 test locks this.
**Alternatives:** add BOTH `requireRole` + a scope guard (rejected — redundant; role is the correct axis, and double-gating complicates the completeness allowlist); downgrade analytics to `rag:read` (rejected — explicitly forbidden by the DoD; widens access).

### D3 — Completeness proven by a `SCOPE_GUARD_MARKER` symbol + allowlist, not a heuristic
**Decision:** the guard tags its handler with an exported unique-symbol marker; the completeness test enumerates `app.routes` and asserts each concrete `/v1/*` route carries the marker OR is allowlisted (role/exempt); wildcard/`ALL` entries are skipped (EEC-2).
**Rationale:** deterministic + robust to middleware order/count (EEC-4); a request-probe or handler-count heuristic is slow/brittle. The marker is invisible to runtime behavior (just a function property).
**Alternatives:** probe every route with a no-scope Principal (rejected — slow, still needs enumeration); count handlers ≥ 2 per path (rejected — false-negatives when a route has other middleware, false-positives on wildcard mounts).

## Recommendations

1. **Add `requireScopeOnPrincipal(required)` + `SCOPE_GUARD_MARKER`** to `middleware/auth.ts` (copy theo-memory; tag the handler). Unit-test the 403 body + marker presence. (Corner 4a, D1/D3)
2. **Thread the guard into every data register function** — each `registerXRoutes` gets the guard inline per route per the route→verb table (collections, documents, documents-content, elements, chunks, retrievals, answers, answers-stream, webhooks). (Corner 4b, EEC-1/2/3)
3. **Add scope guards to webhook_endpoints** (currently ungated) — POST/PATCH→write, DELETE→delete, GET→read. (EEC-3)
4. **Keep the 3 admin surfaces on `requireRole('admin')`** — no scope guard, allowlisted in the completeness test. (D2)
5. **Router-completeness test** — enumerate `app.routes`, marker-detect, allowlist, FAIL on any ungated concrete `/v1/*`; include the positive+negative marker self-test. (Corner 4c, D3, EEC-2/4)
6. **Scope×verb matrix contract test** — read/write/delete/platform-admin/member-role cases per Corner 1.

### Blocked questions

None — all 6 research questions answered with resolving citations (theo-memory `middleware.ts:80-97` +
all 9 in-repo register functions enumerated at exact line numbers). Honest caveat: sibling-repo reference
(not a `references/` clone), so citation-density reads low — structurally expected for a "copy the sibling
capability" milestone.
