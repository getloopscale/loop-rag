# Plan: r4-api-auth-baseline — Bearer auth middleware (`LOOPKNOWLEDGE_API_KEY`)

> **Version 1.0** — mirrors `loopmem`'s auth pattern verbatim: `AuthVerifier` DIP interface + `BearerAuthVerifier` concrete impl reading `LOOPKNOWLEDGE_API_KEY` from env + `bearerAuth(verifier?)` Hono middleware mounted on `/v1/*`. Auth-exempt routes (`/healthz`) keep their current position (mounted BEFORE middleware). When `LOOPKNOWLEDGE_API_KEY` is undefined → auth disabled (dev/alpha mode); when empty/whitespace → fail-closed (auth required, no token accepts); when set → bearer compared via `crypto.timingSafeEqual` with length-check guard per EC-4. Deliberately small (~5 tasks): interface + impl + middleware + tests + app.ts wiring.

## Goal

> "Enable `looprag-api` to require API key authentication on all `/v1/*` endpoints so that requests without a valid `Authorization: Bearer <LOOPKNOWLEDGE_API_KEY>` header receive `401 Unauthorized` with `WWW-Authenticate: Bearer`, measured by `packages/api/tests/contract/auth.contract.test.ts` returning GREEN with ≥ 10 assertions covering: valid token → 200, missing header → 401, wrong token → 401, empty env → fail-closed 401, undefined env → pass-through, healthz auth-exempt."

## Context

All 7 R4.1 domain slices shipped (rc.9-rc.16). Every endpoint is currently unauthenticated — any HTTP client can POST/GET/DELETE without credentials. This was acceptable during MVP development but blocks production exposure. The ROADMAP cross-cutting table lists `r4-api-auth-baseline` as "before public exposure; after R4.1.5".

The user explicitly requested: "Use the same pattern as `../../loopmem`". That codebase implements:
- `AuthVerifier` DIP interface at `src/core/dip/auth-verifier.ts` — `verify(token: string): Promise<boolean>`
- `BearerAuthVerifier` at `src/server/auth/bearer-verifier.ts` — reads `THEMEMORY_API_KEY` from env; constant-time compare; EC-4 length guard
- `bearerAuth(verifier?)` middleware at `src/server/auth/middleware.ts` — Hono `MiddlewareHandler`; RFC 6750 case-insensitive `Bearer` scheme
- `createApp` mounts `app.use('/v1/*', bearerAuth(authVerifier))` AFTER auth-exempt routes (healthz, openapi.json) and BEFORE all domain handlers

We mirror this 1:1, substituting `LOOPKNOWLEDGE_API_KEY` for `THEMEMORY_API_KEY`.

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md § 2 (DIP)` — `AuthVerifier` interface lives outside the server module; concrete `BearerAuthVerifier` lives under `server/auth/`
- `.claude/rules/testing.md § 2 Pyramid` — contract tests exercise the middleware via `createApp` (in-memory repos, no pool needed)
- **Unbreakable Rule 9** — reuse loopmem's battle-tested pattern; `node:crypto.timingSafeEqual` for comparison
- **Unbreakable Rule 11 (YAGNI)** — no OAuth/OIDC/JWT; no per-endpoint scoping; no key rotation; no admin key management. Bearer + env key = v1 baseline.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit | Why it exists | Invariants |
|---|---|---|---|---|
| `packages/api/src/server/app.ts` | ~250 | `f8859c2` | Composition root | Insert `app.use('/v1/*', bearerAuth(authVerifier))` AFTER healthz + BEFORE domain routes; add `authVerifier?: AuthVerifier` slot to `CreateAppOptions`; LoC budget ≤ 280 |
| `packages/api/src/server/auth/auth-verifier.ts` (NEW) | 0 | — | DIP interface | ≤ 20 LoC |
| `packages/api/src/server/auth/bearer-verifier.ts` (NEW) | 0 | — | Concrete impl: `LOOPKNOWLEDGE_API_KEY` env read + `timingSafeEqual` compare | ≤ 60 LoC |
| `packages/api/src/server/auth/middleware.ts` (NEW) | 0 | — | Hono `bearerAuth(verifier?)` middleware factory | ≤ 50 LoC |
| `packages/api/src/server/auth/bearer-verifier.test.ts` (NEW) | 0 | — | Unit tests for verifier | ≤ 80 LoC |
| `packages/api/tests/contract/auth.contract.test.ts` (NEW) | 0 | — | Contract tests exercising middleware via `createApp` | ≤ 150 LoC |

### Current callers / dependents

- `CreateAppOptions.authVerifier` — currently declared as `readonly authVerifier?: never` (reserved slot since rc.9). This plan REMOVES the `never` and types it as `AuthVerifier`.
- `/healthz` — mounted at `app.ts:154` via `registerHealthzRoute(app)` BEFORE domain routes. MUST remain auth-exempt.

### Domain glossary

- **bearer token** — the `<token>` portion from `Authorization: Bearer <token>` per RFC 6750 § 2.1
- **fail-closed** — when `LOOPKNOWLEDGE_API_KEY` is empty/whitespace, auth is required but no token can satisfy it (every request gets 401). Operator must `unset` the env var to disable auth, not blank it.
- **auth-exempt** — routes mounted BEFORE the `bearerAuth` middleware in Hono's middleware chain; they resolve without hitting auth. Currently: `/healthz`.

### Architecture boundaries affected

NEW boundary: `server/auth/` module. `AuthVerifier` interface lives here (not in `core/` — YAGNI; we don't have a `core/` layer in the api package). Concrete `BearerAuthVerifier` also lives here. Both are within the `server/` boundary.

## Prior Art & Related Work

- **External precedent (on-disk):** `../../loopmem/src/server/auth/middleware.ts` + `../../loopmem/src/server/auth/bearer-verifier.ts` + `../../loopmem/src/core/dip/auth-verifier.ts` — production-tested pattern on the sibling `loopmem` project. Mirrors verbatim per user request.
- **Internal precedent:** `packages/api/src/server/_internal/webhook-signing.ts` (rc.15) — same `timingSafeEqual` + length-guard pattern (EC-3 absorption). Proven safe.

## Objective

- [ ] Sub-goal 1 — `LOOPKNOWLEDGE_API_KEY` set → requests without valid bearer → 401 + `WWW-Authenticate: Bearer`
- [ ] Sub-goal 2 — `LOOPKNOWLEDGE_API_KEY` set → requests with valid bearer → pass through to handler (200/201/etc.)
- [ ] Sub-goal 3 — `LOOPKNOWLEDGE_API_KEY` undefined → all requests pass through (auth disabled; dev mode)
- [ ] Sub-goal 4 — `LOOPKNOWLEDGE_API_KEY` empty/whitespace → fail-closed (every request 401)
- [ ] Sub-goal 5 — `/healthz` always auth-exempt regardless of env
- [ ] Sub-goal 6 — `pnpm typecheck && lint && test` GREEN

## ADRs

### D1 — Mirror loopmem auth pattern 1:1

**Decision:** Same `AuthVerifier` interface shape, same `bearerAuth` middleware factory, same env-key semantics (undefined → disabled, empty → fail-closed, value → enforce). Env var name `LOOPKNOWLEDGE_API_KEY` per project naming convention (`LOOPKNOWLEDGE_*` prefix).

**Rationale:** User requested explicitly. Battle-tested on sibling project (production since 2026-05). Same Hono framework, same DIP discipline. Minimizes design divergence across the LoopScale ecosystem.

**Alternatives rejected:**
- OAuth2/OIDC: YAGNI for v1 baseline; can swap behind `AuthVerifier` interface later
- Per-endpoint API key scoping: YAGNI; single key per deployment is sufficient for alpha
- Custom header (`X-API-Key`): rejected — `Authorization: Bearer` is RFC 6750 standard; ecosystem tools (Postman, curl, SDKs) understand it natively

### D2 — Wiring triad pillar (c) DEFERRED

**Decision:** Runtime metric deferred to `r4-api-observability` (consistent with rc.13-16).

**Alternatives rejected:** Same as prior slices.

## Dependency Graph

```
### T1.1 (AuthVerifier interface)
     ↓
### T1.2 (BearerAuthVerifier impl + unit tests)
     ↓
### T1.3 (bearerAuth middleware)
     ↓
### T2.1 (contract tests + app.ts wiring)
     ↓
### T2.2 (ROADMAP + CHANGELOG + final gates)
```

## Phases

### T1.1 — `AuthVerifier` DIP interface

#### Why this step
**Action:** Define `AuthVerifier` interface with `verify(token: string): Promise<boolean>`.

**Reasoning:** DIP (architecture.md § 2). Handler/middleware depends on interface; concrete impl injected at composition root. loopmem's 12th DIP interface — we mirror it.

#### Files to edit
- `packages/api/src/server/auth/auth-verifier.ts` (NEW)

#### TDD
```ts
// Type-level check — compile-time only
const verifier: AuthVerifier = { verify: async (_t: string) => true };
expect(typeof verifier.verify).toBe('function');
```

#### Acceptance criteria
- [ ] `AuthVerifier` interface exported with single `verify(token: string): Promise<boolean>` method
- [ ] JSDoc documents constant-time requirement + length-check requirement

#### DoD
- Typecheck clean.

### T1.2 — `BearerAuthVerifier` concrete impl + `readApiKey` + unit tests

#### Why this step
**Action:** Implement `readApiKey()` (env reader with fail-closed semantics) + `BearerAuthVerifier` class implementing `AuthVerifier.verify` via `timingSafeEqual` with length guard.

**Reasoning:** Mirror of loopmem's `bearer-verifier.ts`. EC-4 length guard proven in rc.15 webhook-signing (same `timingSafeEqual` + length-check pattern).

#### Files to edit
- `packages/api/src/server/auth/bearer-verifier.ts` (NEW)
- `packages/api/src/server/auth/bearer-verifier.test.ts` (NEW)

#### TDD
```ts
// readApiKey
expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: 'secret' })).toBe('secret');
expect(readApiKey({})).toBeUndefined(); // auth disabled
expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: '' })).toBe(''); // fail-closed sentinel
expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: '  ' })).toBe(''); // whitespace → fail-closed

// BearerAuthVerifier
const v = new BearerAuthVerifier('my-key');
expect(await v.verify('my-key')).toBe(true);
expect(await v.verify('wrong')).toBe(false);
expect(await v.verify('')).toBe(false);
// fail-closed: empty-string key rejects everything
const fc = new BearerAuthVerifier('');
expect(await fc.verify('')).toBe(false);
expect(await fc.verify('anything')).toBe(false);
```

#### Acceptance criteria
- [ ] `readApiKey` returns `undefined` when env unset, `''` when empty/whitespace, raw value otherwise
- [ ] `BearerAuthVerifier.verify` uses `timingSafeEqual` with length guard
- [ ] Fail-closed sentinel: `BearerAuthVerifier('')` rejects ALL tokens
- [ ] 8+ unit tests GREEN

#### DoD
- Unit tests GREEN; typecheck + lint clean.

### T1.3 — `bearerAuth(verifier?)` Hono middleware

#### Why this step
**Action:** Implement middleware factory: reads `LOOPKNOWLEDGE_API_KEY` → if undefined, pass through → extract bearer token → call `verifier.verify(token)` → 401 on failure with `WWW-Authenticate: Bearer`.

**Reasoning:** Hono `MiddlewareHandler` shape mirrors loopmem's `middleware.ts`. RFC 6750 case-insensitive scheme parsing.

#### Files to edit
- `packages/api/src/server/auth/middleware.ts` (NEW)

#### TDD
```ts
// Tested via T2.1 contract tests (middleware exercises full Hono app)
// Unit-level: verify middleware factory returns a function
const mw = bearerAuth();
expect(typeof mw).toBe('function');
```

#### Acceptance criteria
- [ ] `bearerAuth(verifier?)` returns `MiddlewareHandler`
- [ ] Extracts token from `Authorization: Bearer <token>` (case-insensitive `Bearer`)
- [ ] 401 + `WWW-Authenticate: Bearer` on missing/invalid token when auth enabled
- [ ] Pass-through when `LOOPKNOWLEDGE_API_KEY` undefined (auth disabled)

#### DoD
- Typecheck clean; full behavior verified by T2.1 contract tests.

### T2.1 — Contract tests + app.ts wiring

#### Why this step
**Action:** Wire `bearerAuth(authVerifier)` in `createApp` AFTER healthz + BEFORE domain routes. Change `authVerifier?: never` to `authVerifier?: AuthVerifier` in `CreateAppOptions`. Write contract tests exercising all sub-goals.

**Reasoning:** Composition root (architecture.md § 2). Mount order is load-bearing (Hono executes middleware along matched path; auth-exempt routes MUST be registered BEFORE the middleware).

#### Files to edit
- `packages/api/src/server/app.ts` (modify)
- `packages/api/tests/contract/auth.contract.test.ts` (NEW)

#### TDD
```ts
// With auth verifier injected
const app = createApp({ authVerifier: new BearerAuthVerifier('test-key') });

// Sub-goal 1: no header → 401
const r1 = await app.request('/v1/collections');
expect(r1.status).toBe(401);
expect(r1.headers.get('www-authenticate')).toBe('Bearer');

// Sub-goal 2: valid header → 200
const r2 = await app.request('/v1/collections', {
  headers: { authorization: 'Bearer test-key' },
});
expect(r2.status).toBe(200);

// Sub-goal 5: healthz exempt
const r3 = await app.request('/healthz');
expect(r3.status).toBe(200);

// Sub-goal 3: no verifier → pass through
const appNoAuth = createApp({});
const r4 = await appNoAuth.request('/v1/collections');
expect(r4.status).toBe(200);

// Sub-goal 1: wrong token → 401
const r5 = await app.request('/v1/collections', {
  headers: { authorization: 'Bearer wrong-key' },
});
expect(r5.status).toBe(401);

// case-insensitive Bearer
const r6 = await app.request('/v1/collections', {
  headers: { authorization: 'bearer test-key' },
});
expect(r6.status).toBe(200);
```

#### Acceptance criteria
- [ ] `CreateAppOptions.authVerifier` typed as `AuthVerifier` (not `never`)
- [ ] `bearerAuth(authVerifier)` mounted AFTER healthz, BEFORE domain routes
- [ ] When `authVerifier` undefined + `LOOPKNOWLEDGE_API_KEY` undefined → middleware disabled (dev mode)
- [ ] 10+ contract tests GREEN covering all 6 sub-goals
- [ ] Existing contract tests for collections/documents/retrievals/answers/webhooks/chunks STILL PASS (they don't inject `authVerifier` → auth disabled → pass-through)

#### DoD
- Contract tests GREEN; all existing tests GREEN; typecheck + lint clean.

### T2.2 — ROADMAP + CHANGELOG + final gates

#### Why this step
**Action:** Update ROADMAP cross-cutting table (`r4-api-auth-baseline` DONE). CHANGELOG entry. Final gate commands.

#### Files to edit
- `packages/api/ROADMAP.md` (modify)
- `CHANGELOG.md` (modify)

#### TDD
```bash
expect(grep -c "r4-api-auth-baseline" packages/api/ROADMAP.md).toBeGreaterThanOrEqual(1)
expect(grep -c "auth" CHANGELOG.md).toBeGreaterThanOrEqual(1)
expect(pnpm -r typecheck && echo ok).toContain('ok')
expect(pnpm -r lint && echo ok).toContain('ok')
expect(pnpm --filter looprag-api test && echo ok).toContain('ok')
expect(pnpm --filter looprag test && echo ok).toContain('ok')
```

#### Acceptance criteria
- [ ] ROADMAP cross-cutting row updated
- [ ] CHANGELOG `[Unreleased] § Added` entry
- [ ] All 4 gate commands exit 0

#### DoD
- All gates GREEN.

## Coverage Matrix

| # | Requirement | Source | Mapped to |
|---|---|---|---|
| 1 | AuthVerifier DIP interface | architecture.md § 2 + loopmem mirror | T1.1 |
| 2 | BearerAuthVerifier constant-time compare + length guard | loopmem + EC-4 | T1.2 |
| 3 | readApiKey env semantics (undefined/empty/value) | loopmem EC-1 | T1.2 |
| 4 | bearerAuth Hono middleware (RFC 6750) | loopmem middleware.ts | T1.3 |
| 5 | app.ts mount order (healthz exempt) | loopmem app.ts precedent | T2.1 |
| 6 | All sub-goals tested (401/200/pass-through/fail-closed/exempt) | Goal | T2.1 |
| 7 | ROADMAP + CHANGELOG | Unbreakable Rule 6 | T2.2 |
| 8 | Wiring triad (c) DEFERRED | ADR D2 | (deferred) |

**Coverage: 8/8 mapped (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Single API key per deployment — no per-user isolation | MEDIUM | Acceptable for alpha; per-user keys via admin API in future slice (loopmem already has this) | follow-up slice |
| 2 | Key in env var — visible to anyone with shell access to the deployment | LOW | Standard practice (Stripe, OpenAI, Anthropic all use env-based API keys); secrets manager in production | ops |
| 3 | Existing integration tests may break if LOOPKNOWLEDGE_API_KEY is accidentally set in test env | LOW | Tests don't inject authVerifier → middleware disabled by default; env isolation via vitest env | implementer |

## Unresolved Questions

(none — every decision is resolved at plan time via loopmem precedent)

## Failure scenarios

External I/O: none (auth is pure in-memory comparison; env read is synchronous).

(none — no external I/O touched)

## Global Definition of Done

- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN
- [ ] `pnpm --filter looprag-api test` GREEN (≥ +10 new tests)
- [ ] `pnpm --filter looprag test` GREEN (no regression)
- [ ] Every NEW file ≤ 500 LoC
- [ ] Wiring triad (a) + (b) present; (c) DEFERRED via ADR D2
- [ ] CHANGELOG entry present

## Final Phase: Integration Validation

T2.2 IS this phase.
