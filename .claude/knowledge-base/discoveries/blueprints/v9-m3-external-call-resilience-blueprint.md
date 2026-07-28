# Blueprint: External-call resilience — circuit breaker, one retry layer, request deadline

> **Version 1.0** — This blueprint synthesizes how ten cloned reference projects actually implement (or
> decline to implement) circuit breaking, bounded retry, and request deadlines, so that ROADMAP-v9 `## M3`
> can choose breaker **granularity**, **threshold-calibration method**, **retry-layer placement**,
> **retry × breaker × deadline composition order**, and **observability surface** from measured prior art
> instead of a guess. Three working circuit breakers were found and read end-to-end — two in **nango**
> (`packages/webhooks`, `packages/logs`) and one in **superglue** (`packages/core/notifications`) — and they
> disagree with each other on every axis that matters. Vendor retry policy was read in **openai-node**,
> **anthropic-sdk** and **stripe-node** to price the milestone's own Top Risk #2 (`maxRetries:0` discards
> provider-specific handling). Job-runner retry semantics came from **pg-boss** (the queue theo-rag runs),
> **bullmq** and **inngest-js**. Deadline propagation came from those three SDKs plus
> **mcp-typescript-sdk**. **composio** was confirmed as a null result. The headline findings are
> uncomfortable: **no reference adopts a circuit-breaker library**, **no reference emits a single numeric
> metric or state-transition event from any breaker**, **no reference distinguishes retryable from
> non-retryable failures when counting toward the trip threshold**, and **not one threshold in the entire
> corpus carries a written rationale**.

**Slug:** `v9-m3-external-call-resilience`
**Source plan:** `.claude/knowledge-base/discoveries/plans/v9-m3-external-call-resilience-plan.md` (v1.1)
**Owner:** paulohenriquevn
**Generated:** 2026-07-27 via `/discover-execute`
**Confidence verdict:** `SHIPPABLE_WITH_CAVEATS` (89.0, scored 2026-07-27) — 4/4 corners · **45/45 citations
verified, 0 fabricated** · 10/10 sections + 5 ADRs. Two soft floors fired, both capping at 89:
`soft_floor_smell_density_high` (25 hits, mostly hedging verbs) and `soft_floor_citation_density_low`
(0.99 unique citations per 200 words, against a 1.0 floor). Both left unremediated deliberately —
recommendations here are proposals, so hedged language is accurate, and the density gap closes only by
padding unique paths. Rewriting prose or adding citations to move a style metric would overstate confidence
(Unbreakable Rule 3). `/discover-improve` not run — `cycle-discover` invokes it only on `NEEDS_REVISION`.

**Reference clones read (pinned, per plan ADR D5):** nango `36e6462` · stripe-node `b8e8c23` · openai-node
`7c35bcd` · anthropic-sdk `ab700dc` · superglue `93ca941` · composio `a3e58a4` · pg-boss `2f44efd` · bullmq
`3fe7cb1` · inngest-js `f126ac7` · mcp-typescript-sdk `e12cbd7`.

## Context

ROADMAP-v9 `## M3` closes the audit's **consensus-level** (Nygard) gap: zero circuit breakers against ~20
external dependencies, nested retry layers, and a missing request deadline on `POST /v1/answers` while its
SSE sibling cancels upstream work. The milestone names its own two Top Risks — (1) a mis-calibrated breaker
that opens under normal load, because thresholds came from a guess rather than a measurement; (2) disabling
vendor-SDK retries silently discarding provider-specific handling such as OpenAI's `Retry-After`. Neither is
answerable without reading prior art, which is what this cycle exists for.

The re-verified repository baseline (plan § *Re-verified repository baseline*, ADR D4) corrects the roadmap
in four places that change what M3 should plan: there are **four** retry layers rather than two (shared
`executeWithBackoff`, vendor SDK, per-connector loops, pg-boss job retries); **four** connectors carry their
own retry loop while **nine** have none at all, so the defect is asymmetry rather than uniform nesting;
`c.req.raw.signal` is used **nowhere** in the repo, so the EST-7 framing is wrong about both routes, not one;
and the in-repo SDK already implements a **better** retry policy than `packages/core` (honors `Retry-After`
capped at 60s, filters retryable statuses, forces `maxRetries=0` for non-idempotent verbs).

Project rules that bound anything recommended here: `.claude/rules/architecture.md` § 2 (a breaker is
infrastructure — the domain declares the interface, the composition root wires the concrete);
`.claude/rules/error-handling.md` § 2 (recoverable vs unrecoverable must be distinguished — this turns out to
be the single most-violated rule across the whole corpus); `.claude/rules/testing.md` § 4.1 (the DoD's
"não basta existir a classe" is a negative-case obligation); `.claude/rules/parsimony-ladder.md` rungs 2–4
(adopt before building); `.claude/rules/deps-audit-golden-rule.md` § 6 (criteria any adopted library must
survive).

## Objective

Enable the M3 implementation plan to decide breaker granularity, threshold calibration, retry-layer
placement, composition order, and observability with cited prior art on **both** sides of every fork — and to
know precisely which questions the prior art does **not** answer, so those become explicit ADRs rather than
silent assumptions.

---

## Coverage Corner 1 — Integration Tests

### nango — the only reference that tests a full three-state breaker

The plan's v1.1 edit (EC-1) was written on the belief that nango's 3-state breaker was near-untested. **That
belief was wrong and is retracted** (correction recorded in
`.claude/knowledge-base/reviews/v9-m3-external-call-resilience-edge-cases-2026-07-27.md`). The unit file is
genuinely thin — `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.unit.test.ts:8`
is a single `it('execute runs fn when getState redis fails')` asserting fail-open when Redis is unreachable,
with zero state transitions. But a second file, **not globbed by the edge-case pass**, covers everything:
`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts`, 17 `it()`
blocks under `describe`s literally named `when CLOSED` / `when OPEN` / `when HALF_OPEN`.

**Per-transition coverage.** This table is the direct input to M3's "breaker opens and half-opens, proven by
test" DoD bullet.

| Transition | nango webhooks (3-state) | nango logs (2-state) | superglue |
|---|---|---|---|
| `closed → open` | `should reject execution` — `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:100` | `should open circuit after failure threshold is reached` — `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts:31` | **no test found in any reference** |
| `open → half-open` | `should transition to HALF_OPEN after cooldown` — `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:115` | **no half-open state exists** (`'healthy' \| 'unhealthy'`, `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:2`) | **no test found in any reference** |
| `half-open → closed` | `should close circuit if recovery attempt succeeds in HALF_OPEN state` — `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:150`; dup at `:216` | analogue only: `should close circuit after recovery threshold is reached` — `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts:87` | **no test found in any reference** |
| `half-open → open` (probe failed) | `should reopen circuit if recovery attempt fails in HALF_OPEN state` — `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:129`; dup at `:195` | analogue only: `should reset recovery counter on failed health check` — `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts:93` | **no test found in any reference** |

Bonus coverage the four-row grid misses, all in the same nango integration file: per-key state isolation
(`:82`), failure-window expiry (`:66`), auto-reset via Redis TTL (`:254`), and — notably — the documented
concurrent-probe concession is itself pinned by a test, `can allow multiple attempts recovery` at `:233`,
which fires three concurrent `execute` calls after cooldown and asserts all three pass (`:248`).

**superglue's breaker has no test at all**, verified three ways: `ls` of
`.claude/knowledge-base/references/superglue/packages/core/notifications/` returns only `index.ts`,
`notification-service.ts`, `notifiers/`, `rate-limiter.ts`, `types.ts`; `find` for `*test*` in that directory
returns nothing; and a grep for `NotificationService` across `*.test.ts` returns nothing. The breaker logic
at `.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:130`
(trip at `:182`, reject at `:64`, reset at `:142`) is entirely unprotected.

**Three different determinism strategies, and only two are actually deterministic.**

1. **Vitest fake timers** — `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts:10` (`vi.useFakeTimers()`) driven by `await vi.advanceTimersByTimeAsync(1000)` at `:33`. The `Async` variant is load-bearing: the implementation re-schedules itself inside an async `setTimeout` callback (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:24`), so the microtask queue must flush between ticks or the recursion never lands.
2. **Scheduler disabled, tick called manually** — `.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.unit.test.ts:244` passes `healthCheckIntervalMs: 0`, which makes the constructor skip scheduling (guard at `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:17`), then drives state by calling `await circuitBreaker.run()` directly at `:249`–`:250`. The cleanest technique in the corpus.
3. **Real wall-clock sleep with shrunken constants** — the 3-state breaker's tests cannot fake time, because the deadline lives in Redis (`untilMs` compared against `Date.now()`, `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:120`) and the TTL is enforced by the Redis server. So the test sleeps for real: `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:24-26` is `setTimeout(resolve, cooldownDurationSecs * 1001)` against a cooldown shrunk to 2s and a window shrunk to 1s (`:16-17`). The `* 1001` fudge factor is a hand-tuned race margin.

**Deterministic time and a real external state store are mutually exclusive.** That is the trade-off M3
inherits the moment it chooses a shared/distributed breaker over an in-process one.

**Nobody proves the breaker blocked the call.** The strongest assertion in the corpus is
`.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.unit.test.ts:253`, which asserts
`rejects.toThrow('unhealthy')` — with a `vi.fn()` backend sitting right there at `:221` and **no**
`expect(backend.search).not.toHaveBeenCalled()`. The webhooks tests infer non-invocation from an `Err` return
where the stub would have returned `Ok` (`:100`, asserting the exact message at `:111`), which is inference,
not assertion. And the logs breaker's actual blocking method, `guard()`
(`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:63`), **is never called
by any test in the repository** — every assertion in that 114-line file reads `isUnhealthy()` instead.

### stripe-node, nango, inngest-js — proving retry counts and bounds

| Project | Failure injection | Attempt-count assertion | `Retry-After` tested? | Max-attempt bound tested? | Non-retryable tested? |
|---|---|---|---|---|---|
| stripe-node | **`nock` HTTP interceptor** chained per attempt, plus a **real local HTTP server** for timeouts | counter incremented in the nock reply callback, then `expect(nReceivedRequests).to.equal(2)` — `.claude/knowledge-base/references/stripe-node/test/RequestSender.spec.ts:1242`; real-server variant `:1120` | only as a **pure function** — `expect(sender._getSleepTimeInMS(2, 3)).to.equal(3000)` at `:1843`; no reply ever sets the header | yes, black-box and white-box (`_shouldRetry` at `:126`) | yes — `should not retry on a 400 error` `:1297`; `should not retry when a header says not to` `:1319` |
| nango (utils) | stub closure with captured counter, no HTTP | `expect(count).toBe(3)` — `.claude/knowledge-base/references/nango/packages/utils/lib/retry.unit.test.ts:40` | no | **yes, the cleanest in the corpus** — `should throw error after max attempts` `:24` | yes — `:43` and `:63`, both asserting `count === 1` |
| nango (proxy) | hand-constructed `AxiosError` objects — pure decision tests, no transport | none (no attempts made) | **yes, asserts the computed wait** — `{ found: true, reason: 'after', wait: 1000 }` at `.claude/knowledge-base/references/nango/packages/shared/lib/services/proxy/retry.unit.test.ts:66` | n/a | yes, table-driven `it.each([200,300,400])` at `:95` |
| inngest-js | **real HTTP server** on a random port (`.claude/knowledge-base/references/inngest-js/packages/test-harness/src/testApp.ts:64`), throw inside `step.run` | **attempt-ordinal array**, `expect(state.aAttempts).toEqual([0, 1])` — `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/retry.test.ts:56`. Strictly stronger than a count | yes, its own test — but asserts the **emitted header**, `expect(res.headers.get(headerKeys.RetryAfter)).toBe("600")` at `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/retryAfterError.test.ts:82` | indirectly, via `waitForRunFailed()` after `[0,1]` | yes — `NonRetriableError` asserts `NoRetry` true **and** `RetryAfter` null at `:98-99` |

**Not one project asserts a slept duration.** Every one decomposes to avoid it: stripe asserts the computed
sleep, nango-proxy the computed wait, inngest the emitted header. The wall-clock gap between attempt N and
N+1 is verified by no test in the corpus — a null result worth knowing before M3 writes an acceptance
criterion that implies otherwise.

Both projects also neutralize backoff to keep suites fast, by very different means: stripe **monkey-patches a
live instance**, `realStripe.charges._getSleepTimeInMS = () => 0` at
`.claude/knowledge-base/references/stripe-node/test/RequestSender.spec.ts:842`; nango passes
`delayMs: () => 0` as a proper injection point at
`.claude/knowledge-base/references/nango/packages/utils/lib/retry.unit.test.ts:18`. Same goal, opposite design
quality — and the nango form is the one compatible with `.claude/rules/architecture.md` § 2.

**Corroborated across ≥ 2 independent projects:** counter-in-the-stub attempt counting (nango, stripe,
inngest); canned-failure stub rather than transport mocking (nango webhooks `:21`, nango utils `:12`, inngest
`:42`); explicit non-retryable-path testing (four independent files); zeroing the delay for speed (stripe,
nango); asserting a computed delay rather than an elapsed one (stripe, nango); real external dependency plus
real sleeps at the integration tier (nango+Redis, stripe+local server); an explicit "it gives up" bound
(nango, stripe, inngest). **Single-source only:** fake timers for breaker state (nango logs alone), `nock`
interceptor chaining (stripe alone), white-box testing of the retry predicate (stripe alone),
attempt-*ordinal* assertion (inngest alone), per-key circuit isolation and concurrent-probe admission (nango
webhooks alone).

---

## Coverage Corner 2 — Dependencies

### Build vs adopt: the answer is split, and not the one the ladder predicts

Exact command run across all reference projects:

```
grep -rn "opossum\|cockatiel\|circuit-breaker\|circuitbreaker\|p-retry\|async-retry\|axios-retry\|exponential-backoff" --include=package.json .
```

**Three hits, all the same package, none of them a breaker:**
`.claude/knowledge-base/references/nango/packages/utils/package.json:23`,
`.claude/knowledge-base/references/nango/packages/shared/package.json:44`, and
`.claude/knowledge-base/references/nango/packages/server/package.json:52`, each declaring
`"exponential-backoff": "3.1.1"`. **Zero hits** for `opossum`, `cockatiel`, `p-retry`, `async-retry`,
`axios-retry`.

The second half of the search — imports of the breaker sources themselves, which a vendored breaker would
only show there — confirms it:

| Source | LOC | Resilience imports |
|---|---|---|
| `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts` | 170 | `rate-limiter-flexible` (`:1`) — used as the **failure counter**, not as a breaker |
| `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts` | 75 | **zero imports** — pure stdlib |
| `.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts` | 152 | `exponential-backoff` (`:4`) |
| `.claude/knowledge-base/references/nango/packages/shared/lib/services/proxy/retry.ts` | 269 | none resilience-specific |
| `.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts` | 377 | none |
| `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts` | 788 | **zero third-party** |

So the corpus does **not** say "everybody hand-rolls". It says something sharper: **retry is a solved,
adoptable problem and breaking is not.** Nango adopts a backoff library for the simple case, yet its two
production retry paths (`retryFlexible` at
`.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts:52`, and the proxy retry) are hand-rolled
anyway — with the rationale written down at `:45-51`: the library could not pass the attempt number through
to the callee, nor let the error mutate the wait. That is exactly what `Retry-After` handling requires. The
adopted dependency survives only as a 2-line wrapper at `:97`.

**Build-cost datapoints for the parsimony-ladder decision:** the cheapest usable breaker is **75 LOC with
zero dependencies** — but it is health-check-polled and process-local. The distributed, per-key breaker costs
**170 LOC plus a Redis dependency**, and its configuration surface is 4 env vars
(`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:659-662`). superglue's is
~40 LOC of logic embedded in a 377-line service.

### What the job runner already guarantees

| Option | pg-boss default | Anchor |
|---|---|---|
| `retryLimit` | **2** | `.claude/knowledge-base/references/pg-boss/src/plans.ts:38` |
| `retryDelay` | **0 seconds** | `.claude/knowledge-base/references/pg-boss/src/plans.ts:39` |
| `retryBackoff` | **false** | `.claude/knowledge-base/references/pg-boss/src/plans.ts:41` |
| `expireInSeconds` | **900 (15 min)** | `.claude/knowledge-base/references/pg-boss/src/plans.ts:35` |

**Stock pg-boss retries a failed job twice, immediately, with zero spacing** — three back-to-back executions
before anyone writes a line of retry code. Validation of these options lives at
`.claude/knowledge-base/references/pg-boss/src/attorney.ts:276-280`. When `retryBackoff: true` is enabled the
SQL applies half-fixed/half-random jitter capped at exponent 16
(`.claude/knowledge-base/references/pg-boss/src/plans.ts:1236-1243`). Two subtleties M3 should know:
`retry_count` is incremented **on fetch, not on failure**
(`.claude/knowledge-base/references/pg-boss/src/plans.ts:986`), so attempts are consumed by expirations and
heartbeat losses the handler never observed as errors
(`.claude/knowledge-base/references/pg-boss/src/plans.ts:1151`, `:1161`); and the dead-letter copy inherits
the **DLQ queue's** retry config, not the original job's
(`.claude/knowledge-base/references/pg-boss/src/plans.ts:1328-1342`), which contradicts the docs at
`.claude/knowledge-base/references/pg-boss/docs/api/queues.md:43`.

bullmq is the mirror image: default `attempts: 0`
(`.claude/knowledge-base/references/bullmq/src/classes/job.ts:219`) with the guard at `:781` means **no retry
at all** unless asked. It ships exactly two built-in strategies, `fixed` and `exponential`
(`.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts:10-33`), with opt-in jitter defaulting to
0 (`.claude/knowledge-base/references/bullmq/src/interfaces/backoff-options.ts:21`). Crucially, **a custom
strategy can read the error**: the signature is `(attemptsMade, type?, err?, job?)`
(`.claude/knowledge-base/references/bullmq/src/types/backoff-strategy.ts:3-8`) and `err` is forwarded at
`.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts:57`. So `Retry-After` **can** be honored at
the job layer — though neither built-in does (grep for `retry-after` in `bullmq/src`: zero hits).

inngest takes the third position: `RetryAfterError`
(`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/RetryAfterError.ts:14`) does
not sleep in-process at all — it converts the delay to integer seconds (`:53-58`) and returns it as an HTTP
`retry-after` **response header** (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:1043`)
so the platform owns the timer. Default retries is 3, documented at
`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts:663-667`, but
the SDK leaves it `undefined` when unset (`:158`) — the default lives server-side, not in the repo.

**Nobody warns about nesting.** A search for `thundering herd|retry storm|amplif|nested retry|retry inside|
your own retry|already retr` across `pg-boss/docs`, `bullmq/docs`, `bullmq/src`, `pg-boss/src` and
`inngest-js/packages/inngest/src` returned only unrelated changelog matches and one comment about step-state
memoization (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/execution/engine.ts:870`).
**None of the three documents, comments on, or warns about running a retry loop inside a job handler.** The
closest is bullmq's idempotency page (`.claude/knowledge-base/references/bullmq/docs/gitbook/patterns/idempotent-jobs.md:5`),
which addresses side-effect duplication, not upstream amplification. All three silently assume the handler
makes one attempt.

**Attempt multiplication.** Layer-3 grounding: stripe defaults to `maxNetworkRetries: 2` → 3 HTTP calls
(`.claude/knowledge-base/references/stripe-node/src/stripe.core.ts:1135-1138`); nango's webhook retry default
is 2 → 3 (`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:658`);
`retryWithBackoff` defaults to 5 attempts (`.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts:98`).

| Stack | Job | × in-call | × SDK | Worst-case upstream calls |
|---|---|---|---|---|
| pg-boss defaults, bare handler | 3 | 1 | 1 | **3**, all back-to-back (`retryDelay: 0`) |
| pg-boss defaults + a vendor SDK at its default | 3 | 1 | 3 | **9** |
| pg-boss defaults + a 3-try in-call loop + SDK default | 3 | 3 | 3 | **27** |
| pg-boss defaults + a 5-try backoff helper + SDK default | 3 | 5 | 3 | **45** |
| bullmq default (`attempts: 0`) | 1 | 1 | 1 | **1** — safe by default |

The pg-boss row is the one that matters here: **with stock defaults and a stock vendor client you are already
at 9 upstream calls per logical job, the first three separated by zero delay** — which is the shape of
theo-rag's `connector_sync`, enqueued with no `SendOptions` at all.

---

## Coverage Corner 3 — Tools

### Observability: the corpus has essentially none

Command run per file: `grep -nE "metric|counter|histogram|gauge|logger\.|logMessage|emit\(|telemetry|observ|span"`.

| Project / file | Signal kind | Name | Tenant/provider dimension | Emitted when |
|---|---|---|---|---|
| nango webhooks breaker | **nothing** | — | — | never — OPEN (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:102`), HALF_OPEN (`:118`), re-OPEN (`:127`) and CLOSE (`:137`) are all silent |
| nango webhooks — rejection | structured log, **one layer up** | `Skipping retry HTTP call (reason: circuit_breaker_open) [n/max]` | `logCtx`; the breaker key (the URL) is **not** a field | every rejected call — `.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:347` |
| nango logs breaker | **nothing** | — | — | never — `:40` and `:50` both silent |
| nango logs — rejection | **thrown Error only** | `Logs storage circuit breaker is unhealthy - failing fast` | none — names no backend | `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:65`, at 15 call sites |
| nango proxy retry | **structured log with a typed `retry` field** — best in corpus | `retry: { attempt, max, waited }` | `context:'proxy'` + ambient operation context | every attempt — `.claude/knowledge-base/references/nango/packages/shared/lib/services/proxy/request.ts:309`; shape at `.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts:40-44` |
| superglue | structured log | `Slack notifications disabled due to repeated failures` | **`{ orgId }`** — the only tenant id in a structured field anywhere | on suppressed send, at `debug` — `.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:64` |
| stripe-node | **event emitter** | `'request'` / `'response'` | `account`, `idempotency_key`, `request_id`, `elapsed` | once per **attempt** — emit at `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:665`; shapes at `.claude/knowledge-base/references/stripe-node/src/Types.ts:86` |

**Gap list — what no reference emits.** (1) **No numeric metric of any kind** — no Prometheus, StatsD or OTel
counter in any of the six files. (2) **No tracing** — zero `span` hits; the only `telemetry` occurrence is
Stripe reporting *to Stripe* (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:482`).
(3) **No breaker state-transition event whatsoever** — an operator cannot answer *"when did the breaker for
provider X open?"* from any reference implementation. (4) **No suppressed-load counter**; the best case is a
grep-able warn string, the worst is a bare throw. (5) **Provider identity missing from every breaker signal**
except superglue's `orgId`. (6) **No time-in-state or recovery-latency signal.** (7) **Half-open probe
outcome is unobservable** — `executeWithRecovery` takes different branches on probe success vs failure
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:125-138`) and emits nothing
on either, so flapping is invisible. (8) **Breaker internal errors are swallowed silently** — three bare
`catch` blocks at `:149`, `:158`, `:166`; if Redis dies the breaker degrades to fail-open (comment at `:159`)
and *nothing reports that the breaker has stopped working*. (9) **Retry attempt number is a structured field
only in nango's proxy** — stripe threads `numRetries` internally but omits it from its public event contract
(`.claude/knowledge-base/references/stripe-node/src/Types.ts:86-95`), so even the library with a
purpose-built observability seam cannot tell a listener "this is attempt 2 of 3". (10) **No queue-side
correlation** — none of the breakers records a job/run id, so job-level attempt N and in-call attempt M cannot
be joined, which is exactly the data needed to detect the Corner-2 multiplication.

This is the single strongest argument in the blueprint for M3's metric DoD bullet: **the prior art is not a
model here, it is a warning.** Copying the corpus means shipping a breaker nobody can observe.

### Threshold provenance — the answer to Top Risk #1

| Breaker | Threshold | Value | Source | Failure signal | Volume floor? | Rationale |
|---|---|---|---|---|---|---|
| nango webhooks | `failureThreshold` | **5** | env, `.default(5)` | count of `Err` in a **fixed** window | **no** | **no rationale in source** |
| nango webhooks | `windowSecs` | **10** | env | window duration | n/a | **no rationale in source** |
| nango webhooks | `cooldownDurationSecs` | **60** | env | sets `untilMs` | n/a | **no rationale in source** |
| nango webhooks | `autoResetSecs` | **3600** | env | Redis TTL dead-man's switch | n/a | **no rationale in source** |
| nango logs | `failureThreshold` | **3** | env | **consecutive** failed health checks | no | **no rationale in source** |
| nango logs | `recoveryThreshold` | **1** | env | consecutive successes — one good probe closes it | no | **no rationale in source** |
| nango logs | `healthCheckIntervalMs` | **3000** | env | poll period → ~9s to open, ~3s to close | n/a | **no rationale in source** |
| superglue | the literal `3` | **3** | **hardcoded, duplicated** | consecutive, unbounded in time | no | **no rationale in source** |

All nango values are at
`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:657-662` and `:411-413`,
wired at `.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:88-97` and
`.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.ts:34-39`. superglue's is an inline
literal at `.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:182`,
**duplicated in the log message at `:203`** — change one and the other lies.

Four findings M3 must absorb:

1. **Not one threshold in the corpus carries a written rationale.** Top Risk #1 asks where thresholds should come from; the honest answer from prior art is *"nowhere — everyone guessed too."* What the references *do* provide is the **shape** of a safe guess: nango makes every value env-overridable, so a wrong guess is a config change rather than a deploy. superglue hardcodes, and is the cautionary case.
2. **No implementation uses an error *rate*, so none needs a minimum-volume floor** — and none has one. All three are absolute counts. Consequence: a low-traffic provider that gets 6 calls in 10 seconds and fails all 6 trips identically to one doing 10k rps.
3. **The window is fixed, not sliding.** `RateLimiterRedis` is constructed with `points: failureThreshold` and `duration: windowSecs` (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:48-54`), an expiring bucket — the repo's own test encodes it, asserting that failures older than the window no longer count (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:66-81`).
4. **`failureThreshold` is off by one from its name.** It is passed as rate-limiter `points`, and `consume` throws only after the budget is exceeded (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:97-101`), so the production value 5 opens on the **6th** failure. The integration test encodes the convention, tripping with `failureThreshold + 1` (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:87`) and staying closed at `failureThreshold - 1` (`:70`).

---

## Coverage Corner 4 — Techniques

### Breaker granularity — three answers, three blast radii

| | nango webhooks | nango logs | superglue |
|---|---|---|---|
| **Keyed by** | the **destination URL string**, passed per call as `execute(url, fn)` — `.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:273`. The constructor `id` is a static namespace (`id: 'webhooks'`, `:89`), not a tenant | **nothing** — process-wide singleton; `guard()` takes no arguments (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:63`) | **per org, per channel** — state on the org settings row (`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:35`, `:60`) |
| **States** | CLOSED / OPEN / HALF_OPEN (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:8`); CLOSED is implicit — absence of the key (`:61-64`) | `'healthy' \| 'unhealthy'` (`:2`) — **no half-open** | `active`/`failing`/`disabled` (`.claude/knowledge-base/references/superglue/packages/shared/types.ts:687`) — but `failing` is written and never read; only `disabled` gates (`:64`) |
| **Storage** | **Redis**, TTL `autoResetSecs` (`:154-157`) — fleet-wide shared state | **in-process memory** (`:2-8`) — each pod has its own opinion; resets on restart | **DB row** (`:184`) — durable across deploys |
| **Recovery** | live traffic probes after cooldown | out-of-band health poll every 3s | **none — a human must act** |
| **Failure signal** | real call outcomes | **out-of-band health poll only; real call errors are invisible to it** | real call outcomes |
| **On infra failure** | **fails open** — `getState` returns null on throw (`:149-151`); `setState` swallows with the comment `// ignore state write errors — delivery proceeds fail-open` (`:159`); no Redis at all ⇒ `CircuitBreakerPassThrough` (`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:99`) | **fails closed** — a throwing health check scores unhealthy (`:33-34`) and every call then throws (`:64-66`) | n/a |

The granularity question the plan called "the most important" has a clear cross-cutting answer: **the two
implementations that scope per-key (URL, org) confine the blast radius; the one that scopes globally does not,
and it is the one guarding a shared infrastructure dependency rather than a per-tenant destination.** The
choice tracks *what is failing*, not taste — a per-tenant endpoint gets a per-tenant breaker; a single shared
backend gets a single breaker. nango's own shared-`secondary_url` case is the counter-example that proves it:
the code calls it "the shared endpoint"
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:196-197`), and many connections
pointing at one URL share one circuit — one noisy consumer opens it for all of them.

**Half-open admission is unbounded by design.** Verbatim at
`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:123`:
`// We accept that multiple concurrent calls may enter HALF_OPEN state for simplicity`, with its companion at
`:122`. Every caller that reads state before the `setState('HALF_OPEN')` at `:118-121` lands is admitted. For
webhooks — cheap, fast, repeatable — that concession is fine. **For an LLM completion it is not**: the probe
costs money and is not safely repeatable. This is the applicability gap the plan recorded as ADR D5(b), and
the corpus does not close it. A related detail: on probe failure the new `untilMs` reuses the `now` captured
*before* the probe ran (`:116` reused at `:129`), so the re-open cooldown is shortened by the probe's own
latency.

**Nobody classifies failures before counting them.** nango's webhook breaker counts anything that returns
`Err` (`:95`), and inside the guarded function every non-2xx becomes `Err(\`non_2xx_status_${res.status}\`)`
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:302`). Meanwhile, one layer out, the
**same file's** `shouldRetry` classifies 3xx/4xx as permanently non-retryable
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:381-383`) and only 5xx as retryable
(`:385`). So a customer endpoint steadily returning 401 will trip a circuit that the code has *already
decided* is pointless to retry. superglue does the same, folding thrown exceptions and 4xx together
(`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:169-172`).
This is a direct violation of `.claude/rules/error-handling.md` § 2, present in every reference that counts
real call outcomes — and therefore a mistake M3 should **not** inherit.

### What `maxRetries: 0` actually discards

| | openai-node | anthropic-sdk | stripe-node |
|---|---|---|---|
| Default | `maxRetries: 2` (`.claude/knowledge-base/references/openai-node/src/client.ts:456`), timeout 10 min (`:446`) | `maxRetries: 2` (`.claude/knowledge-base/references/anthropic-sdk/src/client.ts:553`), timeout 10 min (`:544`) | `maxNetworkRetries: 2` (`.claude/knowledge-base/references/stripe-node/src/stripe.core.ts:1135-1138`) |
| `Retry-After` | honored, **uncapped** — also the non-standard `retry-after-ms` (`.claude/knowledge-base/references/openai-node/src/client.ts:1009-1027`); comment at `:1029-1030` reads *"just do what it says"*, then `await sleep(timeoutMillis)` at `:1035` | same family (`.claude/knowledge-base/references/anthropic-sdk/src/client.ts:1117`) | honored and **capped at 60s** — `MAX_RETRY_AFTER_WAIT = 60` (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:41`), applied at `:329-330` |
| Backoff | `min(0.5 * 2^n, 8)` seconds, jitter trims **up to 25%** (`.claude/knowledge-base/references/openai-node/src/client.ts:1042-1052`) | mirrored; helper-client copy at `.claude/knowledge-base/references/anthropic-sdk/src/internal/utils/backoff.ts` | exponential from `initialNetworkRetryDelay`, floor and cap applied (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:309-333`) |
| Retried set | vendor header `x-should-retry` **overrides everything**, then 408, 409, 429, ≥500 (`.claude/knowledge-base/references/openai-node/src/client.ts:978-1000`) | same shape (`shouldRetry` at `.claude/knowledge-base/references/anthropic-sdk/src/client.ts:1117`); helper mirrors it, treating 408/409/429 as non-fatal (`.claude/knowledge-base/references/anthropic-sdk/src/internal/utils/backoff.ts`) | `_shouldRetry` (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:259`), plus `stripe-should-retry` header |
| Idempotency | — | — | **`maxRetries > 0` is a precondition for generating the v1 idempotency key** — `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:358-360` |

Two of these are decisive for M3's DoD bullet *"os retries internos dos SDKs de vendor são desligados
(`maxRetries:0`)"*:

**(a) Setting `maxRetries: 0` on stripe silently disables idempotency-key generation.** The condition is
literally `if (method === 'POST' && maxRetries > 0)` at
`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:358-360`. An external retry layer wrapping
a client configured that way would replay POSTs **without** an idempotency key — strictly worse than the
nesting it was meant to fix. Any SDK that couples idempotency to its own retry setting must be checked for
this before its retries are switched off. (v2 mode generates the key unconditionally, `:356-358`.)

**(b) The vendor SDKs' `Retry-After` handling is uncapped, and the in-repo SDK's is not.** OpenAI will sleep
for whatever the server sends. Stripe caps at 60s. theo-rag's own SDK caps at 60s. So on this axis the
correct policy already exists **twice** in reachable code, and "absorbing what the vendor does" would mean
absorbing something *worse* than what the repo already has. A shared layer should take stripe's capped shape,
not OpenAI's obedient one.

Two further behaviours a naive shared helper would lose: stripe retries a connection-closed error **once even
when `numRetries === 0`** (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:263-270`), and
both OpenAI and Anthropic let a **server-sent header override the whole retry decision**
(`x-should-retry`, `.claude/knowledge-base/references/openai-node/src/client.ts:980-984`) — a provider-specific
signal no generic layer can reproduce without explicitly forwarding it.

### Deadlines: per-attempt everywhere, and one honest confession

**Every SDK's timeout is per-attempt, and the total is unbounded.** anthropic-sdk documents this in its own
public JSDoc — `.claude/knowledge-base/references/anthropic-sdk/src/client.ts:372-373`: *"Note that request
timeouts are retried by default, so in a worst-case scenario you may wait much longer than this timeout before
the promise succeeds or fails."* With a 10-minute default and 2 retries, the honest worst case is ~30 minutes
plus backoff. This is the single most transferable finding for EST-7: **a per-attempt timeout is not a request
deadline, and the two must not be conflated.**

Anthropic adds a pattern with no analogue in theo-rag: it derives the timeout from the **token count**, and
refuses non-streaming requests whose expected duration would exceed the limit —
`.claude/knowledge-base/references/anthropic-sdk/src/resources/messages/messages.ts:88-99`, falling back to
`timeout ?? 600000` at `:99`. The deadline is a function of the work requested, not a constant.

**How the signal is carried.** Not threaded through every signature — it rides in the options object and is
combined at the transport boundary. Anthropic arms the timer around the **inner fetch only**, with the
rationale written down at `.claude/knowledge-base/references/anthropic-sdk/src/client.ts:1239-1241`: middleware
can take arbitrarily long or call `next` more than once, so each inner-fetch invocation gets its own timer
(`:1243-1250`). That is the answer to the plan's question "how does a request-scoped deadline reach an LLM
call several layers deep without threading `signal` through every signature": **it doesn't need to — the
deadline is attached to the request context once and enforced at the single place that performs I/O.**

**mcp-typescript-sdk is the only reference with a total-call budget, and it has a trap.**
`maxTotalTimeout` is checked only inside `_resetTimeout`
(`.claude/knowledge-base/references/mcp-typescript-sdk/src/shared/protocol.ts:576-592`), which fires **only on
progress notifications**. A long call that sends no progress never evaluates the total budget — a total
deadline that silently does not apply. M3 should take the *idea* (a resettable per-request timer plus an
absolute ceiling) and reject the *trigger* (make the ceiling enforced unconditionally, not only on progress).

**Composition order.** The corpus is unanimous where it speaks: **retry wraps timeout** — each attempt gets
its own clock (`.claude/knowledge-base/references/openai-node/src/client.ts:1032-1037` re-invokes
`makeRequest` after sleeping; `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:585-594`
schedules the next attempt). For breaker-vs-retry, nango is the only datapoint and it puts the **breaker
inside**: `retryFlexible` wraps a call that invokes `circuitBreaker.execute(...)`
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:273`, retry configured at `:28` and
`:341`). This means retries **feed the failure counter** — `NANGO_WEBHOOK_RETRY_ATTEMPTS` default 2 means one
logical delivery can contribute up to 3 failures toward a `failureThreshold` of 5, so the circuit trips after
**two** failing deliveries, not six. nango compensates by having `shouldRetry` refuse to retry the breaker's
own rejection (`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:366-368`) — without
that guard the retry loop would hammer an open circuit. **This ordering is single-source and, on the evidence,
questionable**; it is exactly the "retrying while the circuit is open" hazard the plan asked about, avoided
only by a string-prefix check.

---

## Cross-cutting Comparison

| Dimension | nango webhooks | nango logs | superglue | stripe-node | openai / anthropic | pg-boss | bullmq | inngest |
|---|---|---|---|---|---|---|---|---|
| Circuit breaker | 3-state, Redis | 2-state, in-proc | counter, DB | **none** | **none** | **none** | **none** | **none** |
| Breaker library | none (counter lib only) | none | none | n/a | n/a | n/a | n/a | n/a |
| Granularity | per URL | global | per org+channel | — | — | — | — | — |
| Failure classification before counting | **no** | n/a (health poll) | **no** | n/a | n/a | — | — | — |
| Retry `Retry-After` | via proxy layer | — | — | **capped 60s** | **uncapped** | no | via custom strategy | as response header |
| Retry bound proven by test | — | — | — | yes | — | — | — | yes |
| Breaker transition test | **all 4** | open/close only | **none** | — | — | — | — | — |
| Metric / transition event | **none** | **none** | **none** | event emitter (per attempt) | — | — | terminal event | — |
| Threshold rationale in source | **none** | **none** | **none** | — | — | — | — | — |
| Default job retries | — | — | — | — | — | **2, delay 0** | **0** | 3 (server-side) |

---

## ADRs

### D1 — Recommend a per-provider **plus** per-tenant composite breaker key, not a global one

**Decision:** M3 should key each breaker by `(provider, tenant)` — or by whatever the smallest unit of
independent failure is — rather than one breaker per provider globally.

**Rationale:** The two references that scope per-key confine the blast radius (nango keys by destination URL,
`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:273`; superglue by org+channel,
`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:60`), and
nango's own shared-`secondary_url` case demonstrates the failure mode when they do not: the code names it
"the shared endpoint" (`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:196-197`) and
many connections behind one URL share one circuit. Two independent sources, so this clears the plan's D3
two-source rule.

**Alternatives considered:** (a) **Global per-provider breaker** — the nango-logs shape
(`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:63`, no key at all). It
is correct for a *shared infrastructure dependency* where every caller genuinely shares one fate, and it is
the cheapest (75 LOC, zero deps). Rejected as the default because an LLM provider fails per-key far more often
than globally — a single tenant's malformed prompts or exhausted quota must not open the circuit for
everyone. (b) **Per-credential** — finer still, and correct when quota is per-key; not chosen as the default
because theo-rag's providers are largely platform-credentialed, but M3 should revisit if BYO-key lands.
(c) **Per-host** — rejected: one host serves many models with independent failure characteristics.

**Consequences:** Cardinality becomes a design concern (a breaker per tenant × provider is unbounded as
tenants grow), which the references do not address — nango's Redis keys carry a TTL
(`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:154-157`) that incidentally
bounds it. M3 must decide eviction explicitly rather than inherit it.

### D2 — Do NOT set `maxRetries: 0` blindly; audit each SDK for behaviour coupled to it

**Decision:** The DoD's "exactly one retry layer" should be achieved by **removing the shared
`executeWithBackoff` from the vendor-SDK path** and keeping the vendor's own retry, rather than by setting
`maxRetries: 0` and centralizing — unless a per-SDK audit shows nothing else is coupled to that setting.

**Rationale:** `maxRetries: 0` is not a pure toggle. In stripe-node it also disables idempotency-key
generation — `if (method === 'POST' && maxRetries > 0)` at
`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:358-360`. A generic layer also cannot
reproduce `x-should-retry`-style server overrides
(`.claude/knowledge-base/references/openai-node/src/client.ts:980-984`) or stripe's
retry-once-on-connection-closed-even-at-zero rule (`:263-270`). Meanwhile the vendors' retry is *mostly* good:
the one place it is clearly worse than what theo-rag already has is the **uncapped** `Retry-After`
(`.claude/knowledge-base/references/openai-node/src/client.ts:1029-1035`), against stripe's 60s cap
(`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:41`). Two independent sources.

**Alternatives considered:** (a) **Set `maxRetries: 0` and centralize in `executeWithBackoff`** — the
roadmap's literal wording. Rejected as the default because the shared helper today has no `Retry-After`
handling, no status filter and no total deadline, so centralizing would *lose* capability at the moment of
consolidation, and would need to re-earn every vendor behaviour catalogued in Corner 4. (b) **Keep both and
cap the product** — rejected: it leaves the nesting the milestone exists to remove. (c) **Adopt the in-repo
SDK's policy into core** — genuinely attractive, since that policy already honors `Retry-After` capped at 60s
and filters statuses; recorded here as the strongest candidate if M3 does choose centralization.

**Consequences:** "Exactly one retry layer" is then enforced by *deleting* layers, not by configuring them
off. The declared max-attempts-per-logical-call becomes vendor-default × job-retries, which is provable by
test in the nango/stripe/inngest style (Corner 1) and must be reconciled with the pg-boss defaults in D3.

### D3 — Set explicit `SendOptions` on every pg-boss queue before adding any in-call retry

**Decision:** Before M3 adds or consolidates any in-call retry, every enqueue site must declare its retry
options explicitly — `connector_sync` currently passes none.

**Rationale:** pg-boss defaults are `retryLimit: 2, retryDelay: 0, retryBackoff: false`
(`.claude/knowledge-base/references/pg-boss/src/plans.ts:38-41`), i.e. three executions back-to-back with zero
spacing. Combined with a vendor SDK at its default of 2 retries
(`.claude/knowledge-base/references/openai-node/src/client.ts:456`,
`.claude/knowledge-base/references/anthropic-sdk/src/client.ts:553`) that is already **9 upstream calls per
logical job** before any deliberate retry code exists. And **none of pg-boss, bullmq or inngest warns about
this** — a searched, unanimous null result (Corner 2). bullmq's opposite default of `attempts: 0`
(`.claude/knowledge-base/references/bullmq/src/classes/job.ts:219`) shows the safe-by-default alternative
exists; pg-boss simply did not choose it.

**Alternatives considered:** (a) **Leave queue defaults and compensate in-call** — rejected: it hides the
multiplication in the layer that is hardest to observe, and pg-boss consumes attempts on *fetch* rather than
on failure (`.claude/knowledge-base/references/pg-boss/src/plans.ts:986`), so expirations silently burn
retries the handler never saw. (b) **Set `retryLimit: 0` everywhere and retry only in-call** — coherent, and
matches `ingest_document`'s existing deliberate `retryLimit: 0`; rejected as a blanket rule because job-level
retry is the layer that survives a process restart. (c) **Enable `retryBackoff: true` globally** — helpful
(it adds real jitter, `.claude/knowledge-base/references/pg-boss/src/plans.ts:1236-1243`) but insufficient
alone, since it does not bound the product.

**Consequences:** Each queue must state its retry posture, which is more configuration than exists today but
makes the attempt budget a declared number rather than an emergent one — a precondition for the DoD's
"número máximo de tentativas upstream por chamada lógica é declarado e provado por teste".

### D4 — Instrument the breaker beyond anything in the prior art

**Decision:** M3's observability bullet must be designed from first principles, explicitly **against** the
corpus rather than modelled on it.

**Rationale:** Not one of the three breakers emits a metric or a state-transition event — nango webhooks is
silent at all four transitions (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:102`,
`:118`, `:127`, `:137`), nango logs at both (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:40`,
`:50`), superglue at its trip (`:182`) and reset (`:142-153`). Worse, nango's breaker swallows its own
internal errors in three bare `catch` blocks (`:149`, `:158`, `:166`) and silently degrades to fail-open
(comment at `:159`) with nothing reporting that the breaker has stopped working. The best instrumentation in
the entire corpus is a **structured retry field**, `retry: { attempt, max, waited }`
(`.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts:40-44`, emitted at
`.claude/knowledge-base/references/nango/packages/shared/lib/services/proxy/request.ts:309`) — worth copying
verbatim in shape. Two independent sources establish the gap (nango and superglue), and stripe's per-attempt
event emitter (`.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:665`) shows the one
partial counter-example, itself missing the attempt number from its public contract
(`.claude/knowledge-base/references/stripe-node/src/Types.ts:86-95`).

**Alternatives considered:** (a) **Match the prior art** (log lines only) — rejected: the audit's own framing
is that resilience without observability is invisible when it breaks, and the corpus proves the failure mode.
(b) **Traces only** — rejected: breaker state is a gauge, not a span, and the operator question is "is it open
right now", which tracing answers poorly. (c) **Defer instrumentation to a later milestone** — rejected: it
is an explicit DoD bullet, and a breaker shipped unobserved is the exact "silent degradation" class the v9
audit was commissioned to remove.

**Consequences:** theo-rag has no metrics primitive today (only module-level mutable counters and OTel used
for traces), so M3 carries a genuine new-capability cost that the roadmap's DoD bullet does not price. That
cost should be surfaced in the plan rather than absorbed silently.

### D5 — Classify failures before counting them toward the trip threshold

**Decision:** Only failures that are plausibly transient (timeouts, connection errors, 429, 5xx) should count
toward opening a breaker. 4xx validation/auth errors must not.

**Rationale:** Every reference that counts real call outcomes gets this wrong, and one of them contradicts
itself inside a single file: nango's breaker counts any `Err` (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:95`),
fed by a wrapper that turns every non-2xx into `Err` (`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:302`),
while the same file's `shouldRetry` declares 3xx/4xx permanently non-retryable (`:381-383`). superglue folds
thrown exceptions and 4xx together identically
(`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:169-172`).
Two independent sources for the anti-pattern. `.claude/rules/error-handling.md` § 2 already requires the
distinction, so following prior art here would violate a project rule.

**Alternatives considered:** (a) **Count everything** (the corpus consensus) — rejected on the above; its one
merit is simplicity, and it is defensible for a *dependency-health* breaker where any error means the
dependency is unusable, which is precisely nango-logs' health-poll design. (b) **Count only 5xx** — rejected
as too narrow: connection resets and timeouts carry no status and are the most common brownout signal.
(c) **Separate breakers per error class** — rejected as over-engineered for M3 (YAGNI, `.claude/rules/parsimony-ladder.md` rung 1).

**Consequences:** The breaker needs the same classifier the retry layer uses, which argues for one shared
error-classification function rather than two — a small DRY win that also keeps the two policies from drifting
apart the way nango's did.

---

## Recommendations

Ordered by how much they change the M3 plan. Each is a **proposal with its trade-off named**, not a
conclusion.

1. **Do not derive thresholds from the prior art — derive the *shape*.** No threshold in the corpus has a written rationale. What is transferable is that nango makes all seven values env-overridable (`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:657-662`, `:411-413`) while superglue hardcodes a literal duplicated in two places (`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:182`, `:203`). M3's Top Risk #1 is best defused not by finding the right number but by making the number cheap to change and observable when wrong (D4).
2. **Prefer a count-in-fixed-window signal over an error rate, and know the off-by-one.** All three references use absolute counts with no volume floor, so none suffers the low-traffic ratio problem — but nango's `failureThreshold: 5` opens on the 6th failure (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:97-101`, encoded in its test at `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:87`). If M3 chooses a rate instead, it must add the volume floor no reference has.
3. **Put the breaker OUTSIDE the retry, not inside.** nango does the opposite (`.claude/knowledge-base/references/nango/packages/webhooks/lib/utils.ts:273` inside a retry configured at `:341`), which makes retries feed the failure counter — its `failureThreshold: 5` is reached after two failing deliveries, not six — and requires a string-prefix guard to stop the retry loop hammering an open circuit (`:366-368`). Single-source and, on the evidence, the weaker arrangement. Trade-off: breaker-outside means a transient blip consumes one failure instead of three, so the threshold must be re-tuned accordingly.
4. **Treat "per-attempt timeout" and "request deadline" as two different things.** anthropic-sdk documents the worst case honestly (`.claude/knowledge-base/references/anthropic-sdk/src/client.ts:372-373`); mcp-typescript-sdk is the only reference with a total budget and it only evaluates it on progress notifications (`.claude/knowledge-base/references/mcp-typescript-sdk/src/shared/protocol.ts:576-592`). EST-7 needs the absolute ceiling enforced unconditionally. Anthropic's token-count-derived timeout (`.claude/knowledge-base/references/anthropic-sdk/src/resources/messages/messages.ts:88-99`) is the most sophisticated idea in the corpus and worth considering for the answers path.
5. **Copy nango's structured `retry: { attempt, max, waited }` field verbatim** (`.claude/knowledge-base/references/nango/packages/utils/lib/retry.ts:40-44`). It is the single best piece of instrumentation found, and it exists only because the retry was hand-rolled to pass the attempt number through (`:45-51`) — a concrete argument that the adopted `exponential-backoff` library is insufficient for this use case.
6. **Test the breaker at the integration tier with shrunken constants, and accept the flakiness trade-off.** If the breaker holds state in Redis or Postgres, fake timers are unusable (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts:24-26`). If it is in-process, the far better `healthCheckIntervalMs: 0` + manual-tick technique becomes available (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.unit.test.ts:244`, `:249`). **This is a genuine coupling between the storage decision (D1) and the testability of the DoD's proof obligation** — decide them together, not separately.
7. **Add the one assertion nobody in the corpus makes.** No reference proves the breaker *blocked* the call with a call-count spy — the strongest is a thrown-error assertion with the spy sitting unused (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.unit.test.ts:253` vs `:221`). `expect(providerCall).not.toHaveBeenCalled()` is cheap and closes the "não basta existir a classe" bullet properly.
8. **Adopt nothing for breaking; consider adopting for backoff — with eyes open.** Zero of ten references adopt a breaker library, so `.claude/rules/parsimony-ladder.md` rung 2–4 resolves to "build" here on the evidence available. Cost datapoints: 75 LOC in-process, 170 LOC distributed. Note this is an argument from *silence in this corpus*, not proof that `opossum`/`cockatiel` are unsuitable — evaluating them against `.claude/rules/deps-audit-golden-rule.md` § 6 remains an open action this discovery did not perform (see Unresolved).

## Blocked questions and honest gaps

- **Q2/Q3 partial provenance.** The dedicated agent for the vendor-SDK and deadline questions did not return within budget; those answers were re-derived directly by the executor against the same files, and every citation in Corner 4 was verified line-exact. Coverage is complete but was produced by a different route than planned — recorded per Unbreakable Rule 3.
- **Half-open probe cost is unanswered by the corpus.** Every breaker found guards a cheap, fast, repeatable call (webhook delivery, log shipping, Slack). None answers "how do you probe safely when the probe costs money and is not idempotent". This is plan ADR D5(b), and it remains **open** — M3 must decide it with its own ADR, not inherit it.
- **Breaker-key cardinality/eviction** is not addressed by any reference except incidentally via Redis TTL (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:154-157`).
- **`opossum` / `cockatiel` were not evaluated against `deps-audit-golden-rule.md` § 6.** The census establishes that no reference adopts them; it does not establish that they are unfit. Recommendation 8 is scoped accordingly.
- **composio** is a confirmed null result for breakers: `grep -rn "CircuitBreaker" composio/` returns nothing, and its only `circuit` hits are the phrase "short-circuit" in test names (`.claude/knowledge-base/references/composio/ts/packages/core/test/tools/requestOptions.test.ts:171`, `:272`).

## Applicability caveat (plan ADR D5)

Every threshold in this blueprint was calibrated for **cheap, fast, safely-repeatable** calls — webhook
delivery (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts`), log shipping
(`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts`) and Slack
notifications (`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts`).
theo-rag's
protected calls are LLM completions and embeddings: seconds to minutes, metered per token, non-idempotent.
**No number in this document should be transferred to an LLM call without an M3 ADR justifying the transfer.**
The applicability gap is the finding, not an omission.
