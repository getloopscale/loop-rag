# Plan: r4-api-rate-limiting — In-memory sliding-window rate limiter per API key

> **Version 1.0** — adds a Hono middleware that enforces per-API-key request rate limiting on `/v1/*` endpoints. In-memory sliding-window counter (60 requests/minute default, configurable via `LOOPKNOWLEDGE_RATE_LIMIT_RPM` env). Returns `429 Too Many Requests` + `Retry-After` header when exceeded. Auth-exempt paths (`/v1/healthz`, `/v1/openapi.json`) are also rate-exempt. When auth is disabled (no `LOOPKNOWLEDGE_API_KEY`), rate-limiting uses client IP as the key. Deliberately simple (~4 tasks).

## Goal

> "Enable `looprag-api` to enforce per-client request rate limiting on `/v1/*` endpoints so that clients exceeding `LOOPKNOWLEDGE_RATE_LIMIT_RPM` (default 60) requests per minute receive `429 Too Many Requests` with `Retry-After` header, measured by `packages/api/tests/contract/rate-limit.contract.test.ts` returning GREEN with ≥ 6 assertions covering: under-limit → 200, at-limit → 429, Retry-After header present, auth-exempt bypass, configurable RPM, per-key isolation."

## Context

Auth baseline shipped (rc.17). ROADMAP cross-cutting table lists `r4-api-rate-limiting` as "after auth". loopmem has NO rate-limiting (empty search). We design from scratch using the existing in-memory `TokenBucket` pattern as inspiration (but HTTP rate-limiting uses sliding-window, not token-bucket — simpler for request counting).

### Project rules consulted

- `.claude/rules/architecture.md § 2 (DIP)` — rate-limiter interface injected via createApp
- **Unbreakable Rule 11 (YAGNI)** — no Redis-backed distributed limiter; no per-endpoint custom limits; no burst allowance. Single RPM cap per key = v1.
- **Unbreakable Rule 9** — no external rate-limit library; sliding-window counter is ~30 LoC.

## Baseline Context

### Files that will be touched

| File | LoC today | Why | Invariants |
|---|---|---|---|
| `packages/api/src/server/app.ts` | ~280 | Mount rate-limit middleware after auth, before routes | LoC ≤ 310 |
| `packages/api/src/server/middleware/rate-limit.ts` (NEW) | 0 | Hono middleware + sliding-window counter | ≤ 80 LoC |
| `packages/api/src/server/middleware/rate-limit.test.ts` (NEW) | 0 | Unit tests for counter | ≤ 60 LoC |
| `packages/api/tests/contract/rate-limit.contract.test.ts` (NEW) | 0 | Contract tests via createApp | ≤ 100 LoC |

## Prior Art & Related Work

- **Internal:** `packages/api/src/server/lib/token-bucket.ts` — different use case (embedding RPM) but demonstrates the in-memory counter pattern
- (no external precedent — loopmem lacks rate-limiting)

## Objective

- [ ] Sub-goal 1 — Under-limit requests pass through (200)
- [ ] Sub-goal 2 — Over-limit requests get 429 + Retry-After
- [ ] Sub-goal 3 — Auth-exempt paths (`/v1/healthz`, `/v1/openapi.json`) bypass rate-limit
- [ ] Sub-goal 4 — Per-key isolation (different API keys have independent counters)
- [ ] Sub-goal 5 — Configurable via `LOOPKNOWLEDGE_RATE_LIMIT_RPM` env (default 60)
- [ ] Sub-goal 6 — All gates GREEN

## ADRs

### D1 — In-memory sliding window (not Redis, not token-bucket)

**Decision:** Simple `Map<key, {count, windowStart}>` with 60s window. When `now - windowStart > 60s`, reset count. When `count >= rpm`, return 429.

**Rationale:** YAGNI — single-process API server doesn't need distributed state. Redis adds operational complexity for a feature most deployments won't hit. The sliding-window pattern is simpler than token-bucket for HTTP rate-limiting (no refill math, no sleep-and-retry logic).

**Alternatives rejected:**
- Redis-backed: rejected — adds new infrastructure dep for single-process server
- Token-bucket: rejected — overkill for simple request counting; token-bucket is better for variable-cost operations (like embedding tokens)
- Per-endpoint limits: rejected — YAGNI; uniform RPM per key is sufficient for v1

### D2 — Rate-limit key = API key (when auth enabled) OR client IP (when auth disabled)

**Decision:** Extract key from the Bearer token when auth is enabled; fall back to `c.req.header('x-forwarded-for') ?? c.req.raw.socket?.remoteAddress ?? 'anonymous'` when auth is disabled.

**Rationale:** Per-key isolation prevents one client from starving others. When auth is disabled (dev mode), IP-based limiting still prevents abuse.

**Alternatives rejected:**
- Always use IP: rejected — behind a reverse proxy, all requests share the same IP
- No rate-limit when auth disabled: rejected — dev servers can still be hammered

### D3 — Wiring triad pillar (c) DEFERRED

Consistent with rc.13-18.

## Dependency Graph

```
### T1.1 (rate-limit middleware + sliding-window counter)
     ↓
### T1.2 (app.ts wiring)
     ↓
### T2.1 (contract tests + CHANGELOG + final gates)
```

## Phases

### T1.1 — Rate-limit middleware + sliding-window counter

#### Why this step
Implement the middleware + counter in a single module.

#### Files to edit
- `packages/api/src/server/middleware/rate-limit.ts` (NEW)
- `packages/api/src/server/middleware/rate-limit.test.ts` (NEW)

#### TDD
```ts
// Unit: sliding window counter
const counter = createSlidingWindowCounter(5); // 5 RPM for test
expect(counter.check('key-a')).toBe(true);  // 1/5
expect(counter.check('key-a')).toBe(true);  // 2/5
// ... 3 more
expect(counter.check('key-a')).toBe(false); // 6/5 → blocked
expect(counter.check('key-b')).toBe(true);  // different key → independent
```

#### Acceptance criteria
- [ ] `createSlidingWindowCounter(rpm)` returns `{check(key): boolean, retryAfterSeconds(key): number}`
- [ ] Counter resets after 60s window
- [ ] `rateLimitMiddleware({rpm, exemptPaths})` returns Hono MiddlewareHandler
- [ ] 429 response includes `Retry-After` header (seconds until window reset)
- [ ] 5+ unit tests GREEN

#### DoD
- Unit tests GREEN; typecheck clean.

### T1.2 — app.ts wiring

#### Why this step
Mount `rateLimitMiddleware` on `/v1/*` AFTER auth (so we have the API key to use as rate-limit key) and BEFORE domain routes.

#### Files to edit
- `packages/api/src/server/app.ts` (modify)

#### TDD
```ts
// Verified via T2.1 contract tests
```

#### Acceptance criteria
- [ ] Middleware mounted in correct position (after auth, before routes)
- [ ] `LOOPKNOWLEDGE_RATE_LIMIT_RPM` env configures the limit (default 60)
- [ ] Exempt paths match auth-exempt paths

#### DoD
- Typecheck clean; wired.

### T2.1 — Contract tests + CHANGELOG + final gates

#### Why this step
End-to-end verification via createApp.

#### Files to edit
- `packages/api/tests/contract/rate-limit.contract.test.ts` (NEW)
- `CHANGELOG.md` (modify)

#### TDD
```ts
const app = createApp({});
// Sub-goal 1: under limit → 200
const r1 = await app.request('/v1/collections');
expect(r1.status).toBe(200);
// Sub-goal 2: over limit → 429
for (let i = 0; i < 3; i++) await app.request('/v1/collections'); // exhaust low RPM
const r2 = await app.request('/v1/collections');
expect(r2.status).toBe(429);
expect(r2.headers.get('retry-after')).toBeDefined();
// Sub-goal 3: exempt path bypasses
const r3 = await app.request('/v1/healthz');
expect(r3.status).toBe(200); // even after rate-limit hit
```

#### Acceptance criteria
- [ ] 6+ contract tests GREEN covering all sub-goals
- [ ] CHANGELOG entry
- [ ] All gates exit 0

#### DoD
- All gates GREEN.

## Coverage Matrix

| # | Requirement | Source | Mapped to |
|---|---|---|---|
| 1 | Under-limit → 200 | Goal | T1.1, T2.1 |
| 2 | Over-limit → 429 + Retry-After | Goal | T1.1, T2.1 |
| 3 | Auth-exempt paths bypass | ADR D2 | T1.2, T2.1 |
| 4 | Per-key isolation | ADR D2 | T1.1, T2.1 |
| 5 | Configurable RPM | Goal | T1.2, T2.1 |
| 6 | All gates GREEN | DoD | T2.1 |

**Coverage: 6/6 mapped (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | In-memory counter resets on server restart | LOW | Acceptable for v1; Redis-backed counter in future if needed |
| 2 | Single-process limit doesn't work behind load balancer with multiple instances | MEDIUM | Document in README; defer distributed limiter to ops slice |

## Unresolved Questions

(none — every decision resolved via YAGNI + simplicity)

## Failure scenarios

(none — no external I/O; pure in-memory counter)

## Global Definition of Done

- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN
- [ ] `pnpm --filter looprag-api test` GREEN (≥ +6 new tests)
- [ ] CHANGELOG entry present

## Final Phase: Integration Validation

T2.1 IS this phase.
