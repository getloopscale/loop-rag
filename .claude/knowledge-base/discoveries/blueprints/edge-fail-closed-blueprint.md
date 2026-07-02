# Blueprint: Fail-closed multi-tenant mode (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`) — M13 (edge-integration)

**Slug:** `edge-fail-closed` · **Owner:** paulohenriquevn · **Created:** 2026-07-01
**Source plan:** `.claude/knowledge-base/discoveries/plans/edge-fail-closed-plan.md` (SHIPPABLE 100)

## Context

M13 (deps M10, merged) is the last looprag data-plane invariant before the integration crosses to
loop-console (M14 broker). looprag's `bearerAuth` (`packages/api/src/server/middleware/auth.ts:130`) has
three terminal outcomes: (a) no verifier + no `LOOPKNOWLEDGE_API_KEY` → **collapses to a default owner
Principal** (`:140-152`, dev/alpha single-tenant); (b) bad/absent token → 401 (`:158-170`); (c) verifier
throws → 503 (`:178-183`). In multi-tenant mode the (a) collapse is a privileged default violating
invariant #5. M13 adds `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` (net-new): truthy → (a) becomes 401
`CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer`; (b)/(c) unchanged (already fail-closed). Reference:
loopmem `auth/middleware.ts:116-129` (copied, Rule 9, `THEMEMORY_`→`LOOPKNOWLEDGE_`). Sibling-repo reference
(not a `references/` clone).

## Objective

Give M13's `/to-plan` a citation-backed design for `parseRequireCredentialEnv`, the gated collapse branch,
the env→`bearerAuth` wiring, and the fail-closed test matrix.

## Coverage Corner 1 — Integration Tests

looprag co-locates auth tests at `packages/api/src/server/middleware/auth.test.ts` (which already has the
503-fail-closed test at `:71-85`). The M13 test set (both lenses, esp. NEGATIVE — `.claude/rules/testing.md`
§ 4.1):

- **`parseRequireCredentialEnv` truth table:** `'true'`/`'1'`/`'TRUE'`/`' 1 '` → true; `'false'`/`'0'`/`'yes'`/`'on'`/`'2'`/`''`/`'  '`/undefined → false (EC-1 — strict, never loose-truthy).
- **No-credential-config under require → 401 `CREDENTIAL_REQUIRED`** + `WWW-Authenticate: Bearer` (`bearerAuth(undefined, { requireCredential: true })` with `LOOPKNOWLEDGE_API_KEY` unset). The dev-default owner Principal is UNREACHABLE — assert the response is 401, not 200.
- **Present-but-invalid token under require → 401** `unauthorized`/`Invalid API key` (a verifier resolving `null`) — a DIFFERENT 401 body than `CREDENTIAL_REQUIRED` (EC-3, so a regression merging them is caught).
- **Verifier throws under require → 503** `service_unavailable` (unchanged — already fail-closed).
- **Exempt paths stay reachable (EC-2):** `GET /v1/healthz` with `requireCredential=true` + no credential → 200 (the exempt check precedes the gate; a fail-closed mode must not lock out the liveness probe).
- **Backward compat:** `requireCredential=false` (default) + no config → the dev-default owner Principal still resolves (single-tenant dev unbroken).

## Coverage Corner 2 — Dependencies

**Zero new runtime dependencies.** The change is an env read (`process.env['LOOPKNOWLEDGE_REQUIRE_CREDENTIAL']`)
+ a pure parse fn + one branch in the existing `bearerAuth`. No lib. `/deps-audit` seed: no NEW row.

## Coverage Corner 3 — Tools

**No new tooling, no migration.** M13 is a middleware behavior change gated by an env var. `bearerAuth` is
already mounted at `app.ts:420` (`app.use('/v1/*', bearerAuth(authVerifier))`); the env-driven default
means `app.ts` needs NO change (the middleware reads the env at construction). The env var is documented in
the CHANGELOG.

## Coverage Corner 4 — Techniques

**(a) `parseRequireCredentialEnv` — copy loopmem verbatim (Rule 9, ADR D1).**
loopmem `middleware.ts:125-129`:
```ts
export function parseRequireCredentialEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === '1';
}
```
looprag copies it into `middleware/auth.ts` (env `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`). STRICT — only `true`/`1`
(EC-1); everything else (incl. `'false'`, `'0'`, `'yes'`, `'2'`, empty, whitespace, unset) → false.

**(b) The gated collapse branch (EC-3, ADR D2).**
The collapse is `middleware/auth.ts:140-152` (`if (verifier === undefined && apiKey === undefined)` →
sets the default owner Principal). Under `requireCredential`, that branch returns 401 instead:
```ts
if (verifier === undefined && apiKey === undefined) {
  if (requireCredential) {
    c.header('WWW-Authenticate', 'Bearer');
    return c.json({ code: 'CREDENTIAL_REQUIRED', message: 'A credential is required (multi-tenant mode).' }, 401);
  }
  // else: existing dev-default collapse (unchanged)
  c.set(PRINCIPAL_KEY, { workspaceId: DEFAULT_WORKSPACE_ID, userId: DEFAULT_OWNER_USER_ID, role: 'owner', scopes: [...RAG_DATA_SCOPES] });
  await next(); return;
}
```
The `principal===null` 401 (`:171-174`) and the throw→503 (`:178-183`) paths are UNCHANGED — they are
already fail-closed. No verify-only branch is added (EC-4 — looprag's `AuthVerifier` requires
`resolvePrincipal`, so there is no verify-only fallback to gate; adding one would be dead code / YAGNI).

**(c) Env→`bearerAuth` wiring (ADR D3).**
`bearerAuth(verifier?: AuthVerifier, opts: { requireCredential?: boolean } = {})`. The default is read at
CONSTRUCTION time (hoisted, like loopmem): `const requireCredential = opts.requireCredential ??
parseRequireCredentialEnv(process.env['LOOPKNOWLEDGE_REQUIRE_CREDENTIAL'])`. Tests pass `opts.requireCredential`
explicitly (deterministic — env set after construction would not take effect, EC-4). `app.ts` needs NO
change — the env drives it. `AUTH_EXEMPT_PATHS` (healthz/openapi) is checked FIRST, so exempt paths bypass
the gate (EC-2).

## Cross-cutting Comparison

| Dimension | loopmem (reference) | looprag (M13 decision) |
|---|---|---|
| Env parse | `parseRequireCredentialEnv` (`middleware.ts:125`) | identical (`THEMEMORY_`→`LOOPKNOWLEDGE_`) |
| No-credential gate | 401 `CREDENTIAL_REQUIRED` + WWW-Authenticate (`:113-119`) | identical |
| verify-only fallback | rejected under require (`resolvePrincipalFrom:116`) | N/A — `AuthVerifier` requires `resolvePrincipal` (no verify-only path) |
| 503 on throw | present | already present (`:178-183`) unchanged |
| Wiring | opts + env default, hoisted | identical; `app.ts` unchanged |
| New deps | none | none |

## ADRs

### D1 — Copy loopmem's `parseRequireCredentialEnv` verbatim (strict true/1 only)
**Decision:** copy the parse fn (`THEMEMORY_`→`LOOPKNOWLEDGE_`); STRICT `raw.trim().toLowerCase() ∈ {'true','1'}`.
**Rationale:** production-validated (#77); a loose truthy check would enable on `'false'` OR fail to enable on `'1'` (EC-1). Re-deriving invites drift (Rule 9).
**Alternatives:** a generic feature-flag system (rejected — YAGNI, one flag); `Boolean(env)` (rejected — enables on `'false'`).

### D2 — Gate ONLY the no-credential-config collapse; 401/503 paths unchanged; no verify-only branch
**Decision:** under `requireCredential`, the `verifier===undefined && apiKey===undefined` branch returns 401 `CREDENTIAL_REQUIRED`; the `principal===null`→401 and throw→503 paths are untouched; no verify-only branch is added.
**Rationale:** the collapse is the ONLY privileged-default path (invariant #5); the other two are already fail-closed. looprag's interface has no verify-only path (EC-4) — adding one is dead code.
**Alternatives:** gate all paths (rejected — the others already 401/503); add a verify-only rejection (rejected — no such path exists, YAGNI).

### D3 — Env-driven default, hoisted at construction, with an `opts` override for tests
**Decision:** `bearerAuth(verifier?, opts?)` reads `parseRequireCredentialEnv(process.env['LOOPKNOWLEDGE_REQUIRE_CREDENTIAL'])` at construction unless `opts.requireCredential` is given; `app.ts` unchanged.
**Rationale:** hoisting (loopmem pattern) avoids a per-request env read; the `opts` seam makes tests deterministic (env set after `app.use(bearerAuth())` would not take effect, EC-4).
**Alternatives:** per-request env read (rejected — perf + non-hoisted); a required constructor arg (rejected — breaks the existing `bearerAuth(verifier)` call sites + backward compat).

## Recommendations

1. **Add `parseRequireCredentialEnv`** to `middleware/auth.ts` (copy loopmem verbatim, strict). (Corner 4a, D1)
2. **Add `opts: { requireCredential? }` to `bearerAuth`**; default from the env (hoisted at construction). (Corner 4c, D3)
3. **Gate the collapse branch** (`:140-152`) — 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer` when `requireCredential`; the else keeps the dev-default. (Corner 4b, D2)
4. **Leave the `principal===null`→401 and throw→503 paths unchanged**; add NO verify-only branch. (Corner 4b, D2, EC-4)
5. **`app.ts` unchanged** — the env drives it; document `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` in the CHANGELOG. (Corner 3)
6. **Tests** (Corner 1): parse truth table; no-config+require→401 CREDENTIAL_REQUIRED+WWW-Authenticate; invalid-token+require→401 (different body); throw+require→503; exempt healthz+require→200; backward-compat default→dev-default resolves.

### Blocked questions

None — all 6 research questions answered with resolving citations (loopmem `middleware.ts:116-129` +
looprag `middleware/auth.ts:130-190`). Honest caveat: sibling-repo reference (not a `references/` clone) →
citation-density reads low, structurally expected for a "copy the sibling capability" milestone.
