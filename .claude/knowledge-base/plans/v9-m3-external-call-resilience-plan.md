---
slug: v9-m3-external-call-resilience
milestone_id: M3
roadmap: ROADMAP-v9.md
created_at: 2026-07-27
goal: Bound every metered AI-provider call with one retry layer, one circuit breaker and one request deadline, proven by an integration test that observes the breaker open, half-open and close.
---

# Plan: External-call resilience — one retry layer, one breaker, one deadline

> **Version 1.2** — revised 2026-07-27 after `/deps-audit` (verdict `FAIL_MEDIUM`): two declared deps carry
> MODERATE advisories. `hono` is resolved by a lockfile-only patch bump; `@hono/node-server` is escalated as
> Q6 because its fix is a MAJOR bump that risks invalidating T0.2's verified evidence. Both recorded in
> `## Drawbacks & Risks` and the Global DoD.
>
> **Version 1.1** — revised 2026-07-27 after `/edge-case-plan`
> (`.claude/knowledge-base/reviews/v9-m3-external-call-resilience-plan-edge-cases-2026-07-27.md`,
> verdict `PLAN NEEDS ADJUSTMENT`). Four MUST FIX items absorbed: **EC-1** — the per-workspace breaker key was
> unreachable, because the provider is built once at app construction and `GenerateOptions` carries no
> `workspaceId`; the registry is now injected and the tenant threaded through the call options. **EC-2** — three
> tasks named `packages/api/src/server.ts` as the composition root; it constructs no provider, so every
> reference is corrected to `packages/api/src/server/app.ts`. **EC-3** — the classifier's "unknown shape →
> terminal" default would silently disable both retry and the breaker for an unmatched vendor error shape; an
> `unclassified` counter now makes the blind spot visible. **EC-4** — the kill switch was read once at
> construction, so the emergency lever needed a redeploy; it is now evaluated per call. Four SHOULD TEST items
> (EC-5, EC-6, EC-7, EC-8) added to the respective TDD blocks.
>
> **Version 1.0** — theo-rag has **zero** circuit breakers against 18 external provider families, three
> stacked retry layers on the metered AI path (9 upstream calls per logical `/v1/answers` request), and no
> request deadline on `POST /v1/answers` while its SSE sibling already cancels upstream work. The plan below
> installs a **shared resilience substrate** (failure classifier → timeout helper → breaker port) and applies
> it end-to-end to the four metered AI-provider call sites, in an order where every phase ships and is
> provable on its own. It deliberately does **not** roll the breaker out to the 14 connector families — that
> scope, its rationale and its routing are declared in `## ADRs` D8 and challenged in `## Unresolved Questions`
> Q1, because narrowing a milestone DoD is a human decision, not a planning one.

## Goal

> Enable every metered AI-provider call to shed load under provider brownout so that a sustained provider
> failure sheds load instead of collapsing latency, measured by the integration test
> `test_breaker_opens_then_half_opens_then_closes_for_openai_llm` passing **and** asserting
> `expect(providerCall).not.toHaveBeenCalled()` while the circuit is open.

## Context

The v9 audit classified this gap as **consensus-level** (Nygard): zero breakers, nested retry, and a missing
request deadline. Four measurements taken during this plan's Step 1 change what the milestone must build,
and two of them contradict the roadmap text as written:

1. **`maxRetries: 0` is not a safe recipe.** The discovery cycle found that `stripe-node` couples
   idempotency-key generation to `maxRetries > 0`, and that `openai-node` honours `Retry-After` **uncapped**
   while theo-rag's own SDK caps at 60s. Centralising into today's `executeWithBackoff` would *lose*
   capability: that helper has no `Retry-After`, no status filter and no total deadline
   (`packages/core/src/domain/embedders/_internal/execute-with-backoff.ts`, 72 LoC). See
   `Blueprint §"actually discards"`.
2. **The retry-layer defect is asymmetry, not uniform nesting.** Only 4 of 14 connectors carry a retry loop.
3. **No threshold in the entire ten-project reference corpus carries a written rationale**
   (`Blueprint §"Threshold provenance — the answer to Top Risk #1"`). The transferable artefact is the
   *shape* — env-overridable, loud when wrong — not a number.
4. **Every breaker in the corpus counts non-retryable failures toward tripping**, which violates
   `error-handling.md §2`. The plan below must not inherit that bug.

The milestone's own Top Risk #1 is a mis-calibrated breaker opening under normal load. The plan defuses it
three ways, none of which is "guess a better number": a **minimum-volume floor** so a low-traffic provider
cannot trip on six calls (D4), **measurement before calibration** (Phase 1 ships metrics before Phase 2 ships
a threshold), and **env-overridable thresholds** so a wrong guess is a config change, not a redeploy.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/handlers/connectors.ts` | 618 | `6b435936` (2026-07-11) | Connector CRUD + sync-trigger routes | Route paths, scopes (`rag:write`), 202/404/503 response shapes unchanged |
| `packages/api/src/server/queue/queue.ts` | 171 | `24cdd584` (2026-07-16) | `JOB_NAMES` + per-queue `SendOptions` constants | `INGEST_SEND_OPTIONS` and `WEBHOOK_DELIVERY_SEND_OPTIONS` values unchanged; `Readonly<Pick<PgBoss.SendOptions,…>>` typecheck-guard idiom preserved |
| `packages/api/src/server/handlers/answers.ts` | 398 | `89df798b` (2026-07-26) | `POST /v1/answers` non-streaming handler | `AnswerRequestSchema` validation + all existing JSON error codes unchanged; no new required request field |
| `packages/api/src/server/handlers/answers-stream.ts` | 310 | `89df798b` (2026-07-26) | SSE sibling; already cancels upstream on disconnect | Existing `stream.onAbort` → `AbortController` path must keep working (it is the parity reference) |
| `packages/sdk/src/client.ts` | 195 | `86089383` (2026-07-11) | SDK HTTP chokepoint + retry orchestration | `buildRequest` return shape `{url, init}` is a tested public seam; caller-supplied `opts.signal` must still win |
| `packages/sdk/src/retry.ts` | 98 | `949af710` (2026-06-22) | SDK retry with capped `Retry-After` | `MAX_RETRY_AFTER_SECONDS = 60` cap and non-idempotent `maxRetries=0` rule unchanged |
| `packages/core/src/domain/llm-providers/openai-llm-provider.ts` | 227 | `988ebfc7` (2026-07-25) | OpenAI chat adapter | `LlmProviderError` hierarchy backward-compatible; `opts.signal` forwarding (`:114-116`) preserved |
| `packages/core/src/domain/llm-providers/anthropic-llm-provider.ts` | 213 | `ef71e673` (2026-06-24) | Anthropic Messages adapter | `LlmProviderError` hierarchy; signal forwarding (`:118-120`) preserved |
| `packages/core/src/domain/embedders/openai-embedder.ts` | 296 | `988ebfc7` (2026-07-25) | OpenAI embeddings adapter | `EmbedderError` hierarchy; `EmbedOptions.signal` forwarding (`:268`) preserved; file is 296 LoC — must stay ≤ 500 |
| `packages/core/src/domain/embedders/cohere-embedder.ts` | 141 | `9ad3b67d` (2026-06-24) | Cohere embeddings adapter | `EmbedderError` hierarchy; signal forwarding (`:103`) preserved |
| `packages/core/src/domain/embedders/_internal/execute-with-backoff.ts` | 72 | `5eedc4e1` (2026-06-10) | Shared exponential backoff, 4 call sites | `AbortError`-propagates-without-retry behaviour must survive wherever the helper survives |
| `packages/core/src/domain/web-search/tavily-web-search.ts` | 251 | — | Tavily adapter; owns the private `withTimeout` helper being promoted | `search` NEVER throws (resolves `[]` on every failure path) — this contract is load-bearing |
| `packages/core/src/domain/resilience/classify-failure.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/core/src/domain/resilience/classify-failure.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/core/src/domain/resilience/with-timeout.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/core/src/domain/resilience/with-timeout.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/core/src/domain/resilience/circuit-breaker.ts` (NEW) | 0 | — | (file to be created — the DIP port, zero third-party imports) | — |
| `packages/core/src/domain/resilience/index.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/resilience/cockatiel-breaker.ts` (NEW) | 0 | — | (file to be created — the adapter) | — |
| `packages/api/src/server/resilience/cockatiel-breaker.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/resilience/breaker-registry.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/resilience/breaker-registry.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/resilience/external-call-metrics.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/resilience/external-call-metrics.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/app.ts` | 688 | `89df798b` (2026-07-26) | **The real composition root** — `buildPipelineDeps` (`:350`) builds embedder → retriever → pipeline; `selectLlmProvider` at `:380`; `createAnswerPipeline` at `:397`; invoked at `:619` (EC-2) | Provider-selection order and the `options.pipeline ?? …` injection seam unchanged; file already 688 LoC — must not be materially grown |
| `packages/core/src/domain/llm-providers/types.ts` | 37 | — | Declares `GenerateOptions` (`:17-30`) — the LLM call contract | Existing fields (`model`, `temperature`, `maxTokens`, `signal`) unchanged; new field is OPTIONAL so every caller keeps compiling |
| `packages/core/src/domain/pipeline/answer.ts` | — | — | Builds `generateOpts` field-by-field (`:49-53`) and calls `deps.llmProvider.generate` (`:55`) | Existing field-copy behaviour unchanged; `signal` forwarding at `:53` preserved |
| `packages/core/src/domain/pipeline/types.ts` | — | — | Declares `QueryOptions.workspaceId` (`:106`) and `AnswerOptions.signal` (`:124`) | Both already exist and are already populated by `answers.ts:341`/`:334` — this plan reads them, it does not redefine them |
| `packages/api/src/worker.ts` | 1030 | `89df798b` (2026-07-26) | Composition root (worker process) | Existing per-job `AbortController` (`:216`, `:296`) preserved; file already > 500 LoC — this plan MUST NOT grow it (see D7) |
| `packages/api/src/server/handlers/connectors.test.ts` | — | — | Co-located contract tests for the sync route | Existing assertions unchanged |
| `packages/api/tests/integration/resilience/breaker-openai.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/tests/integration/resilience/attempt-budget.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/handlers/answers.test.ts` | — | — | Co-located contract tests for `/v1/answers` | Existing assertions unchanged |
| `packages/sdk/src/client.test.ts` | — | — | Co-located SDK tests | Existing assertions unchanged |
| `CHANGELOG.md` | — | — | Public contract (Unbreakable Rule 6) | Released sections never edited |

### Current callers / dependents

- **Symbol:** `executeWithBackoff()` in `packages/core/src/domain/embedders/_internal/execute-with-backoff.ts`
  - **Callers (production):** `openai-llm-provider.ts:171`, `anthropic-llm-provider.ts:154`,
    `cohere-embedder.ts:93`, `openai-embedder.ts:260` — **exactly 4**, all on the metered AI path.
  - **Callers (tests):** `packages/core/tests/integration/embedders/_internal/execute-with-backoff.test.ts`
  - **Mentioned but NOT importing:** `openai-transcription-provider.ts` (comment only — it deliberately
    configures the vendor SDK instead) and `embedders/types.ts` (doc comment).
  - **External (public API consumed by other repos):** no — the path segment `_internal/` is not exported
    from `@usetheo/rag`.

- **Symbol:** `INGEST_SEND_OPTIONS` / `WEBHOOK_DELIVERY_SEND_OPTIONS` in `packages/api/src/server/queue/queue.ts:67`, `:92`
  - **Callers (production):** `resolve-ingest.ts:65`, `webhook-enqueuer.ts:79`, `webhook-reconciler.ts:65`
  - **External:** no — `@usetheo/rag-api` is `private: true`.

- **Symbol:** `deps.queue.send(JOB_NAMES.CONNECTOR_SYNC, …)` at `packages/api/src/server/handlers/connectors.ts:612`
  - **Callers (production):** this is the **sole** enqueue site for `CONNECTOR_SYNC`, and the **sole** enqueue
    site in the repo that passes **no** `SendOptions`.
  - **Callers (tests):** `packages/api/src/server/handlers/connectors.test.ts`

- **Symbol:** `buildRequest(method, path, opts)` in `packages/sdk/src/client.ts:128`
  - **Callers (production):** `client.ts:156` (`request`), and `packages/sdk/src/resources/answers.ts:27`
  - **External (public API consumed by other repos):** **yes** — `@usetheo/rag-sdk` is published, and the
    method's own docstring says "exposed for testing the request shape". Behaviour change is observable.

- **Symbol:** `pipeline.answer(question, opts)` — `AnswerOptions.signal` declared at
  `packages/core/src/domain/pipeline/types.ts:124`, forwarded to the LLM at
  `packages/core/src/domain/pipeline/answer.ts:53`
  - **Callers (production):** `packages/api/src/server/handlers/answers.ts:334` — **passes no `signal` today**
  - **Sibling that does:** `answers-stream.ts:184` passes `signal: ac.signal`

### Domain glossary

- **Logical call** — one user-visible operation (one `/v1/answers` request, or one `connector_sync` job). The
  unit in which the attempt budget is declared. Distinct from an *upstream call*, which is one HTTP round trip.
- **Attempt budget** — the declared maximum number of upstream calls a single logical call can cause,
  = job retries × in-call retries × vendor-SDK retries.
- **Per-attempt timeout** — a clock armed around one upstream call. **Not** a request deadline: with N retries
  the worst case is N × timeout + backoff.
- **Request deadline** — an absolute ceiling on the whole logical call, enforced regardless of how many
  attempts occur underneath it.
- **Breaker key** — the composite identity a circuit is scoped to. The plan uses `(provider, workspaceId)`.
- **Retryable failure** — a failure plausibly transient (timeout, connection reset, 429, 5xx). Distinguished
  from a **terminal failure** (400/401/403/404/422) which must never be retried *and* must never count toward
  opening a breaker.
- **Wiring triad** — caller + integration test + runtime metric; a task is not done without all three
  (`cycle-implement.md`).

### Architecture boundaries affected

Per `architecture.md §2` (Dependency Inversion) and `architecture.md §1` (layered boundaries):

- **New boundary, inward-facing:** `packages/core/src/domain/resilience/` declares the `CircuitBreaker`
  **port** (interface + error type) with **zero third-party imports**. The domain owns the contract.
- **New boundary, outward-facing:** `packages/api/src/server/resilience/` holds the **adapter** that
  implements the port using `cockatiel`, plus the keyed registry. The dependency direction is
  adapter → port, never the reverse.
- **Composition root:** `packages/api/src/server/app.ts` (API — `buildPipelineDeps` at `:350`, provider
  selection at `:380`, pipeline at `:397`) and `packages/api/src/worker.ts` (worker) wire the
  concrete adapter into the core providers. No breaker is constructed inside business code
  (`architecture.md §2` anti-pattern: "Service locator / global singletons resolving dependencies at runtime").
- **Crossing NOT made:** `cockatiel` is **not** added to `packages/core`. `@usetheo/rag` is a published
  package (`packages/core/package.json`, `private` absent); adding a runtime dependency there enlarges every
  consumer's install. Keeping the concrete in the private `@usetheo/rag-api` is the DIP-correct placement and
  the parsimonious one — recorded as ADR D3.

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/v9-m3-external-call-resilience-blueprint.md`
  (`SHIPPABLE_WITH_CAVEATS` 89, 45/45 citations verified). Consumed specifically:
  - `Blueprint §"Coverage Corner 1 — Integration Tests"` — the four-transition proof grid and the
    determinism-strategy trade-off that drives D6.
  - `Blueprint §"Threshold provenance — the answer to Top Risk #1"` — the finding that no corpus threshold
    carries a rationale; drives D4's "env-overridable + volume floor + measure first".
  - `Blueprint §"Coverage Corner 4 — Techniques"` — breaker granularity (drives D2), the
    `maxRetries: 0` audit (drives D5), and per-attempt-vs-deadline (drives D1).
  - `Blueprint §"ADRs"` — five recommendations, four adopted (composite key, per-SDK audit, explicit
    `SendOptions`, classify-before-count) and one **overturned with new evidence** (build-vs-adopt, see D3).
  - `Blueprint §"Recommendations"` — item 7 ("add the one assertion nobody in the corpus makes") is lifted
    verbatim into this plan's Goal metric.
  - `Blueprint §"Blocked questions and honest gaps"` — records the half-open-probe-cost question as **open**;
    this plan closes it with library evidence in D3/D4, not with a guess.
- **Discovery plan** — `.claude/knowledge-base/discoveries/plans/v9-m3-external-call-resilience-plan.md` (v1.1).
- **Patterns skills** — none exist in this repository (`.claude/skills/` contains no `*-patterns` directory),
  so no pattern is consumed or overridden.
- **Internal exemplar (strongest prior art, and it is in-repo):** the **webhook delivery path** already
  implements almost everything this milestone asks for — a 15s per-attempt timeout
  (`packages/api/src/server/webhooks/webhook-sender.ts:58`), explicit `SendOptions` with
  `retryLimit: 5 / retryDelay: 2 / retryBackoff: true / expireInSeconds: 60 / deadLetter`
  (`packages/api/src/server/queue/queue.ts:92-98`), an idempotent `singletonKey` enqueue, an SSRF guard, and a
  reconciler. The retry-policy shape this plan generalises is copied from there and from
  `packages/sdk/src/retry.ts` (capped `Retry-After` at `MAX_RETRY_AFTER_SECONDS = 60`, non-idempotent verbs
  forced to `maxRetries = 0`), not invented.
- **Internal exemplar (timeout composition):** `withTimeout` at
  `packages/core/src/domain/web-search/tavily-web-search.ts:69-85` already merges a caller `AbortSignal` with a
  timeout controller and returns a `clear()` to avoid a leaked timer. T1.1 promotes it rather than writing a
  new one (`parsimony-ladder.md` rung 4).
- **External library evaluated (adopted):** `cockatiel@4.0.0` (MIT, zero runtime dependencies). Source read
  under `dist/`: `CircuitBreakerPolicy.js:193` bounds half-open admission by
  `state.successes + state.failures + state.inFlight >= halfOpenSampling.calls`, default `{calls: 1,
  threshold: 0}` (`:303`) — i.e. **exactly one in-flight probe**; `breaker/SamplingBreaker.d.ts` exposes
  `minimumRps` documented as "Useful to avoid unnecessarily tripping under low load".
- **External library evaluated (rejected):** `opossum@10.0.0` (Apache-2.0, zero runtime dependencies).
  `lib/circuit.js:711` + `:723` also bound half-open to one probe via `PENDING_CLOSE`, and `:992` implements a
  `volumeThreshold`. Rejected on typing grounds — see D3.

## Objective

- [ ] Every enqueue site in the repo declares its retry posture explicitly, so the attempt budget is a
      declared number rather than an emergent one.
- [ ] `POST /v1/answers` enforces a request deadline and cancels upstream work on client disconnect, at
      parity with `POST /v1/answers/stream`.
- [ ] `@usetheo/rag-sdk` applies a default request timeout, which `@usetheo/rag-mcp` inherits.
- [ ] A single shared failure classifier decides *both* "retry this?" and "count this toward the breaker?",
      so the two policies cannot drift apart.
- [ ] Per-provider outcome metrics exist **before** any breaker threshold is chosen.
- [ ] A circuit breaker keyed by `(provider, workspaceId)` guards the four metered AI-provider call sites,
      with open / half-open / close proven by integration test.
- [ ] Exactly one effective retry layer per logical call on the metered AI path, with the maximum upstream
      attempts declared and proven by test.

## ADRs

### D1 — Enforce an absolute request deadline; do not try to cap the vendor's `Retry-After`

**Decision:** Bound the metered AI path with an **absolute request deadline** carried on an `AbortSignal`,
rather than attempting to re-implement or cap each vendor SDK's `Retry-After` handling. The deadline is armed
once per logical call and enforced unconditionally at the transport boundary.

**Rationale:** `Blueprint §"Coverage Corner 4 — Techniques"` records that `openai-node` honours `Retry-After`
uncapped ("just do what it says") while `stripe-node` and theo-rag's own SDK cap at 60s. A generic wrapper
cannot cap a sleep that happens *inside* the vendor client. An absolute deadline **subsumes** the cap: however
long the vendor decides to sleep, the deadline fires and the signal aborts the call. The deadline also fixes the more
general defect the blueprint calls "the single most transferable finding" — a per-attempt timeout is not a
request deadline, and conflating them makes the honest worst case (10-minute default × 3 attempts) invisible.
`error-handling.md §2` requires failures to be explicit and bounded; an unbounded wait is neither.

**Alternatives considered:** (a) **Re-implement capped `Retry-After` in a shared helper and set
`maxRetries: 0` on every vendor client** — the roadmap's literal wording. Rejected: today's
`executeWithBackoff` has no `Retry-After` parsing, no status filter and no deadline, so centralising loses
capability at the moment of consolidation, and it would have to re-earn every vendor behaviour (the
`x-should-retry` server override, connection-closed-retry-once) that no generic layer can reproduce.
(b) **Per-attempt timeout only** (set `timeout` on each vendor client, no deadline) — rejected: it bounds one
attempt but leaves N × timeout unbounded, which is precisely the failure mode `anthropic-sdk` documents in its
own public JSDoc. (c) **Total budget evaluated on progress events only**, the `mcp-typescript-sdk` shape —
rejected: the blueprint shows the ceiling is then silently inapplicable to any call that emits no progress.

**Consequences:** The deadline value becomes a first-class, env-overridable configuration on the answers path.
A long-but-healthy generation can now be cut off, so the default must be generous and the cut must be
observable (D4). The deadline is the mechanism by which the "one retry layer" claim stays bounded even though
the vendor's retry is retained (D5).

### D2 — Key the breaker by `(provider, workspaceId)`, not globally

**Decision:** Each circuit is scoped to the composite key `(provider, workspaceId)`, with a bounded,
LRU-evicting registry.

**Rationale:** `Blueprint §"Coverage Corner 4 — Techniques"` shows the two references that scope per-key
confine the blast radius while the one that scopes globally does not — and nango's own shared-endpoint case is
the counter-example the blueprint calls out, where many connections behind one URL share one circuit and one
noisy consumer opens it for everyone. An LLM provider fails per-tenant (malformed prompts, exhausted quota,
per-key rate limits) far more often than it fails globally; a global breaker would let one tenant deny service
to all. Two independent references support per-key scoping.

**Alternatives considered:** (a) **Global per-provider breaker** — cheapest, and genuinely correct for a
*shared infrastructure* dependency where every caller shares one fate. Rejected as the default because the
guarded dependency here is per-tenant-metered, not shared infrastructure. (b) **Per-credential** — finer, and
correct when quota is per-key; rejected today because theo-rag's providers are platform-credentialed, and
recorded as the revisit trigger if BYO-key ships. (c) **Per-host** — rejected: one host serves many models
with independent failure characteristics.

**Consequences:** Cardinality becomes a design concern the references do not address (nango bounds it only
incidentally via a Redis TTL). The plan bounds it explicitly by reusing the eviction discipline already
proven in-repo at `packages/api/src/server/middleware/rate-limit.ts:27-43` — expire-then-drop-oldest with a
`MAX_BUCKETS` env cap. State is **in-process**, so each replica holds its own opinion; that is accepted and
its consequence (slower fleet-wide convergence) is recorded in `## Drawbacks & Risks`.

**Consequence added in v1.1 (EC-1) — the key must be resolved per call, not at wiring time.** The composite
key is only knowable per request, but the provider is constructed **once** at app construction
(`packages/api/src/server/app.ts:380`), and `GenerateOptions`
(`packages/core/src/domain/llm-providers/types.ts:17-30`) carries no tenant. Therefore: the composition root
injects the **registry**, never a resolved breaker; `GenerateOptions` gains an optional `workspaceId`;
`answer.ts` copies `opts.workspaceId` into `generateOpts` alongside `signal` (`:49-53`); and the provider
resolves `registry.for(provider, opts.workspaceId ?? UNKNOWN_WORKSPACE)` on each call. Without this threading
D2 silently degrades to the global breaker it explicitly rejected — the degradation compiles, which is why it
is called out here rather than left to the implementer. Calls with no tenant in scope fall back to a single
shared `UNKNOWN_WORKSPACE` bucket, which is the honest behaviour (one shared circuit for untenanted traffic)
rather than a per-call throwaway circuit that would never accumulate enough failures to open.

### D3 — Adopt `cockatiel`; do not hand-roll the breaker, and do not adopt `opossum`

**Decision:** Add `cockatiel@^4.0.0` to `packages/api` (the private package) as the breaker implementation
behind a domain-owned port. Do not add it to `packages/core`.

**Rationale:** `parsimony-ladder.md` rungs 2-4 require reaching for an existing solution before writing one.
The blueprint's Recommendation 8 tentatively concluded "build", but explicitly scoped that conclusion as *"an
argument from silence in this corpus, not proof that opossum/cockatiel are unsuitable"* and listed the
evaluation as an open action (`Blueprint §"Blocked questions and honest gaps"`). The evaluation was performed for this plan, and that
evaluation, and the evidence overturns the tentative conclusion. `cockatiel@4.0.0` supplies, as verified
library behaviour rather than as code we would have to write and test: **bounded half-open admission**
(`dist/CircuitBreakerPolicy.js:193` counts `inFlight` in the admission gate; default `{calls: 1}` at `:303`) —
which is exactly the question `Blueprint §"Blocked questions and honest gaps"` records as **unanswered by the
entire corpus**, and which matters here precisely because the probe costs money and is not idempotent; a
**minimum-volume floor** (`dist/breaker/SamplingBreaker.d.ts`, `minimumRps`, documented "to avoid
unnecessarily tripping under low load") which no reference implementation has and which is the direct
mitigation for the milestone's Top Risk #1; **native `AbortSignal` threading** through `execute(fn, signal)`,
which D1 needs; and a `handleWhen` predicate seam that D7's classifier plugs into. It carries **zero runtime
dependencies** and MIT licensing. Writing this ourselves means writing and testing the half-open concurrency
gate, the sliding-sample window and the volume floor — the blueprint prices the distributed variant at 170 LoC
plus a Redis dependency.

**Alternatives considered:** (a) **`opossum@10.0.0`** — technically comparable (Apache-2.0, zero runtime
deps, single-probe half-open via `PENDING_CLOSE` at `lib/circuit.js:711`/`:723`, `volumeThreshold` at `:992`,
and a richer event surface). **Rejected on typing:** the published tarball contains no `.d.ts` and declares no
`types` field, and the community `@types/opossum` is at `8.1.9` against `opossum@10.0.0` — a two-major-version
lag in a strict-TypeScript monorepo where `pnpm typecheck` is a hard gate. (b) **Hand-roll** — the
blueprint's tentative recommendation. Rejected: it re-implements three non-obvious behaviours (bounded
half-open admission, volume floor, sliding sample) that a zero-dependency MIT library already provides and
tests, which is the definition of the anti-pattern in `parsimony-ladder.md §"Anti-patterns"` ("hand-rolling
what an installed or available dependency already provides"). (c) **Add `cockatiel` to `packages/core`** —
rejected: `@usetheo/rag` is published, so a runtime dependency there is a cost imposed on every consumer, and
`architecture.md §2` says the domain declares the interface while the adapter satisfies it.

**Consequences:** A new dependency must clear the repo's supply-chain policy (`minimumReleaseAge: 10080`,
`trustPolicy: no-downgrade` in `pnpm-workspace.yaml`) — `cockatiel@4.0.0` was published 2026-05-26, well
outside the 7-day quarantine. The core domain gains a port with no implementation inside core, which means
core's own tests exercise the port through a fake, not through `cockatiel`. If `cockatiel` is ever dropped,
only `packages/api/src/server/resilience/` changes.

### D4 — Measure before calibrating; make every threshold env-overridable and every trip observable

**Decision:** Phase 1 ships per-provider outcome metrics **before** Phase 2 ships a breaker threshold. Every
threshold is read from an environment variable with a documented default, and every state transition emits a
structured event.

**Rationale:** `Blueprint §"Threshold provenance — the answer to Top Risk #1"` establishes that **not one
threshold in the entire ten-project corpus carries a written rationale** — the honest answer to "where must
the number come from" is "nobody in the prior art knows either". What *is* transferable is the shape: nango
makes all seven values env-overridable so a wrong guess is a config change, while superglue hardcodes a
literal duplicated in a log string so that changing one makes the other lie. Separately,
`Blueprint §"Observability: the corpus has essentially none"` records that **no reference emits a single
numeric metric or state-transition event from any breaker**, and that nango's breaker swallows its own internal
errors in three bare `catch` blocks — so an operator cannot answer "when did the breaker for provider X open?"
from any reference implementation. The blueprint's own conclusion is that here "the prior art is not a model,
it is a warning". Copying it would also violate `error-handling.md §2`, which requires error logs to carry
enough context to reproduce.

**Alternatives considered:** (a) **Pick thresholds from the corpus** (nango's 5-in-10s, superglue's 3) —
rejected: `Blueprint §"Applicability caveat (plan ADR D5)"` states plainly that every corpus threshold was
calibrated for cheap, quick, safely-repeatable calls (webhooks, log shipping, Slack), and that no number must
be transferred to an LLM call without a justifying ADR. (b) **Ship the breaker and instrument later** —
rejected: it is an explicit DoD bullet, and a breaker shipped unobserved is the exact silent-degradation class
the audit exists to remove. (c) **Match the prior art's log-line-only instrumentation** — rejected on the
same grounds; the operator question "is it open right now" is a gauge, not a log line.

**Consequences:** theo-rag has no metrics primitive today — `@opentelemetry/api` is present in
`packages/api/package.json` but used for **traces** (`packages/api/src/server/middleware/observability.ts`),
and the only counters are module-local. The milestone therefore carries a genuine new-capability cost that the
roadmap's DoD bullet does not price; T1.2 pays it with the smallest surface that satisfies the bullet
(structured events + a readable in-process gauge), and explicitly does **not** introduce a metrics backend.

### D5 — Achieve "one retry layer" by deleting a layer, not by setting `maxRetries: 0`

**Decision:** Remove `executeWithBackoff` from each metered AI call site **only after** auditing that call
site's vendor SDK, and keep the vendor SDK's own retry where the audit shows it is strictly better. Do not set
`maxRetries: 0` as a blanket recipe.

**Rationale:** `Blueprint §"actually discards"` shows the setting is not a pure toggle
— `stripe-node` gates idempotency-key generation on `maxRetries > 0`, so zeroing it silently disables the key
and an outer retry then replays POSTs non-idempotently, which is strictly worse than the nesting it was meant
to fix. Meanwhile the vendors' retry is mostly *better* than ours: `executeWithBackoff` (72 LoC) has no
`Retry-After` handling, no status filter, and cannot see the `x-should-retry` header the vendor uses to
override its own decision. The one axis where the vendor is worse — uncapped `Retry-After` — is neutralised by
the deadline in D1 rather than by re-implementation. Per the blueprint, "exactly one retry layer" is then
enforced by *deleting* layers, not by configuring them off.

**Alternatives considered:** (a) **Set `maxRetries: 0` and centralise in `executeWithBackoff`** — the
roadmap's literal DoD wording. Rejected per the above; the roadmap's own 2026-07-27 amendment already
supersedes this wording. (b) **Adopt the in-repo SDK's policy into core** (`packages/sdk/src/retry.ts` already
honours a 60s-capped `Retry-After`, filters statuses, and forces `maxRetries = 0` for non-idempotent verbs) —
genuinely attractive and recorded by the blueprint as the strongest centralisation candidate; rejected for
**this** milestone as larger than the gap it closes, and routed to the follow-up in D8. (c) **Keep both layers
and cap the product** — rejected: it leaves the nesting the milestone exists to remove.

**Consequences:** The audit is per-SDK, so the outcome can legitimately differ per provider (T3.1). If any
call site keeps `executeWithBackoff`, the helper survives; if all four migrate, it becomes dead and MUST be
removed in the same task, because `/code-quality` treats an unreferenced exported symbol as a `FAIL_HARD`
(`code-quality-golden-rule.md §3`). Either outcome is acceptable; silently leaving a dead helper is not.

### D6 — Keep breaker state in-process so the proof test can control time

**Decision:** The breaker registry is in-process (per replica). No Redis, no database row.

**Rationale:** `Blueprint §"Coverage Corner 1 — Integration Tests"` documents that **deterministic time and a
real external state store are mutually exclusive**: nango's Redis-backed breaker cannot use fake timers
because the deadline lives in Redis and the TTL is enforced by the server, so its tests sleep for real against
shrunken constants with a hand-tuned `* 1001` race margin. The in-process breaker unlocks the cleanest
technique in the corpus — disable the scheduler and drive state by calling the tick directly. The blueprint
names this "a genuine coupling between the storage decision and the testability of the DoD's proof
obligation — decide them together, not separately". Since the DoD's proof obligation ("não basta existir a
classe") is the Goal metric of this plan, testability wins.

**Alternatives considered:** (a) **Redis-shared state** — fleet-wide convergence, so one replica's discovery
protects the others; rejected because theo-rag has no Redis today, so it would add an infrastructure
dependency **and** force the flaky real-sleep test shape, to buy convergence speed that the volume floor
already makes less urgent. (b) **Postgres-backed state** — no new infrastructure (Postgres is already
mandatory since M1), but a write on every failure on the hot path, and the same time-determinism problem.
Recorded as the migration path if multi-replica convergence proves insufficient.

**Consequences:** With N replicas, each must independently observe enough failures to open, so the effective
fleet-wide trip threshold is up to N × the configured one, and a restart resets all state. Both are recorded
in `## Drawbacks & Risks` with the metric that would detect the problem.

### D7 — One shared classifier feeds both the retry decision and the breaker count

**Decision:** A single pure function classifies an external failure as `retryable` or `terminal`, and both the
retry policy and the breaker's `handleWhen` predicate consume it. Terminal failures are neither retried nor
counted toward opening a circuit.

**Rationale:** `Blueprint §"Coverage Corner 4 — Techniques"` finds that **every reference that counts real
call outcomes counts non-retryable failures toward tripping**, and that one of them contradicts itself inside a
single file — declaring 3xx/4xx permanently non-retryable in one function while counting them in another. The
consequence is concrete: a tenant returning a steady 401 opens a circuit the code has already decided is
pointless to retry, denying service for a condition retrying would never have fixed. `error-handling.md §2`
already requires distinguishing recoverable from unrecoverable, so following the prior art here would violate
a project rule. Sharing one function rather than writing two is the DRY win that stops the two policies
drifting apart the way the reference's did.

**Alternatives considered:** (a) **Count everything** (the corpus consensus) — rejected on the above; its one
merit is simplicity, and it is genuinely defensible for a *dependency-health* breaker where any error means
the dependency is unusable, which is not this case. (b) **Count only 5xx** — rejected as too narrow:
connection resets and timeouts carry no status and are the most common brownout signal. (c) **Separate
breakers per error class** — rejected as over-engineered for this milestone (`parsimony-ladder.md` rung 1,
YAGNI / Unbreakable Rule 11).

**Consequences:** The classifier must understand each vendor's error shape. It lives in
`packages/core/src/domain/resilience/` with **zero third-party imports**, classifying on structural
properties (a numeric `status`, an `AbortError` name, a Node `code` such as `ECONNRESET`) rather than on
`instanceof` checks against optional vendor modules — which is required anyway, because the vendor SDKs are
`optionalDependencies` / `peerDependencies` in `packages/core/package.json` and cannot be imported eagerly.

### D8 — Scope this milestone to the metered AI path; route the 14 connector families to a follow-up

**Decision:** This plan installs the substrate and applies it to the four metered AI-provider call sites, the
`/v1/answers` deadline, the SDK timeout, and the one unguarded enqueue site. It does **not** roll the breaker
out to the 14 connector families, and does **not** perform the repo-wide `SendOptions` sweep.

**Rationale:** Three independent reasons, each measured. **(i) Transport heterogeneity.** The connector
families do not share a chokepoint: 11 of 14 resolve an injectable `deps.fetchImpl ?? fetch` binding inside
`<name>-client.ts`, but Gmail and Google Drive call through `googleapis` with **no transport seam**
(`gmail-client.ts:58-60`, `google-drive-client.ts:31-33`), and S3 goes through the AWS SDK with only a `send`
seam (`s3-client.ts:188`). There is **no shared HTTP helper** in the connectors directory — 13 independent
`doFetch` bindings, no common import. Covering all 14 therefore requires an adapter refactor *before* any
breaker work, which would make the first provable outcome arrive after six landed tasks — the anti-pattern
this plan is explicitly ordered to avoid. **(ii) Different blast radius.** Connector syncs run in the worker,
off the request path; the latency-collapse failure mode the milestone's Objective names is a request-path
phenomenon. **(iii) Ownership overlap.** `cycle-roadmap.md`'s single-flip invariant depends on one milestone
owning one change; `ROADMAP-v9.md §"M6"` already declares "Toda fila declara `SendOptions` explícito … nenhuma
fila herda default por omissão. [EST-11]" as an M6 DoD bullet. The present plan therefore fixes only
`connector_sync` — the single site whose missing options multiply against the retry work M3 itself performs —
and leaves the sweep to its declared owner, rather than duplicating it.

**Alternatives considered:** (a) **Cover all 18 provider families in M3**, matching the DoD's literal "toda
chamada a provider externo". Rejected on (i) above: it is not achievable as a sequence of independently
shippable tasks, and a milestone whose first proof arrives at the end is a milestone that cannot be reviewed
incrementally. (b) **Cover the 11 fetch-injectable connectors and skip the 3 seamless ones** — rejected as
worse than either extreme: it ships an inconsistent guarantee ("most connectors are protected") that is
harder to reason about operationally than a clean line drawn at the metered AI path. (c) **Do the connector
adapter refactor first, inside M3** — rejected: it is a refactor of 14 files with no behaviour change,
which belongs in its own slice and would dominate this milestone's diff.

**Consequences:** The M3 DoD as written in `ROADMAP-v9.md` says "toda chamada a provider externo", and this
plan satisfies a narrower set. **That narrowing is a human decision, not a planning one** — it is raised as
`## Unresolved Questions` Q1 and must be answered before `/implement` starts. If the answer is "no, cover
everything", this plan must be re-scoped via `/to-plan`, not amended during implementation
(`cycle-implement.md §"Anti-patterns"`).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A mis-calibrated breaker opens under normal load and *causes* the outage it exists to prevent (the milestone's own Top Risk #1) | **High** | Three layers, none of which is guessing better: (a) `minimumRps` volume floor so a low-traffic provider cannot trip on a handful of calls; (b) Phase 1 ships per-provider outcome metrics **before** Phase 2 chooses a threshold, so the first value is set from observed error rate; (c) every threshold is env-overridable (D4), so a wrong value is a config change, not a redeploy; (d) a kill switch (`THEORAG_BREAKER_ENABLED=false`) that degrades to pass-through | Implementer |
| In-process breaker state means N replicas each need to observe the threshold independently, so fleet-wide trip is slower and a restart forgets everything (D6) | Medium | Accepted deliberately in exchange for a deterministic proof test. Detected by the per-replica state gauge from T1.2: if replicas disagree for longer than one cooldown in production, the Postgres-backed migration path in D6 is the recorded next step | Implementer |
| Removing `executeWithBackoff` from a call site changes retry *timing* for that provider, so a transient failure that previously succeeded on retry 3 can now surface to the user | Medium | The per-SDK audit in T3.1 requires the vendor's retry count and status filter to be at least as broad before the helper is removed; where it is not, the helper stays (D5 explicitly permits per-call divergence). Regression surface is the existing provider test suites, which must stay green unchanged | Implementer |
| A request deadline on `/v1/answers` can cut off a slow-but-healthy generation, turning a 90s success into a failure | Medium | Default chosen generously and env-overridable; every deadline-triggered abort emits a distinct structured reason (`deadline_exceeded`, not a generic error) so the cut is visible in the metrics from T1.2 rather than being indistinguishable from a provider failure | Implementer |
| A default SDK timeout is a **behaviour change in a published package** (`@usetheo/rag-sdk`) — an existing consumer relying on unbounded waits will start seeing aborts | Medium | Default set generously and overridable per-call and per-client; documented in `CHANGELOG.md` under `[Unreleased] § Changed` (Unbreakable Rule 6). Existing caller-supplied `opts.signal` continues to win, so no current explicit behaviour changes | Implementer |
| New runtime dependency (`cockatiel`) in `packages/api` enlarges the supply-chain surface | Low | Zero runtime dependencies, MIT, published outside the 7-day `minimumReleaseAge` quarantine; confined to the **private** `@usetheo/rag-api` so the published `@usetheo/rag` artifact is untouched (D3); audited by `/deps-audit` before implementation | Implementer |
| The breaker registry is a new keyed cache, so it is a new unbounded-growth risk under tenant churn | Low | Reuses the expire-then-drop-oldest eviction already proven at `packages/api/src/server/middleware/rate-limit.ts:27-43`, with an env-capped maximum; asserted by a negative-case test in T2.1 | Implementer |
| `hono@4.12.25` carries three MODERATE advisories (all fixed in 4.12.27) | Low | `pnpm update hono --recursive` -> 4.12.32, which satisfies the existing `^4.12.25` range: a **lockfile-only** change, no manifest edit. Two of the three are `hono/jsx` advisories (this API serves JSON + SSE) and the third is an AWS API Gateway adapter this deployment does not use, so exposure is plausibly nil — but the bump is nearly free, so it is taken rather than argued away | Implementer |
| `@hono/node-server@1.19.14` MODERATE advisory is fixed only in a **major** (2.0.5), and T0.2's verified evidence is read from 1.19.14's internals | Medium | Escalated as `## Unresolved Questions` Q6 rather than decided here: bump **and re-verify** T0.2's abort semantics, or allowlist with sunset + CHANGELOG. Applying the bump blind would silently invalidate T0.2's Evidence block | Human |
| Scope narrowing (D8) leaves 14 connector families unprotected after a milestone whose DoD says "every external provider call" | **High** | Declared, not silent: D8 states the boundary and the routing, `## Unresolved Questions` Q1 escalates the DoD amendment to the human before implementation starts, and the Coverage Matrix marks the deferred rows explicitly rather than claiming coverage | Human (roadmap owner) |

## Unresolved Questions

- Q1 — **Does the human accept the scope boundary in D8?** The M3 DoD says "Circuit breaker em **toda**
  chamada a provider externo". The plan covers the metered AI path plus the deadline/timeout/queue fixes, and
  routes the 14 connector families to a follow-up on measured grounds (three transport seams, no shared
  chokepoint, worker-not-request-path). **This must be answered before `/implement` starts.** If the answer is
  "cover everything", the plan is re-scoped via `/to-plan`, not amended mid-implementation.
- Q2 — **What is the initial threshold value?** By construction (D4) this plan cannot answer it: Phase 1 exists
  to produce the measurement Phase 2 consumes. The plan commits to the *method* and to env-overridability, and
  T2.2 must record the observed per-provider error rate that justified the value it ships. A value chosen
  without that observation is a Rule 3 violation, not a shortcut.
- Q3 — **Does `cohere-ai` implement its own retry, and with what status filter?** The per-SDK audit is T3.1's
  first step. It determines whether `executeWithBackoff` survives for Cohere or is deleted entirely; both
  outcomes are permitted by D5, but the answer changes whether the helper is removed (and therefore whether
  `/code-quality` would flag it as dead).
- Q4 — **Is the request deadline the right ceiling for a `self_check` / `corrective` answer?** Those modes
  make several sequential LLM calls under one logical request, so one deadline covers a variable amount of
  work. The plan applies a single flat deadline; whether the ceiling must instead scale with the number of enabled
  stages (the token-count-derived shape `Blueprint §"Deadlines: per-attempt everywhere"` calls the most sophisticated idea in the corpus) is deferred, and T0.2's default must be set
  generously enough that the flat ceiling does not bite the multi-stage modes.
- Q6 — **How is the `@hono/node-server` MODERATE advisory resolved: bump or allowlist?** `/deps-audit`
  (`.claude/knowledge-base/audits/v9-m3-external-call-resilience-deps-audit-2026-07-27.md`, verdict
  `FAIL_MEDIUM`) found `@hono/node-server@1.19.14` affected by a `serve-static` path-traversal advisory fixed
  in `2.0.5` — a **MAJOR** bump. The exposure is plausibly nil (Windows + `serve-static`; this deployment is
  neither), but **T0.2's entire evidence base is read from `1.19.14`'s `dist/index.mjs`** (the lazily-created
  `AbortController` at `:117`, the `Request` built with `signal:` at `:52`, the client-disconnect abort at
  `:591-596`). Bumping majors risks invalidating that verified basis. Two acceptable resolutions — bump **and
  re-verify the abort semantics, updating T0.2's Evidence block**, or allowlist with a <= 90-day sunset plus a
  CHANGELOG entry (`deps-audit-golden-rule.md §4`; MEDIUM needs no ADR). The choice must be made before T0.2 is
  implemented, because the answer changes which line numbers T0.2 cites.
- Q5 — **Should the breaker also guard Tavily, Docling and OpenAI transcription?** All three already carry a
  per-attempt timeout (`tavily-web-search.ts:21`; `openai-transcription-provider.ts:110`), and Tavily fails
  soft by contract (never throws). They are excluded from this plan's Objective; whether their existing bounds
  are sufficient is a follow-up question, not a silent omission.

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `@opentelemetry/api` | `^1.9.1` | npm | Already used for tracing at `packages/api/src/server/middleware/observability.ts`; T1.2 attaches breaker/attempt attributes to the existing boundary span rather than introducing a second telemetry path (D4) |
| `pg-boss` | `^10.4.2` | npm | Job runner whose `SendOptions` T0.1 makes explicit for `connector_sync` |
| `hono` | `^4.12.25` | npm | Provides `c.req.raw.signal` used by T0.2 |
| `@hono/node-server` | `^1.19.14` | npm | Supplies the lazily-created request `AbortController` that backs `c.req.raw.signal` and aborts it on premature client close |
| `openai` | `^6.41.0` | npm | Vendor SDK whose retry is retained per D5 (peer, optional) |
| `@anthropic-ai/sdk` | `^0.105.0` | npm | Vendor SDK audited in T3.1 (optional) |
| `cohere-ai` | `^8.0.0` | npm | Vendor SDK audited in T3.1 (optional) — see Q3 |
| `vitest` | workspace dev | npm | Test runner; supplies the fake-timer control D6's proof test depends on |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| `cockatiel` (NEW) | `^4.0.0` | npm | Evaluated: **`opossum@10.0.0`** — technically comparable (Apache-2.0, zero runtime deps, single-probe half-open, `volumeThreshold`) but ships **no `.d.ts` and no `types` field**, and `@types/opossum@8.1.9` lags `opossum@10` by two majors, which is disqualifying in a repo where `pnpm typecheck` is a hard gate. **Hand-rolling** — the blueprint's own tentative recommendation, rejected because it means re-implementing and testing bounded half-open admission, a sliding sample window and a volume floor that a zero-dependency library already provides (`parsimony-ladder.md` rungs 2-4). **`p-retry` / `exponential-backoff`** — retry-only, no breaker; they do not address the milestone's headline gap and the repo already has two working retry implementations | Zero runtime dependencies, MIT, first-party TypeScript types. Uniquely supplies the two properties the reference corpus lacks entirely: **bounded half-open admission** (the question `Blueprint §"Blocked questions and honest gaps"` records as unanswered, and the reason an expensive non-idempotent probe is safe) and a **minimum-volume floor** (the direct mitigation for Top Risk #1). Native `AbortSignal` threading serves D1. Confined to the private `packages/api` so the published `@usetheo/rag` artifact is unaffected (D3) |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Dependency Graph

```
Phase 0 (three independent slices — no shared code, fully parallelizable)
  T0.1 connector_sync SendOptions ──┐
  T0.2 /v1/answers deadline+abort ──┼──▶ (each ships alone)
  T0.3 SDK default timeout ─────────┘
                    │
                    ▼
Phase 1 (substrate — blocks Phase 2)
  T1.1 classifier + withTimeout promotion ──▶ T1.2 external-call metrics
                                                      │
                                                      ▼
Phase 2 (one provider, end-to-end — the proof)
  T2.1 breaker port + cockatiel adapter + registry ──▶ T2.2 OpenAI LLM wired
                                                              │
                                                              ▼
Phase 3 (generalise + declare)
  T3.1 per-SDK audit + remaining three providers ──▶ T3.2 attempt budget proven
                                                              │
                                                              ▼
                                              Final Phase: Integration Validation
```

Phase 0's three tasks are mutually independent and touch disjoint files; they can land in any order or in
parallel. Phase 1 blocks Phase 2 (the breaker's `handleWhen` consumes T1.1's classifier, and D4 forbids
choosing a threshold before T1.2's measurement exists). T2.1 blocks T2.2. T3.1 blocks T3.2.

---

## Phase 0: Bounded fixes that need no new abstraction

**Objective:** Remove the three measured defects that are fixable with existing plumbing, so the milestone
delivers value before any new abstraction exists.

### T0.1 — Declare explicit `SendOptions` for the `connector_sync` queue

#### Objective
Stop `connector_sync` inheriting pg-boss's default `retryLimit: 2, retryDelay: 0`, which silently multiplies
every upstream call by three with zero spacing between the first three executions.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds a `CONNECTOR_SYNC_SEND_OPTIONS` constant to
`packages/api/src/server/queue/queue.ts` following the exact `Readonly<Pick<PgBoss.SendOptions, …>>`
typecheck-guard idiom already used twice in that file, and passes it at the single `CONNECTOR_SYNC` enqueue
site.

**Why it is necessary now:** It is the numerically largest single win in the plan and it costs one constant.
The Baseline Context shows `connectors.ts:612` is the **only** enqueue site in the repo that passes no
options — `resolve-ingest.ts:65`, `webhook-enqueuer.ts:79` and `webhook-reconciler.ts:65` all pass explicit
ones. It must land **before** Phase 3 declares an attempt budget (D5's consequence: the budget is
job-retries × in-call × SDK), because an emergent job-retry factor makes the declared number a fiction. Scoped
to this one queue per D8 — the repo-wide sweep belongs to its declared owner.

#### Evidence
- `packages/api/src/server/handlers/connectors.ts:612` — `await deps.queue.send(JOB_NAMES.CONNECTOR_SYNC, {…})`
  with no third argument.
- `packages/api/src/server/queue/queue.ts:67` — `INGEST_SEND_OPTIONS` pins `retryLimit: 0`; `:92-98` —
  `WEBHOOK_DELIVERY_SEND_OPTIONS` pins five options. Both establish the idiom to follow, including the
  comment at `:64-66` explaining why `Readonly<Pick<…>>` is used instead of a hand-written type.
- `Blueprint §"What the job runner already guarantees"` — pg-boss defaults are `retryLimit: 2`,
  `retryDelay: 0`, `retryBackoff: false`, and `retry_count` is incremented **on fetch, not on failure**, so
  expirations silently consume attempts the handler never observed as errors.
- `Blueprint §"ADRs"` — the decision to set explicit `SendOptions` on every queue *before* adding any in-call
  retry.

#### Files to edit
```
packages/api/src/server/queue/queue.ts — add CONNECTOR_SYNC_SEND_OPTIONS constant + rationale comment
packages/api/src/server/handlers/connectors.ts — pass it at the :612 enqueue site
packages/api/src/server/handlers/connectors.test.ts — RED test added first (TDD)
CHANGELOG.md — [Unreleased] § Changed entry
```

#### Deep file dependency analysis
- `queue.ts` (171 LoC, `24cdd584`) today exports `JOB_NAMES` plus two `SendOptions` constants. T0.1 adds
  a third constant; no existing export changes, so the three current importers (`server.ts:34`,
  `worker.ts:58`, `connectors.ts:25`) are unaffected.
- `connectors.ts` (618 LoC, `6b435936`) already imports from `../queue/queue.js` at `:25`, so the import list
  grows by one name. The route's response shape (202 `{status:'enqueued'}`) is unchanged — per the Baseline
  Context invariant.
- **File-size watch:** `connectors.ts` is 618 LoC, already over the 500-LoC budget in `architecture.md`. This
  T0.1 adds ~1 line. It does not fix the pre-existing overage and must not worsen it materially; the overage
  is pre-existing and logged, not introduced here.

#### Deep Dives
- **Values.** `retryLimit` is set to a small explicit number rather than `0`: unlike `ingest_document` (whose
  `retryLimit: 0` is deliberate because ingest has its own idempotency), a connector sync is a long
  network-bound scan where a job-level retry is the layer that survives a worker restart. What must change is
  the **zero spacing**: `retryDelay` and `retryBackoff` are set so retries are separated, mirroring
  `WEBHOOK_DELIVERY_SEND_OPTIONS`.
- **Invariant:** the constant is `Object.freeze`d and typed `Readonly<Pick<PgBoss.SendOptions, …>>` so a
  pg-boss major-version rename of any key becomes a compile error — the stated purpose of the idiom at
  `queue.ts:64-66`.
- **Edge case:** `expireInSeconds` is deliberately **not** set here. Job-duration coherence is `ROADMAP-v9.md
  §"M6"`'s declared bullet; setting it here would duplicate an ownership boundary (D8).

#### Pseudo-code / Signatures
```pseudocode
-- packages/api/src/server/queue/queue.ts
export const CONNECTOR_SYNC_SEND_OPTIONS:
    Readonly<Pick<PgBoss.SendOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff'>>
  = Object.freeze({ retryLimit: <N>, retryDelay: <S>, retryBackoff: true });

-- packages/api/src/server/handlers/connectors.ts (~:612)
await deps.queue.send(
  JOB_NAMES.CONNECTOR_SYNC,
  { connection_id: id, workspace_id: getPrincipal(c).workspaceId },
  CONNECTOR_SYNC_SEND_OPTIONS,
);

# Example
input:  POST /v1/connectors/conn_123/sync
output: 202 {status:'enqueued', connection_id:'conn_123'}
        AND queue.send received a 3rd argument whose retryDelay > 0
```

#### Tasks
1. Write the RED test asserting the enqueue call receives a third argument with `retryBackoff === true` and `retryDelay > 0`.
2. Add `CONNECTOR_SYNC_SEND_OPTIONS` to `queue.ts` with a comment stating the pg-boss defaults it overrides.
3. Pass the constant at `connectors.ts:612`.
4. Add the `CHANGELOG.md` entry under `[Unreleased] § Changed`.

#### TDD
```
RED:     test_connector_sync_enqueue_declares_explicit_retry_options() — spies on deps.queue.send for
         POST /v1/connectors/:id/sync and asserts send.mock.calls[0][2] is defined,
         with retryBackoff === true and retryDelay > 0. FAILS today: calls[0][2] is undefined.
RED:     test_connector_sync_enqueue_never_inherits_zero_retry_delay() — asserts
         send.mock.calls[0][2].retryDelay !== 0, pinning the specific pg-boss default
         (retryDelay: 0) this task exists to override.
GREEN:   Add the constant; pass it as the third argument.
REFACTOR: None expected — the constant follows the two existing ones verbatim.
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

The change is a constant plus one argument. The concurrency semantics belong to pg-boss, whose `singletonKey`
dedup behaviour this task does not touch, so there is no shared mutable state introduced by this task.

#### Acceptance Criteria
- [ ] `deps.queue.send` for `CONNECTOR_SYNC` receives a third argument in every code path (asserted, not eyeballed)
- [ ] `CONNECTOR_SYNC_SEND_OPTIONS` is `Object.freeze`d and typed `Readonly<Pick<PgBoss.SendOptions, …>>`
- [ ] `INGEST_SEND_OPTIONS` and `WEBHOOK_DELIVERY_SEND_OPTIONS` values are byte-identical to before
- [ ] Existing `connectors.test.ts` assertions pass unchanged
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings on changed files
- [ ] Pass: size — `queue.ts` ≤ 500 lines; `connectors.ts` not materially grown (per `architecture.md`)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Changed`

---

### T0.2 — Give `POST /v1/answers` a request deadline and client-disconnect cancellation

#### Objective
Bring `/v1/answers` to parity with `/v1/answers/stream`: cancel upstream LLM work when the client
disconnects, and enforce an absolute deadline on the whole logical call.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Reads `c.req.raw.signal` in the `/v1/answers` handler, merges it with a
deadline timer, and passes the resulting signal into `pipeline.answer(...)`.

**Why it is necessary now:** The plumbing already exists end-to-end and is unused — `AnswerOptions.signal` is
declared at `packages/core/src/domain/pipeline/types.ts:124` and forwarded to the LLM at
`packages/core/src/domain/pipeline/answer.ts:53`; `answers-stream.ts:184` already passes it. The only missing
link is the handler. The change is the cheapest possible realisation of D1, it needs nothing from Phase 1, and it
closes the EST-7 half of the milestone on its own. It lands in Phase 0 precisely because it does not depend on
the breaker.

#### Evidence
- `packages/api/src/server/handlers/answers.ts:334` — `await pipeline.answer(req.question, {…})`, no `signal`.
- `packages/api/src/server/handlers/answers-stream.ts:169-170`, `:184` — `new AbortController()`,
  `stream.onAbort(() => ac.abort())`, `signal: ac.signal`. The parity reference.
- `packages/core/src/domain/pipeline/types.ts:124` — `signal?: AbortSignal` on `AnswerOptions`.
- `packages/core/src/domain/pipeline/answer.ts:53` — `if (opts.signal !== undefined) generateOpts.signal = opts.signal;`
- **Corrects the roadmap text.** The roadmap says `c.req.raw.signal` appears nowhere in the repo and implies
  it is the wrong API. It is the **right** API and has simply never been used: `@hono/node-server@1.19.14`
  builds the `Request` with `signal: abortController.signal`
  (`node_modules/.pnpm/@hono+node-server@1.19.14_hono@4.12.25/node_modules/@hono/node-server/dist/index.mjs:52`)
  and aborts it with `"Client connection prematurely closed."` on the outgoing `close` event (`:596`).
- **Non-obvious trap, verified in the same file:** the controller is created **lazily** —
  `this[abortControllerKey] ||= new AbortController()` (`:117`) runs only when the request cache is built, and
  the close handler is a no-op guarded by `if (abortController)` (`:591-592`). If nothing ever reads
  `.signal`, no abort ever fires. The handler must therefore read `c.req.raw.signal` **eagerly**, before the
  long call, and the test must do the same.
- `Blueprint §"Deadlines: per-attempt everywhere, and one honest confession"` — a per-attempt timeout is not a
  request deadline; the ceiling must be enforced unconditionally, not only on progress events.

#### Files to edit
```
packages/api/src/server/handlers/answers.ts — read c.req.raw.signal eagerly, merge with deadline, pass to pipeline.answer
packages/api/src/server/handlers/answers.test.ts — RED tests added first (TDD)
packages/core/src/domain/resilience/with-timeout.ts (NEW) — promoted shared helper (see T1.1 note)
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `answers.ts` (398 LoC, `89df798b`) holds the handler and exports `AnswerRequestSchema` +
  `AnswersRoutesDeps`, both imported by `answers-stream.ts:40`. T0.2 adds a deadline field to the deps
  type with a default, so `answers-stream.ts` continues to compile unchanged.
- `pipeline.answer` is consumed, not modified — its `signal` support already exists, so no core behaviour
  changes and no core test changes.
- **Sequencing note:** this task needs the merge-signal-with-timeout helper. To keep Phase 0 independently
  shippable, T0.2 can inline the two-line merge and let **T1.1** replace it with the promoted shared helper; or
  land the helper first. The DoD accepts either, but T1.1 must leave exactly one implementation behind
  (`parsimony-ladder.md` rung 5 / Unbreakable Rule 12).

#### Deep Dives
- **Merge semantics.** The effective signal aborts when *either* the client disconnects *or* the deadline
  fires. Reason must be distinguishable: a deadline abort surfaces as a distinct error code
  (`deadline_exceeded`), a client disconnect as a client-gone path — per `error-handling.md §2`
  ("generic messages: 'An unexpected error occurred.' For whom? About what?").
- **Timer hygiene.** The timeout must be cleared on the success path or a pending timer keeps the event loop
  alive per request. `tavily-web-search.ts:69-85` already returns a `clear()` for exactly this reason; the
  promoted helper preserves it.
- **Response mapping.** A client-disconnect abort must not attempt to write a response (the socket is gone). A
  deadline abort **does** produce a response, and it must be a typed error, not a 500.
- **Edge case:** an already-aborted signal at handler entry must short-circuit *before* any provider call —
  the same negative case `tavily-web-search.ts` guards with `if (opts?.signal?.aborted === true) return []`.
- **Edge case (Q4):** `self_check` / `corrective` modes make several sequential LLM calls under one deadline.
  The default must be generous enough not to bite them; this is an open question, not a resolved one.

#### Pseudo-code / Signatures
```pseudocode
-- packages/api/src/server/handlers/answers.ts (~:334)
const clientSignal = c.req.raw.signal;          -- EAGER: creates the controller (node-server :117)
const { signal, clear } = withTimeout(clientSignal, deps.answerDeadlineMs);
try {
  const answer = await pipeline.answer(req.question, { ...existingOpts, signal });
  return c.json(answer);
} catch (e) {
  if (isAbort(e) && !clientSignal.aborted) return jsonErr(c, 'deadline_exceeded', ...);
  if (isAbort(e)) return;                        -- client gone: do not write
  throw e;
} finally { clear(); }

# Example
input:  POST /v1/answers, client disconnects at t=2s, provider still working
output: pipeline.answer's received signal has aborted === true; no response written
```

#### Tasks
1. Write the RED tests (client-disconnect propagation; deadline abort; timer cleared; pre-aborted short-circuit).
2. Read `c.req.raw.signal` eagerly at the top of the handler body.
3. Merge with a deadline timer; pass the merged signal to `pipeline.answer`.
4. Map an abort to `deadline_exceeded` vs client-gone, distinguishably.
5. Clear the timer in `finally`.
6. Add the `CHANGELOG.md` entry.

#### TDD
```
RED:     test_answers_propagates_client_disconnect_to_pipeline() — stub pipeline.answer to capture opts;
         abort the request's controller; assert capturedOpts.signal.aborted === true.
         FAILS today: capturedOpts.signal is undefined.
RED:     test_answers_aborts_upstream_when_deadline_exceeded() — deadline set to 10ms via deps; stub
         pipeline.answer to never resolve; assert the captured signal aborts and the response is
         the typed deadline_exceeded error, NOT a 500.
RED:     test_answers_deadline_timer_is_cleared_on_success() — vi.useFakeTimers(); resolve immediately;
         assert vi.getTimerCount() === 0 after the handler returns.
RED:     test_answers_short_circuits_when_signal_already_aborted() — pre-aborted request; assert
         pipeline.answer was NEVER called (expect(pipelineAnswer).not.toHaveBeenCalled()).
RED:     test_answers_stream_abort_behaviour_unchanged() — regression pin on the sibling route.
RED (EC-5): test_answers_reads_signal_before_body_parse_without_breaking_validation() — send a MALFORMED
         JSON body; assert the existing TYPED 400 is returned unchanged. The eager .signal read runs
         getRequestCache(), which materialises the Request from the incoming stream ahead of the
         handler's own body parse; this pins that the shared cache keeps validation intact.
RED (EC-8): test_answers_stream_route_needs_no_new_dep() — construct the stream route with the PRE-change
         deps object; assert it compiles and behaves identically. FAILS if the deadline field is
         added to AnswersRoutesDeps as REQUIRED rather than defaulted (answers-stream.ts:40 imports
         that type).
GREEN:   Implement the eager read + merged signal + typed error mapping + finally-clear.
REFACTOR: Extract the merge into the shared helper if T1.1 has landed; otherwise leave the inline
         version for T1.1 to absorb (exactly one implementation must survive).
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
The handler creates an `AbortController`, registers an `abort` listener and races a timer against a promise —
`parsimony-ladder.md §"Never on the chopping block"` forbids trading this away, and `testing.md §4.1` requires
the negative case. Tests:

- **Cancellation propagation** — abort the parent signal mid-flight; assert the child signal handed to
  `pipeline.answer` observes `aborted === true` (the "cancelling the parent propagates and the child stops"
  shape).
- **Race determinism** — with `vi.useFakeTimers()`, assert that when the client aborts *before* the deadline
  the error is the client-gone path, and when the deadline fires first it is `deadline_exceeded`. Both
  orderings asserted explicitly, so the race is pinned rather than assumed.
- **Listener leak** — assert `clientSignal.removeEventListener` is reached on the success path (no listener
  accumulates per request).

#### Acceptance Criteria
- [ ] `pipeline.answer` receives a defined `signal` on every `/v1/answers` code path
- [ ] Client disconnect aborts the signal; no response write is attempted after disconnect
- [ ] Deadline abort returns a typed `deadline_exceeded` error, distinguishable from a provider failure and from a 500
- [ ] `vi.getTimerCount() === 0` after a successful request (no leaked timer)
- [ ] `/v1/answers/stream` behaviour unchanged (regression test green), and it requires **no new dep** — the deadline field on `AnswersRoutesDeps` is optional/defaulted (EC-8)
- [ ] **(EC-5)** A malformed JSON body still returns the existing typed 400 after the eager `.signal` read
- [ ] `AnswerRequestSchema` unchanged — no new required request field
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `answers.ts` ≤ 500 lines (398 today; budget per `architecture.md`)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Added`

---

### T0.3 — Give `@usetheo/rag-sdk` a default request timeout

#### Objective
Stop an SDK call — and therefore every `@usetheo/rag-mcp` tool call — from hanging indefinitely on the
transport default.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds a `timeout` client option with a default, applied in `buildRequest` so the
`init.signal` is populated even when the caller supplies none.

**Why it is necessary now:** It is one option in one chokepoint, and it closes the EST-12 bullet **twice**:
`packages/mcp` never supplies a signal or timeout of its own, and delegates every tool call to `RagClient`
(`packages/mcp/src/sdk-client.ts:30`, `packages/mcp/src/transports/streamable-http.ts:128`). Fixing the SDK
default therefore fixes MCP by inheritance — no MCP change needed for the timeout half. It is in Phase 0
because it shares no code with the breaker work.

#### Evidence
- `packages/sdk/src/client.ts:143` — `const init: RequestInit = { method, headers };` — the exact line the
  roadmap names, immediately before `if (opts.signal) init.signal = opts.signal;`. No default is applied.
- `packages/sdk/src/client.ts:156` — `res = await this.fetch(url, init);` — the single outbound chokepoint.
- `packages/mcp/src/sdk-client.ts:30` — `new RagClient({apiKey, baseURL})`, no timeout, no signal.
- `packages/sdk/src/retry.ts:14` — `MAX_RETRY_AFTER_SECONDS = 60`, and `client.ts:161`
  `const maxRetries = idempotent ? this.maxRetries : 0;` — the SDK's existing policy is already the *better*
  one the blueprint cites as an internal reference, so this task extends it rather than replacing it.
- `packages/api/src/server/webhooks/webhook-sender.ts:58` and
  `packages/api/src/server/connectors/web-page-fetcher.ts:249` — the two existing in-repo uses of
  `AbortSignal.timeout`, establishing the idiom.

#### Files to edit
```
packages/sdk/src/client.ts — add timeout option; apply a default signal in buildRequest
packages/sdk/src/client.test.ts — RED tests added first (TDD)
CHANGELOG.md — [Unreleased] § Changed entry (published-package behaviour change)
```

#### Deep file dependency analysis
- `client.ts` (195 LoC, `86089383`) exports `RagClient` and `buildRequest`. `buildRequest`'s
  `{url, init}` return shape is a **tested public seam** (its own docstring says "exposed for testing the
  request shape"), so the change is additive: `init.signal` becomes populated where it previously was absent.
- The timeout must interact correctly with the **existing retry loop** at `client.ts:161-169`: `withRetry`
  re-invokes `run()`, and `run()` calls `buildRequest` again — so each attempt naturally gets a **fresh**
  timeout signal. That ordering is the composition order the blueprint found unanimous in the corpus (retry wraps
  timeout, each attempt gets its own clock), and it falls out of the existing structure for free.
- **Caller precedence invariant:** when `opts.signal` is supplied, it must still win — merged with the
  timeout, never replaced by it, so no current explicit caller behaviour changes.
- Consumers: `packages/mcp` (via `RagClient`) and external published-package consumers.

#### Deep Dives
- **Where the default is applied.** In `buildRequest`, not in `request`, so the tested seam reflects reality
  and a test can assert `init.signal !== undefined` without performing I/O.
- **Merge, do not replace.** `AbortSignal.any([callerSignal, AbortSignal.timeout(ms)])` is available on Node
  ≥ 20 (repo runs 22.22.2), and is the parsimonious choice over a hand-rolled controller
  (`parsimony-ladder.md` rung 2 — the stdlib does it).
- **Retry interaction.** Because each attempt rebuilds the init, the timeout is **per attempt**. That is
  correct and matches the corpus, but it means total SDK wall-time is bounded by
  `(maxRetries + 1) × timeout + backoff` — which must be stated in the CHANGELOG rather than left implicit
  (D1's "per-attempt timeout is not a request deadline").
- **Edge case:** a `timeout: 0` or negative value must be rejected at construction with a typed error, not
  silently coerced — `error-handling.md §2` forbids magic values.
- **Edge case:** an SSE stream (`packages/sdk/src/resources/answers.ts:27`) is long-lived by design; a
  per-request timeout would truncate a healthy stream. The streaming path must be excluded or given its own
  (much larger, or absent) budget. The exclusion is a negative case the tests must pin.

#### Pseudo-code / Signatures
```pseudocode
-- packages/sdk/src/client.ts
interface RagClientOptions { ...; timeoutMs?: number }   -- default DEFAULT_TIMEOUT_MS

buildRequest(method, path, opts):
  ...
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = body;
  const timeoutSignal = this.timeoutMs > 0 ? AbortSignal.timeout(this.timeoutMs) : undefined;
  init.signal = mergeSignals(opts.signal, timeoutSignal);   -- caller signal still wins
  return { url, init };

# Example
input:  client.buildRequest('GET', '/v1/collections')      -- no opts.signal
output: init.signal !== undefined  (today: undefined)
```

#### Tasks
1. Write the RED tests (default signal present; caller signal still honoured; streaming excluded; invalid timeout rejected).
2. Add the `timeoutMs` option with a documented default and validation.
3. Apply the merged signal in `buildRequest`.
4. Exclude (or separately budget) the streaming path.
5. Add the `CHANGELOG.md` entry noting the published-package behaviour change and the per-attempt semantics.

#### TDD
```
RED:     test_sdk_applies_default_timeout_signal_when_caller_supplies_none() — buildRequest('GET','/v1/x')
         with no opts.signal; assert init.signal !== undefined. FAILS today (undefined).
RED:     test_sdk_caller_supplied_signal_still_aborts_the_request() — pass a caller signal, abort it,
         assert the request rejects with RagUserAbortError (existing behaviour preserved).
RED:     test_sdk_rejects_non_positive_timeout_at_construction() — new RagClient({apiKey, timeoutMs: 0})
         throws a TYPED error with a message naming the option (negative case per testing.md §4.1).
RED:     test_sdk_streaming_request_is_not_bounded_by_the_default_timeout() — answers.stream(...) init
         carries no default per-request timeout (a long healthy stream must not be truncated).
RED:     test_sdk_each_retry_attempt_gets_a_fresh_timeout_signal() — force two attempts via the existing
         retry path; assert the two captured init.signal objects are NOT the same reference.
GREEN:   Implement the option, validation, merge, and streaming exclusion.
REFACTOR: None expected.
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
The change composes two `AbortSignal`s and arms a timer per attempt.

- **Cancellation propagation** — abort the caller signal; assert the merged signal aborts and the in-flight
  fetch rejects (parent-cancels-child shape).
- **Fresh-clock-per-attempt** — the `test_sdk_each_retry_attempt_gets_a_fresh_timeout_signal` test above is the
  race-relevant assertion: a shared timeout signal across attempts would make attempt 2 start
  already-expired. Asserting reference inequality pins it.
- **No timer leak across attempts** — with `vi.useFakeTimers()`, assert the timer count returns to zero after
  the retry loop completes.

#### Acceptance Criteria
- [ ] `buildRequest` returns `init.signal !== undefined` when no caller signal is supplied
- [ ] Caller-supplied `opts.signal` still aborts the request (existing behaviour preserved)
- [ ] Non-positive `timeoutMs` rejected at construction with a typed error naming the option
- [ ] Streaming path not truncated by the default timeout — `test_sdk_streaming_request_is_not_bounded_by_the_default_timeout` passes
- [ ] Each retry attempt receives a distinct timeout signal — `test_sdk_each_retry_attempt_gets_a_fresh_timeout_signal` asserts the two captured `init.signal` objects are not the same reference
- [ ] `packages/mcp` compiles and its tests pass unchanged (it inherits the default)
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `client.ts` ≤ 500 lines (195 today)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-sdk test` and `pnpm --filter @usetheo/rag-mcp test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-sdk lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Changed`, stating the per-attempt semantics

---

## Phase 1: The shared substrate (classifier, timeout, measurement)

**Objective:** Build the two primitives every later task consumes, and produce the per-provider measurement
that D4 requires **before** any threshold is chosen.

### T1.1 — One shared failure classifier and one shared timeout helper

#### Objective
Create `packages/core/src/domain/resilience/` with a pure `classifyExternalFailure` and the promoted
`withTimeout`, so retry policy and breaker policy can never disagree about what a failure means.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds a domain-owned resilience module with two pure functions and zero third-party
imports: a classifier returning `retryable | terminal`, and the signal-merging timeout helper promoted from
Tavily.

**Why it is necessary now:** It is the direct implementation of D7, and it must exist before T2.1 because
`cockatiel`'s `handleWhen` predicate consumes it. Building it first is also what makes the D7 guarantee
structural rather than aspirational: the reference corpus's bug was two *separate* implementations drifting
apart inside one file, so a single shared function is the fix. The `withTimeout` half is
`parsimony-ladder.md` rung 4 applied literally — the helper already exists and is already tested; promoting it
beats writing a second one, and T0.2 and T0.3 both need it.

#### Evidence
- `packages/core/src/domain/web-search/tavily-web-search.ts:69-85` — the existing `withTimeout`: merges a
  caller signal with a timeout controller, guards the already-aborted case, and returns `clear()` to remove
  the listener and the timer. Private to that file today.
- `packages/core/src/domain/embedders/_internal/execute-with-backoff.ts:55-57` — the only failure
  classification in core today: `err.name === 'AbortError'` propagates without retry. There is **no** status
  filter and **no** retryable/terminal distinction anywhere.
- `packages/sdk/src/retry.ts:30` — `shouldRetry(error, attempt, maxRetries)`: the repo's *best* existing
  classifier, and the shape to mirror.
- `Blueprint §"Coverage Corner 4 — Techniques"` — every reference that counts real call outcomes counts
  non-retryable failures toward the trip threshold; one contradicts itself within a single file.
- `error-handling.md §2` — "Distinguish **recoverable** from **unrecoverable**."
- `packages/core/package.json` — `openai` is a `peerDependency` (optional) and
  `@anthropic-ai/sdk` / `cohere-ai` are `optionalDependencies`, so the classifier **cannot** use `instanceof`
  against vendor error classes and must classify structurally.

#### Files to edit
```
packages/core/src/domain/resilience/classify-failure.ts (NEW) — pure classifier, zero third-party imports
packages/core/src/domain/resilience/classify-failure.test.ts (NEW) — RED tests added first (TDD)
packages/core/src/domain/resilience/with-timeout.ts (NEW) — promoted from tavily-web-search.ts
packages/core/src/domain/resilience/with-timeout.test.ts (NEW) — RED tests added first (TDD)
packages/core/src/domain/resilience/index.ts (NEW) — module barrel
packages/core/src/domain/web-search/tavily-web-search.ts — delete the private copy; import the promoted one
packages/core/src/domain/web-search/tavily-web-search.test.ts — EC-7 never-throws regression tests
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- **New module.** `packages/core/src/domain/resilience/` sits in the domain layer per `architecture.md §1`.
  It imports nothing outside `packages/core` — that constraint is what lets `packages/api` depend on it
  without a cycle, and what keeps it out of the optional-dependency trap.
- `tavily-web-search.ts` (251 LoC) loses ~17 lines and gains an import. Its load-bearing invariant —
  `search` **never** throws, resolving `[]` on every failure path — must be re-verified by its existing tests
  passing **unchanged**.
- **Downstream (not in this task):** T2.1's adapter and T3.1's provider changes both consume the classifier.
- **Duplication check.** If T0.2 landed an inline merge, this task removes it. Exactly one implementation
  survives (Unbreakable Rule 12 — DRY applies to knowledge, and "is this failure retryable" is knowledge).

#### Deep Dives
- **Classification is structural, not nominal.** Inputs are shaped `{status?: number, name?: string,
  code?: string}`. Rules: `AbortError` → terminal (never retry a cancellation — the behaviour
  `execute-with-backoff.ts:55` already has); 408 / 429 / ≥ 500 → retryable; 4xx other than 408/429 → terminal;
  Node network codes (`ECONNRESET`, `ETIMEDOUT`, `ECONNREFUSED`, `EAI_AGAIN`) → retryable; **unknown shape →
  terminal**, chosen deliberately: an unrecognised error must not silently trip a circuit, and fail-closed on
  *classification* is fail-open on *availability*, which is the safer default here.
- **The default branch is a blind spot, and it is instrumented (EC-3).** `terminal` is right for the breaker
  and *wrong* for retry — the same function answers both questions. A vendor exposing its status somewhere the
  matcher does not look (`err.response.status`, a `cause` chain) would be neither retried nor counted, which is
  **strictly worse than today**, where `execute-with-backoff.ts:50-65` retries every non-abort failure. The
  default branch therefore increments a distinct `unclassified` outcome on T1.2's recorder (the classifier's
  own return type stays two-valued), so the gap is a visible counter rather than silence — `error-handling.md
  §5` names the silent-swallow as the anti-pattern. The nested-shape table test above is the companion.
- **Two questions, one function.** The classifier answers "retryable?"; the breaker's `handleWhen` is
  `(err) => classifyExternalFailure(err) === 'retryable'`. D7's guarantee is that this is the *only* place the
  question is answered.
- **Invariant to preserve:** `AbortError` must remain terminal, or T0.2's deadline would be retried — the
  exact hazard `execute-with-backoff.ts:54` documents as "EC-4 absorbed".
- **Edge case:** a `Retry-After` header on a 429 is *timing* information, not classification. The classifier
  returns only the class; timing stays with whichever retry layer survives per D5.

#### Pseudo-code / Signatures
```pseudocode
-- packages/core/src/domain/resilience/classify-failure.ts
export type FailureClass = 'retryable' | 'terminal';
export function classifyExternalFailure(err: unknown): FailureClass
  if isAbortLike(err)                       -> 'terminal'
  if hasNumericStatus(err):
     if status === 408 || 429 || >= 500     -> 'retryable'
     else                                   -> 'terminal'
  if hasNetworkCode(err, RETRYABLE_CODES)   -> 'retryable'
  return 'terminal'                          -- unknown shape: never trip a circuit on a mystery

# Example
input:  {status: 429}                 output: 'retryable'
input:  {status: 401}                 output: 'terminal'
input:  Error with name 'AbortError'  output: 'terminal'
input:  {code: 'ECONNRESET'}          output: 'retryable'
input:  'a string'                    output: 'terminal'
```

#### Tasks
1. Write the RED tests for the classifier (table-driven across statuses, codes, abort, unknown shapes).
2. Implement `classifyExternalFailure`.
3. Write the RED tests for `withTimeout` (merge, clear, pre-aborted).
4. Move `withTimeout` into the new module; delete the private copy in `tavily-web-search.ts` and import it.
5. Add the barrel and the `CHANGELOG.md` entry.

#### TDD
```
RED:     test_classify_returns_retryable_for_transient_statuses() — it.each([408,429,500,502,503,504])
         asserts 'retryable'.
RED:     test_classify_returns_terminal_for_client_errors() — it.each([400,401,403,404,422]) asserts
         'terminal'. This is the corpus bug (counting 4xx toward the trip) encoded as a test.
RED:     test_classify_returns_terminal_for_abort_error() — Error with name 'AbortError' → 'terminal',
         pinning the invariant that a deadline is never retried.
RED:     test_classify_returns_retryable_for_network_codes() — it.each(['ECONNRESET','ETIMEDOUT',
         'ECONNREFUSED','EAI_AGAIN']) asserts 'retryable'.
RED:     test_classify_returns_terminal_for_unrecognised_shapes() — null, undefined, 'str', {} → 'terminal'
         (negative case per testing.md §4.1).
RED (EC-3): test_classify_finds_the_status_on_each_real_vendor_error_shape() — table-driven over one
         REAL recorded error object per vendor (openai, anthropic, cohere), including the nested
         shapes (err.response.status, err.cause.status). Asserts each is classified 'retryable' for
         a 503. This is the test that stops "unknown → terminal" from silently disabling BOTH retry
         and the breaker for a shape nobody anticipated.
RED:     test_with_timeout_aborts_when_caller_signal_aborts() — abort the caller; assert merged aborted.
RED:     test_with_timeout_aborts_when_deadline_fires() — fake timers; advance past the budget.
RED:     test_with_timeout_clear_removes_listener_and_timer() — assert vi.getTimerCount() === 0 after
         clear() and that aborting the caller afterwards does NOT abort the merged signal.
RED:     test_with_timeout_short_circuits_a_pre_aborted_caller_signal() — merged is aborted immediately.
RED (EC-7): test_tavily_search_still_returns_empty_array_on_every_failure_path() — assert [] (never a
         throw) across four paths: pre-aborted caller signal, timeout fired, non-2xx response,
         malformed JSON. The never-throws contract is load-bearing (Baseline Context invariant) and
         the pre-aborted case short-circuits BEFORE withTimeout at tavily-web-search.ts:101, so the
         promotion could break it silently.
GREEN:   Implement both; delete the private tavily copy.
REFACTOR: Remove any inline merge left by T0.2 — exactly one implementation survives.
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
`withTimeout` composes signals, registers a listener and arms a timer — race-relevant by construction.
`classifyExternalFailure` is a pure function and is not.

- **Cancellation propagation** — abort the parent after `withTimeout` returns; assert the derived signal
  aborts (parent-cancels-child).
- **Listener leak under repetition** — call `withTimeout(sameCallerSignal, …)` N times and `clear()` each;
  assert the caller signal's listener count returns to its starting value, so a long-lived caller signal reused
  across many requests does not accumulate listeners.
- **Ordering determinism** — with fake timers, assert both orderings explicitly: caller-aborts-first and
  deadline-fires-first each produce an aborted merged signal exactly once (no double-abort throw).

#### Acceptance Criteria
- [ ] `packages/core/src/domain/resilience/` imports **zero** third-party modules (asserted by reading the import list; enforced by `pnpm --filter @usetheo/rag test:deps`)
- [ ] Classifier is a pure function — `classify-failure.ts` imports nothing (`grep -c '^import' returns 0`); no I/O, no clock, no randomness
- [ ] Every classifier branch has both a positive and a negative test (`testing.md §4.1`)
- [ ] `tavily-web-search.ts` existing tests pass **unchanged**, and all four failure paths are asserted to return `[]` (EC-7) — the never-throws contract is preserved
- [ ] **(EC-3)** `test_classify_finds_the_status_on_each_real_vendor_error_shape` passes for one real recorded error object from each of the three vendor SDKs, including the nested `err.response.status` and `err.cause.status` shapes
- [ ] Exactly one `withTimeout` implementation exists in the repo after this task
- [ ] Pass: coverage — 100% on `classify-failure.ts` (it is a critical path: it gates both retry and breaker)
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `wc -l` on every new file returns < 500 (per `architecture.md`)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] `pnpm --filter @usetheo/rag test:deps` green (no new prod dependency in the published package)
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Added`

---

### T1.2 — Measure per-provider outcomes before any threshold exists

#### Objective
Emit, per external provider call, the outcome class, the attempt number and the latency — so the error rate
that T2.2's threshold is derived from is a measurement rather than a guess.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds a small observability seam in `packages/api` that records
`(provider, outcome, attempt, latencyMs)` per external call, exposes an in-process readable snapshot, and
attaches the same fields to the existing OpenTelemetry boundary span.

**Why it is necessary now:** D4 makes this a **precondition** for choosing a threshold, and the milestone's
Top Risk #1 is a threshold chosen badly. Shipping it before the breaker also means that if the breaker later
misbehaves, the data to diagnose it already exists — which the blueprint shows is exactly what the entire
reference corpus lacks: no reference emits a numeric metric or a state-transition event from any breaker, so
an operator cannot answer "when did the breaker for provider X open?".

#### Evidence
- `Blueprint §"Observability: the corpus has essentially none"` — the ten-item gap list: no numeric metric, no
  tracing, no state-transition event, no suppressed-load counter, provider identity missing from every breaker
  signal, half-open probe outcome unobservable, breaker internal errors swallowed in bare `catch` blocks. Its
  conclusion: "the prior art is not a model here, it is a warning."
- `Blueprint §"Threshold provenance — the answer to Top Risk #1"` — no threshold in the corpus carries a
  rationale; the transferable property is env-overridability plus observability.
- The single best instrumentation the blueprint found is a structured `retry: {attempt, max, waited}` field,
  recommended for copying verbatim in shape.
- `packages/api/src/server/middleware/observability.ts:30-56` — the existing OTel boundary span and its
  bounded-cardinality discipline (`http.route` template, never the concrete path). The same discipline applies
  to provider labels.
- `packages/api/package.json:32` — `@opentelemetry/api` is present, used for traces only; there is no metrics
  backend. `packages/api/src/server/middleware/rate-limit.ts:9-23` is the only counter primitive in the repo.

#### Files to edit
```
packages/api/src/server/resilience/external-call-metrics.ts (NEW) — recorder + readable snapshot
packages/api/src/server/resilience/external-call-metrics.test.ts (NEW) — RED tests added first (TDD)
packages/api/src/server/app.ts — wire the recorder at the composition root (EC-2: this is the real root, not server.ts)
packages/api/src/worker.ts — wire the recorder at the composition root
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- **New file** in `packages/api/src/server/resilience/`, the adapter-side sibling of T1.1's domain module.
  It imports `@opentelemetry/api`; the domain module does not.
- `server.ts` (300 LoC) and `worker.ts` (1030 LoC) are the two composition roots
  (`architecture.md §1` — "Composition root is at the top … all wiring of concretes into interfaces happens
  there"). **`worker.ts` is already over the 500-LoC budget**, so this task adds at most a few wiring lines
  there and must not grow it materially — see D7's file-size discipline and the Drawbacks entry.
- **Downstream:** T2.1 emits breaker state transitions through this same recorder, so there is one
  observability path, not two.

#### Deep Dives
- **Cardinality.** Labels are `provider` (a bounded enum: `openai`, `anthropic`, `cohere`) and `outcome`
  (`success | retryable_failure | terminal_failure | rejected_by_breaker | deadline_exceeded | unclassified`).
  `unclassified` exists per EC-3: it is the visible signal that a vendor error shape escaped the classifier and
  is therefore being neither retried nor counted. A non-zero value in production is an alarm, not noise.
  `workspaceId`
  is **not** a metric label — it is unbounded, and the observability middleware already sets the bounded-
  cardinality precedent by using the route template rather than the concrete path. It goes on the span
  attribute and the structured log, where per-request cardinality is acceptable, not on the counter.
- **What "metric" means here.** D4's consequence is explicit: theo-rag has no metrics backend and this plan
  does not introduce one. The smallest thing that satisfies the DoD bullet is an in-process counter map with a
  readable snapshot (so an integration test can assert it non-zero — the `## Global Definition of Done`
  runtime-metric-proof requirement) plus span attributes and a structured log line.
- **The one field to copy verbatim.** The structured `retry: {attempt, max, waited}` shape the blueprint
  identifies as the best instrumentation in the corpus.
- **Invariant:** recording must never throw and never alter the call's outcome — the observe-only discipline
  `observability.ts` already states. A failure inside the recorder must not become a provider failure.
- **Edge case:** the recorder must be injectable and default to a no-op, so core provider tests need no
  telemetry stub — mirroring the no-op tracer pattern `observability.ts` documents.

#### Pseudo-code / Signatures
```pseudocode
-- packages/api/src/server/resilience/external-call-metrics.ts
type Outcome = 'success'|'retryable_failure'|'terminal_failure'|'rejected_by_breaker'
             |'deadline_exceeded'|'unclassified';   -- 'unclassified' added per EC-3
interface ExternalCallRecorder {
  record(e: {provider: string; outcome: Outcome; attempt: number; max: number; latencyMs: number}): void;
  snapshot(): ReadonlyMap<string, number>;      -- key: `${provider}:${outcome}`
}
export function createExternalCallRecorder(deps?: {tracer?: Tracer; logger?: Logger}): ExternalCallRecorder
export const NOOP_RECORDER: ExternalCallRecorder

# Example
input:  record({provider:'openai', outcome:'retryable_failure', attempt:1, max:3, latencyMs:820})
output: snapshot().get('openai:retryable_failure') === 1
```

#### Tasks
1. Write the RED tests (counts by key; snapshot readable; never throws; no-op default).
2. Implement the recorder with the bounded label set.
3. Attach span attributes + the structured `retry:{attempt,max,waited}` log field.
4. Wire it at both composition roots (minimal lines in `worker.ts`).
5. Add the `CHANGELOG.md` entry.

#### TDD
```
RED:     test_recorder_counts_outcomes_per_provider() — three records; assert snapshot keys/values exactly.
RED:     test_recorder_never_throws_when_the_sink_fails() — inject a logger whose info() throws; assert
         record() returns normally and the counter still increments (observe-only invariant).
RED:     test_recorder_emits_structured_retry_field() — assert the log payload contains
         retry:{attempt,max,waited} with the exact key names (the shape copied from prior art).
RED:     test_recorder_label_set_is_bounded() — assert workspaceId never appears as a snapshot key
         (negative case: the cardinality-explosion guard).
RED:     test_noop_recorder_records_nothing_and_never_throws() — snapshot() stays empty.
RED (EC-3): test_recorder_counts_unclassified_failures_as_a_distinct_outcome() — record an outcome the
         classifier could not match; assert snapshot has '{provider}:unclassified' >= 1. This makes
         the classifier's blind spot a visible counter instead of silence; a non-zero value in
         production means a vendor error shape is escaping classification and is being neither
         retried nor counted.
GREEN:   Implement the recorder + wiring.
REFACTOR: None expected.
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
The recorder is mutated from concurrent in-flight requests sharing one process — a shared-mutable-state
counter, which is exactly the atomic-counter invariant shape.

- **Atomic-counter invariant** — fire N concurrent `record()` calls for the same key via `Promise.all`;
  assert the final snapshot value === N (no Lost Update). The atomic-counter shape is the canonical proof and it is cheap.
- **Snapshot isolation** — assert `snapshot()` returns a value that does not change when the recorder is
  mutated afterwards (a leaked live reference would make an integration assertion racy).

#### Acceptance Criteria
- [ ] Snapshot counts are exact under N concurrent records — the atomic-counter test asserts `snapshot().get(key) === N` (no Lost Update)
- [ ] `record()` never throws, even when the injected logger/tracer throws
- [ ] Label set is bounded — `workspaceId` never becomes a counter key
- [ ] **(EC-3)** An `unclassified` outcome exists and is incremented on the classifier's default branch
- [ ] Structured log carries `retry: {attempt, max, waited}` with those exact key names
- [ ] Default recorder is a no-op — `test_noop_recorder_records_nothing_and_never_throws` asserts `snapshot()` stays empty, so provider tests need no telemetry stub
- [ ] `worker.ts` grows by wiring lines only (it is already over budget — must not worsen materially)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test` reports coverage >= 90% on the new file
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `external-call-metrics.ts` ≤ 500 lines

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Added`

---

## Phase 2: One provider, end-to-end — the proof

**Objective:** Install the breaker behind a domain port and prove, on a single provider, that it opens,
half-opens, closes, and actually blocks the call.

### T2.1 — Circuit-breaker port, `cockatiel` adapter, and bounded keyed registry

#### Objective
Declare the `CircuitBreaker` interface in the domain, implement it in `packages/api` with `cockatiel`, and
key it by `(provider, workspaceId)` with bounded eviction.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds a zero-dependency port to `packages/core/src/domain/resilience/`, an adapter in
`packages/api/src/server/resilience/` that wraps `cockatiel`'s `circuitBreaker` policy with a
`SamplingBreaker`, and a registry that lends one policy per composite key with LRU-style eviction.

**Why it is necessary now:** It is the direct implementation of D2, D3 and D6, and T2.2 cannot wire a provider
without it. Separating it from T2.2 keeps the diff reviewable: this task ships infrastructure with unit tests
and no behaviour change to any provider, so a reviewer can evaluate the abstraction on its own before judging
its application.

#### Evidence
- `architecture.md §2` — "the domain declares the contract; the adapter satisfies it" and the explicit
  anti-pattern "Service locator / global singletons resolving dependencies at runtime instead of constructor
  injection". That anti-pattern is why the port is in core and the registry is injected, not imported ambiently.
- `cockatiel@4.0.0` `dist/CircuitBreakerPolicy.js:193` — the half-open admission gate,
  `state.successes + state.failures + state.inFlight >= this.halfOpenSampling.calls`; `:303` — the default
  `{calls: 1, threshold: 0}`. **Counting `inFlight` is what bounds concurrent probes** — the property the
  corpus lacks.
- `cockatiel@4.0.0` `dist/breaker/SamplingBreaker.d.ts` — `minimumRps`, "Minimum number of RPS needed to be
  able to (potentially) open the circuit. Useful to avoid unnecessarily tripping under low load."
- `Blueprint §"Blocked questions and honest gaps"` — records half-open probe cost as **unanswered by the
  corpus**: every breaker found guards a cheap, repeatable call; none answers how to probe when the probe
  costs money and is not idempotent. D3 closes this with library evidence.
- `Blueprint §"Coverage Corner 4 — Techniques"` — nango's `// We accept that multiple concurrent calls may
  enter HALF_OPEN state for simplicity`, acceptable for webhooks and not for an LLM completion.
- `packages/api/src/server/middleware/rate-limit.ts:27-43` — the in-repo eviction discipline being reused:
  expire-first, then drop-oldest by insertion order, under an env-configurable `MAX_BUCKETS`.
- `Blueprint §"Recommendations"` — put the breaker **outside** the retry, not inside; nango does the opposite,
  which makes retries feed the failure counter and requires a string-prefix guard to stop the retry loop
  hammering an open circuit.

#### Files to edit
```
packages/core/src/domain/resilience/circuit-breaker.ts (NEW) — port + typed BreakerOpenError, zero third-party imports
packages/core/src/domain/resilience/index.ts — export the port
packages/api/src/server/resilience/cockatiel-breaker.ts (NEW) — adapter
packages/api/src/server/resilience/cockatiel-breaker.test.ts (NEW) — RED tests added first (TDD)
packages/api/src/server/resilience/breaker-registry.ts (NEW) — keyed, bounded registry
packages/api/src/server/resilience/breaker-registry.test.ts (NEW) — RED tests added first (TDD)
packages/api/package.json — add cockatiel dependency
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- **Port in core** — an interface plus a typed `BreakerOpenError`. Zero third-party imports, so
  `pnpm --filter @usetheo/rag test:deps` (the v9-M0 gate that walks shipped source and resolves every bare
  import against the manifest) stays green without adding anything to the published package's manifest.
- **Adapter in api** — the only file that imports `cockatiel`. If the library is ever replaced, this file and
  its test are the entire blast radius.
- **Registry** — depends on the adapter factory and the classifier from T1.1; consumed by T2.2's wiring.
- **Downstream:** nothing consumes any of this until T2.2, so this task is behaviour-neutral by construction.

#### Deep Dives
- **Composition order.** `breaker.execute(() => retryingCall())` — breaker **outside**, retry inside, per the
  blueprint's Recommendation 3. Its named trade-off is inherited explicitly: a transient blip now consumes one
  breaker failure instead of three, so the threshold is calibrated against *logical* failures, not attempts.
  This is also what removes the need for nango's string-prefix guard against retrying the breaker's own
  rejection — with the breaker outside, the retry loop never sees it.
- **Failure counting.** `handleWhen((err) => classifyExternalFailure(err) === 'retryable')` — D7 wired in one
  line. A terminal 401 is neither retried nor counted.
- **Half-open.** `halfOpenSampling` left at its default of one probe. The plan does **not** raise it: the
  probe is a paid, non-idempotent LLM completion.
- **Volume floor.** `SamplingBreaker({threshold, duration, minimumRps})` — `minimumRps` is the Top Risk #1
  mitigation and must be set, not defaulted away.
- **Kill switch (EC-4 — evaluated per call, not at construction).** `THEORAG_BREAKER_ENABLED=false` makes
  `execute()` pass through. The flag is read **on each call** (or from a short-TTL cache), never once when the
  registry is built. `## Drawbacks & Risks` names it as the last-resort mitigation for the milestone's Top Risk
  #1 — an outage caused by the breaker itself — and a lever that requires restarting every replica is not
  available during the incident it exists to end. Reading it per call makes the risk register honest.
- **Fail-open on internal error.** If the breaker itself throws, the call proceeds and the failure is
  **reported**, never swallowed — the blueprint records three bare `catch` blocks in nango that degrade to
  fail-open silently, which `error-handling.md §5` names as an anti-pattern ("swallowed; nobody learns what
  happened").
- **Invariant:** `BreakerOpenError` is a typed domain error carrying `provider` and `state`, per
  `error-handling.md §2` ("errors are explicit and typed … not `Error('processing error')`").
- **Edge case:** registry eviction of a key whose circuit is currently OPEN silently resets it to CLOSED.
  Eviction must therefore prefer entries in the CLOSED state, and the negative-case test must pin that an OPEN
  circuit is not evicted ahead of an idle CLOSED one.

#### Pseudo-code / Signatures
```pseudocode
-- packages/core/src/domain/resilience/circuit-breaker.ts   (ZERO third-party imports)
export type BreakerState = 'closed' | 'open' | 'half-open';
export interface CircuitBreaker {
  execute<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>;
  readonly state: BreakerState;
}
export class BreakerOpenError extends Error {            -- typed, per error-handling.md §2
  constructor(readonly provider: string, readonly state: BreakerState) { ... }
}

-- packages/api/src/server/resilience/breaker-registry.ts
export interface BreakerRegistry { for(provider: string, workspaceId: string): CircuitBreaker }
export function createBreakerRegistry(cfg): BreakerRegistry
  -- key = `${provider}:${workspaceId}`; evict expired first, then oldest CLOSED (never an OPEN one)

# Example
input:  registry.for('openai','ws_1') twice
output: the SAME CircuitBreaker instance (state is shared per key)
input:  registry.for('openai','ws_2')
output: a DIFFERENT instance (ws_1's open circuit does not affect ws_2)
```

#### Tasks
1. Add `cockatiel` to `packages/api/package.json` (after `/deps-audit` clears it).
2. Write the RED tests for the adapter (four transitions; blocked-call assertion; classifier respected).
3. Implement the adapter over `cockatiel` with `SamplingBreaker` + `minimumRps` + `handleWhen`.
4. Write the RED tests for the registry (per-key isolation; eviction; OPEN not evicted first).
5. Implement the registry reusing the `rate-limit.ts` eviction discipline.
6. Add the kill switch and the fail-open-but-report path.
7. Add the `CHANGELOG.md` entry.

#### TDD
```
RED:     test_breaker_opens_after_sustained_retryable_failures() — drive retryable failures past the
         threshold with fake timers; assert state === 'open'.
RED:     test_breaker_blocks_the_call_while_open() — THE GOAL ASSERTION. With the circuit open, call
         execute(providerCall) and assert BOTH that it rejects with BreakerOpenError AND
         expect(providerCall).not.toHaveBeenCalled(). This is the assertion the blueprint records
         that NO reference in the corpus makes; "não basta existir a classe" is not closed without it.
RED:     test_breaker_half_opens_after_cooldown() — advance fake timers past the cooldown; assert
         state === 'half-open'.
RED:     test_breaker_closes_when_the_half_open_probe_succeeds() — probe resolves; assert 'closed'.
RED:     test_breaker_reopens_when_the_half_open_probe_fails() — probe rejects; assert 'open' again.
RED:     test_breaker_admits_only_one_concurrent_half_open_probe() — fire 3 concurrent calls in half-open;
         assert providerCall was invoked EXACTLY once (this is the paid-probe guarantee, and the
         property nango explicitly declines).
RED:     test_breaker_does_not_count_terminal_failures_toward_opening() — feed 50 × {status:401};
         assert state stays 'closed'. This encodes D7 and the corpus bug we refuse to inherit.
RED:     test_breaker_does_not_open_below_minimum_volume() — a handful of failures under minimumRps
         leaves the circuit closed (Top Risk #1 encoded as a test).
RED:     test_breaker_disabled_by_kill_switch_is_pass_through() — with THEORAG_BREAKER_ENABLED=false,
         execute always calls through and never rejects with BreakerOpenError.
RED (EC-4): test_kill_switch_takes_effect_without_reconstructing_the_registry() — open a circuit, THEN
         flip THEORAG_BREAKER_ENABLED to false, then call execute on the SAME registry instance;
         assert the call passes through. FAILS if the flag is read once at construction — which
         would mean the emergency lever needs a redeploy during the incident it exists to end.
RED:     test_breaker_reports_rather_than_swallows_its_own_internal_error() — inject a policy that throws
         internally; assert the call still proceeds AND the recorder saw an error record
         (negative case: fail-open must never be silent).
RED:     test_registry_isolates_state_per_provider_and_workspace() — open ws_1's openai circuit; assert
         ws_2's openai circuit and ws_1's anthropic circuit are both still closed.
RED:     test_registry_evicts_under_the_configured_cap() — exceed the cap; assert size stays bounded.
RED:     test_registry_never_evicts_an_open_circuit_ahead_of_an_idle_closed_one() — negative case.
GREEN:   Implement port, adapter, registry.
REFACTOR: None expected.
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
The breaker is shared mutable state read and written by concurrent in-flight requests, and half-open admission
is *defined* by a concurrency property. Single-threaded TDD cannot prove it.

- **Bounded-probe invariant (the load-bearing one)** — in half-open, launch 3+ concurrent `execute` calls via
  `Promise.all` and assert the underlying provider function was invoked **exactly once**, with the others
  rejecting. That assertion is what makes "the probe costs money" safe, and it is the property
  `Blueprint §"Coverage Corner 4 — Techniques"` shows nango deliberately does not provide.
- **Atomic failure counting** — N concurrent failing calls against one key; assert the circuit opens exactly
  once and the recorded failure count === N (no Lost Update on the shared counter).
- **Registry race on first use** — call `registry.for('openai','ws_1')` concurrently from N callers; assert
  every caller receives the **same** instance (a lost-update here would silently give each request its own
  circuit, making the breaker inert — a failure that no single-threaded test can see).
- **Cancellation propagation** — abort the caller signal mid-`execute`; assert the signal reaches the wrapped
  function and the call stops (this is the D1 seam passing through the breaker).

#### Acceptance Criteria
- [ ] All four transitions (`closed→open`, `open→half-open`, `half-open→closed`, `half-open→open`) asserted
- [ ] `expect(providerCall).not.toHaveBeenCalled()` asserted while open — the Goal metric's core assertion
- [ ] Exactly one provider invocation under 3+ concurrent half-open probes — `test_breaker_admits_only_one_concurrent_half_open_probe` asserts `providerCall` was called exactly 1 time
- [ ] Terminal failures (401/403/404/422) never open the circuit — `test_breaker_does_not_count_terminal_failures_toward_opening` asserts `state` equals `closed` after 50 injected 401s
- [ ] Circuit does not open below `minimumRps`
- [ ] Per-key isolation proven across both `provider` and `workspaceId` axes
- [ ] Registry size bounded — `test_registry_evicts_under_the_configured_cap` asserts size <= cap, and `test_registry_never_evicts_an_open_circuit_ahead_of_an_idle_closed_one` passes
- [ ] Kill switch degrades to pass-through without reconstructing the registry (EC-4) — `test_kill_switch_takes_effect_without_reconstructing_the_registry` passes
- [ ] `packages/core/src/domain/resilience/circuit-breaker.ts` imports **zero** third-party modules
- [ ] `cockatiel` appears **only** in `packages/api/package.json`, never in `packages/core/package.json`
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test` reports coverage = 100% on the adapter's state-transition paths (critical path)
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `wc -l` on every new file returns < 500 (per `architecture.md`)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm --filter @usetheo/rag test:deps` green (published package unchanged)
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Added`

---

### T2.2 — Wire the OpenAI LLM provider end-to-end and prove the breaker in integration

#### Objective
Make `openai-llm-provider` the first provider guarded by the breaker with exactly one effective retry layer,
and prove open/half-open/close against the real handler path.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Injects the breaker into the OpenAI chat provider at the composition root, applies
D5's audit outcome to its retry layer, and adds the integration test that is this plan's Goal metric.

**Why it is necessary now:** It is the "one provider end-to-end" step that converts substrate into a proven
capability. Doing exactly one provider first means the abstraction is validated against reality before it is
replicated three more times in T3.1 — the alternative (wire all four, then test) is the pattern this plan's
ordering exists to avoid. It also produces the observed error-rate reading, required by D4 and Q2, that
justifies the shipped threshold.

#### Evidence
- `packages/core/src/domain/llm-providers/openai-llm-provider.ts:171` —
  `const result = await executeWithBackoff(async () => { … })` wrapping the OpenAI SDK call.
- `packages/core/src/domain/llm-providers/openai-llm-provider.ts:152`, `:157` —
  `loadOptionalModule('openai')` then `new mod.default({…})`, constructed **without** a `timeout` and
  therefore at the vendor default of `maxRetries: 2`.
- **The measured multiplication:** `executeWithBackoff` defaults to `maxRetries = 3`
  (`execute-with-backoff.ts:28`, 3 attempts) × the OpenAI SDK default of 2 retries (3 attempts) = **9 upstream
  calls per logical `/v1/answers` request**, before any job-level retry.
- `packages/core/src/domain/llm-providers/openai-llm-provider.ts:114-116` — `opts.signal` is already forwarded
  to the SDK, so D1's deadline reaches the vendor without new plumbing.
- `packages/core/src/domain/transcription/openai-transcription-provider.ts:107-110` — the in-repo precedent for
  configuring the vendor client explicitly (`maxRetries`, `timeout`) instead of wrapping it; it is the only
  vendor SDK in the repo given an explicit timeout, and it does **not** use `executeWithBackoff`.
- `Blueprint §"actually discards"` — why the vendor's retry is retained and the outer
  layer removed rather than the reverse.
- `Blueprint §"Coverage Corner 1 — Integration Tests"` — the determinism techniques: inject `delayMs: () => 0`
  as a proper seam rather than monkey-patching a live instance, and drive breaker state by manual tick rather
  than by real sleeps.

#### Files to edit
```
packages/core/src/domain/llm-providers/openai-llm-provider.ts — accept an injected resilience wrapper; apply D5's audit outcome
packages/core/src/domain/llm-providers/openai-llm-provider.test.ts — RED tests added first (TDD)
packages/api/src/server/app.ts — inject the breaker REGISTRY (not a resolved breaker) into the provider (EC-1, EC-2)
packages/core/src/domain/llm-providers/types.ts — add optional workspaceId to GenerateOptions (EC-1)
packages/core/src/domain/pipeline/answer.ts — copy opts.workspaceId into generateOpts alongside signal (EC-1)
packages/api/src/worker.ts — same wiring for the worker process
packages/api/tests/integration/resilience/breaker-openai.test.ts (NEW) — RED integration test added first (TDD)
CHANGELOG.md — [Unreleased] § Changed entry
```

#### Deep file dependency analysis
- `openai-llm-provider.ts` (227 LoC, `988ebfc7`) — gains an **optional** injected wrapper defaulting to
  pass-through, so `packages/core` keeps zero knowledge of `cockatiel` and every existing core test runs
  unchanged with no breaker. `LlmProviderError` hierarchy is untouched, per the Baseline Context invariant.
- `app.ts` (688 LoC) / `worker.ts` (1030 LoC) — the two composition roots per `architecture.md §1`. Both are already over the 500-LoC budget (EC-11);
  wiring lines only.
- **Downstream:** `pipeline.answer` → the provider. `answers.ts` (via T0.2) supplies the deadline signal that
  now flows breaker → retry → SDK.
- **Test-path pre-flight:** `packages/api/tests/integration/resilience/breaker-openai.test.ts` matches
  `packages/api/vitest.integration.config.ts` `include: ['tests/integration/**/*.test.ts']` — verified, no
  config change needed. Co-located unit tests match
  `vitest.contract.config.ts` `include: ['tests/contract/**/*.contract.test.ts', 'src/**/*.test.ts']`.

#### Deep Dives
- **Composition:** `breaker.execute(signal => sdkCallWithVendorRetry(signal))` — breaker outside, one retry
  layer inside, deadline signal threaded through both.
- **The retry decision (D5 applied):** the outer `executeWithBackoff` is removed from this call site and the
  vendor SDK's retry is retained, because the vendor's is strictly broader — it honours `Retry-After`, filters
  on status, and respects the `x-should-retry` server override, none of which the 72-LoC helper does. The one
  axis where the vendor is worse (uncapped `Retry-After`) is bounded by D1's deadline, which is why D1 lands
  in Phase 0 and this task in Phase 2.
- **Declared budget for this provider:** breaker(1) × in-call(1, removed) × SDK(3 attempts) = **3 upstream
  calls** per logical `/v1/answers` request, down from 9. T3.2 proves this number by test.
- **No fabricated telemetry.** The provider reports outcomes through T1.2's recorder; the breaker reports its
  own transitions through the same recorder, so job-level and in-call attempts are joinable — gap (10) in the
  blueprint's observability list.
- **Threshold provenance (Q2).** The value shipped here must cite the per-provider error rate observed via
  T1.2. A number without that observation is a Rule 3 violation.
- **Edge case:** with the breaker open, `/v1/answers` must return a typed, retryable-looking client error
  (not a 500), so a caller can back off — `error-handling.md §2` and `§3` (fail fast, fail clear).
- **Edge case:** a deadline abort must be classified `terminal` (T1.1) so it is neither retried nor counted
  toward opening the circuit. Otherwise a slow-but-healthy provider would trip its own breaker via our own
  deadline — a self-inflicted outage.

#### Pseudo-code / Signatures
```pseudocode
-- openai-llm-provider.ts (call site ~:171)
-- BEFORE: await executeWithBackoff(async () => openai.chat.completions.create(...))
-- AFTER:
const guarded = deps.breakers?.for('openai', opts.workspaceId ?? UNKNOWN_WORKSPACE)
             ?? PASS_THROUGH;                              -- core stays cockatiel-free
const result = await guarded.execute(
  (signal) => openai.chat.completions.create({...body}, {signal}),   -- vendor retry retained
  opts.signal,
);

-- packages/core/src/domain/llm-providers/types.ts  (EC-1)
interface GenerateOptions { model?; temperature?; maxTokens?; signal?;
                            workspaceId?: string }   -- NEW, optional: every caller keeps compiling

-- packages/core/src/domain/pipeline/answer.ts (~:53)  (EC-1)
if (opts.signal      !== undefined) generateOpts.signal      = opts.signal;
if (opts.workspaceId !== undefined) generateOpts.workspaceId = opts.workspaceId;   -- NEW

-- openai-llm-provider.ts — resolve the key PER CALL, not at wiring time  (EC-1)
const guarded = deps.breakers?.for('openai', opts.workspaceId ?? UNKNOWN_WORKSPACE) ?? PASS_THROUGH;

-- packages/api/src/server/app.ts (composition root) — inject the REGISTRY, not a resolved breaker (EC-1)
const registry = createBreakerRegistry({recorder, classify: classifyExternalFailure, ...cfg});
llmProvider = createOpenAiLlmProvider({..., breakers: registry});   -- tenant resolved per call

# Example
input:  6 consecutive 503s from OpenAI for workspace ws_1
output: circuit for ('openai','ws_1') === 'open';
        the 7th request returns a typed breaker error WITHOUT calling OpenAI;
        recorder snapshot has 'openai:rejected_by_breaker' >= 1
```

#### Tasks
1. Write the RED unit tests on the provider (wrapper honoured; pass-through default; budget reduced).
2. Write the RED integration test asserting the full transition cycle through the handler path.
3. Apply D5's audit outcome: remove `executeWithBackoff` from this call site, retain vendor retry.
4. Add the optional `resilience` dep with a pass-through default.
5. Wire registry + recorder at both composition roots.
6. Record the observed per-provider error rate and cite it beside the shipped threshold.
7. Add the `CHANGELOG.md` entry.

#### TDD
```
RED:     test_openai_provider_routes_the_call_through_the_injected_resilience_wrapper() — assert the
         injected wrapper's execute() was called exactly once per logical call.
RED (EC-1): test_openai_provider_resolves_the_breaker_key_per_call_from_workspace_id() — inject a spy
         registry; make two calls with different opts.workspaceId; assert registry.for() was called
         with ('openai','ws_1') then ('openai','ws_2'). FAILS if a resolved breaker is injected.
RED (EC-1): test_answer_pipeline_threads_workspace_id_into_generate_options() — call pipeline.answer with
         workspaceId 'ws_1'; capture the GenerateOptions handed to llmProvider.generate; assert
         generateOpts.workspaceId === 'ws_1'. FAILS today: answer.ts:49-53 never copies it.
RED (EC-1): test_openai_provider_falls_back_to_a_single_shared_key_when_workspace_is_absent() — omit
         workspaceId; assert registry.for('openai', UNKNOWN_WORKSPACE) — one shared circuit, never a
         per-call throwaway that could never accumulate enough failures to open.
RED:     test_openai_provider_defaults_to_pass_through_when_no_wrapper_is_injected() — existing core
         behaviour preserved; no breaker required in core tests.
RED:     test_openai_provider_makes_at_most_the_declared_upstream_attempts() — stub the SDK to always
         fail; count invocations; assert === the declared budget (3), NOT 9. Encodes the fix.
RED:     test_openai_provider_propagates_the_deadline_signal_to_the_sdk() — assert the signal handed to
         chat.completions.create is the one derived from the caller's.
RED:     test_openai_deadline_abort_is_not_counted_toward_opening_the_circuit() — negative case: feed
         deadline aborts; assert the circuit stays closed (self-inflicted-outage guard).
RED (integration, breaker-openai.test.ts):
         test_breaker_opens_then_half_opens_then_closes_for_openai_llm() — THE GOAL METRIC. Drive a
         failing injected provider through the real handler path; assert (a) the circuit opens,
         (b) while open the provider function is NOT invoked
             (expect(providerCall).not.toHaveBeenCalled()),
         (c) the route returns a typed breaker error, not a 500,
         (d) after cooldown the state is half-open and exactly ONE probe is admitted,
         (e) on probe success the state returns to closed,
         (f) recorder snapshot shows 'openai:rejected_by_breaker' non-zero
             (the runtime-metric proof required by the Global DoD).
GREEN:   Implement wiring + retry-layer removal.
REFACTOR: Delete now-unused imports; if all four call sites have migrated (they have not yet at this
         point — three remain until T3.1), executeWithBackoff stays until T3.1 decides its fate.
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test:integration
```

#### Concurrency tests
The provider now shares a breaker instance across concurrent requests for the same workspace.

- **Shared-breaker atomicity** — fire N concurrent failing requests for one workspace via `Promise.all`;
  assert the circuit opens exactly once and the recorded failure count === N.
- **Bounded probe through the real path** — with the circuit half-open, fire 3 concurrent `/v1/answers`
  requests; assert the provider was invoked exactly once and the other two received the typed breaker error.
  This is the paid-probe guarantee proven end-to-end rather than only at the adapter level.
- **Cancellation propagation** — abort the client request mid-flight; assert the signal reaches
  `chat.completions.create` and the upstream call stops (T0.2's deadline seam surviving the breaker layer).
- **Cross-workspace independence under load** — concurrent failing traffic for `ws_1` and healthy traffic for
  `ws_2`; assert `ws_2` is never rejected (D2's isolation proven under concurrency, not just sequentially).

#### Acceptance Criteria
- [ ] Integration test `test_breaker_opens_then_half_opens_then_closes_for_openai_llm` passes, including `expect(providerCall).not.toHaveBeenCalled()` while open — **this is the Goal metric**
- [ ] Upstream attempts per logical `/v1/answers` request reduced from 9 to the declared budget, asserted by test
- [ ] `packages/core` contains no import of `cockatiel` (pass-through default proves it)
- [ ] Existing `openai-llm-provider` tests pass unchanged with no breaker injected
- [ ] Deadline aborts do not count toward opening the circuit — `test_openai_deadline_abort_is_not_counted_toward_opening_the_circuit` asserts `state` equals `closed`
- [ ] **(EC-1)** The breaker key is resolved **per call** from `opts.workspaceId`; the composition root injects the registry, never a resolved breaker
- [ ] **(EC-1)** `answer.ts` copies `opts.workspaceId` into `generateOpts`; two calls with different tenants resolve two different circuits
- [ ] Breaker-open response is a typed client error — the integration test asserts the route returns a typed breaker error body and `status < 500`
- [ ] Recorder snapshot shows `openai:rejected_by_breaker` non-zero in the integration workload
- [ ] The shipped threshold cites the error rate observed via T1.2 — the value in `breaker-registry.ts` carries a comment naming the measured per-provider rate (Q2 answered with data, not a guess)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test` reports coverage = 100% on the changed provider call path
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `openai-llm-provider.ts` ≤ 500 lines (227 today)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm -r test` green
- [ ] `pnpm --filter @usetheo/rag-api test:integration` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Changed`

---

## Phase 3: Generalise and declare

**Objective:** Apply the proven pattern to the remaining three metered providers, and declare + prove the
attempt budget.

### T3.1 — Per-SDK audit and rollout to Anthropic, Cohere and OpenAI embeddings

#### Objective
Repeat T2.2's pattern for the other three `executeWithBackoff` call sites, deciding the retry mechanism per
SDK from an audit rather than a blanket rule, and resolve the helper's fate.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Audits each remaining vendor SDK's retry behaviour, wires the breaker into each
provider, removes or retains `executeWithBackoff` per call site, and deletes the helper if it ends with no
callers.

**Why it is necessary now:** D5 requires the mechanism to be chosen **per call**, and the audit is only cheap
once the pattern is proven — doing it before T2.2 would mean auditing against an unvalidated design. It also
resolves Q3, which is the last open input to the budget T3.2 declares.

#### Evidence
- Remaining call sites: `anthropic-llm-provider.ts:154`, `cohere-embedder.ts:93`, `openai-embedder.ts:260` —
  the three of four not migrated by T2.2.
- `anthropic-llm-provider.ts:140` — `new Anthropic({…})` at the vendor default `maxRetries: 2`;
  `:118-120` already forwards `opts.signal`.
- `cohere-embedder.ts:72-73` — `await import('cohere-ai')` then `new mod.CohereClientV2({token})`; whether
  this SDK implements retry at all is **Q3, unresolved** — the audit answers it.
- `openai-embedder.ts:100` — `OpenAIClientOptions` already declares a `timeout?: number` passed through at
  `:227`, but it is never set by default; `:268` already forwards the signal.
- `Blueprint §"actually discards"` — the per-SDK audit obligation, and the concrete
  hazard (idempotency-key coupling) that makes a blanket toggle unsafe.
- `code-quality-golden-rule.md §3` — an exported symbol with no caller and no test is
  `dead_code_unallowlisted_{language}`, a `FAIL_HARD`. That gate is why the helper's fate must be resolved **in
  this task**, not left for later.

#### Files to edit
```
packages/core/src/domain/llm-providers/anthropic-llm-provider.ts — inject resilience; apply audit outcome
packages/core/src/domain/llm-providers/anthropic-llm-provider.test.ts — RED tests added first (TDD)
packages/core/src/domain/embedders/openai-embedder.ts — inject resilience; apply audit outcome
packages/core/src/domain/embedders/openai-embedder.test.ts — RED tests added first (TDD)
packages/core/src/domain/embedders/cohere-embedder.ts — inject resilience; apply audit outcome (Q3)
packages/core/src/domain/embedders/cohere-embedder.test.ts — RED tests added first (TDD)
packages/core/src/domain/embedders/_internal/execute-with-backoff.ts — REMOVE if it ends with zero callers
packages/core/tests/integration/embedders/_internal/execute-with-backoff.test.ts — remove with it
packages/api/src/server/app.ts — extend registry wiring to the three providers (EC-2)
packages/api/src/worker.ts — same
CHANGELOG.md — [Unreleased] § Changed (+ § Removed if the helper goes)
```

#### Deep file dependency analysis
- Each provider gains the same optional `resilience` dep with a pass-through default that T2.2 established, so
  the change is uniform and reviewable.
- `execute-with-backoff.ts` has exactly 4 production callers (Baseline Context). T2.2 removed one. If this task
  removes the other three, the helper and its integration test are deleted **in the same commit** — a partial
  removal leaves an exported symbol with no production caller, which `/code-quality` treats as `FAIL_HARD`.
- `embedders/types.ts:19` mentions the helper in a doc comment; that comment must be corrected or removed with
  it, or the docs claim behaviour that no longer exists.
- `openai-embedder.ts` is 296 LoC and must stay ≤ 500.

#### Deep Dives
- **Audit checklist per SDK** (recorded in the plan's implementation log, not just decided in a commit
  message): does the SDK retry at all; what is its default attempt count; does it honour `Retry-After` and is
  it capped; does it filter on status; is any other behaviour coupled to the retry setting (the
  idempotency-key hazard); does it accept an `AbortSignal`; does it accept a per-attempt `timeout`.
- **Decision rule:** retain the vendor's retry when it is at least as broad as `executeWithBackoff` (which is
  a low bar: no `Retry-After`, no status filter, no deadline). If a vendor has **no** retry — the open
  possibility for Cohere — then `executeWithBackoff` is retained for that call site and is the single layer.
  D5 explicitly permits this divergence, and the plan must not pretend to uniformity it did not measure.
- **Invariant:** every provider keeps forwarding `opts.signal`. Losing that would silently break T0.2's
  deadline for that provider — a regression invisible to the provider's own tests.
- **Edge case:** `openai-embedder` is called in **batches** from the ingest path, so a breaker rejection must
  surface as a batch-level failure the caller can act on, not as a silently short batch.
- **Edge case:** embeddings run in the worker where a per-job `AbortController` already exists
  (`worker.ts:216`, `:296`); the breaker must compose with it rather than replace it.

#### Pseudo-code / Signatures
```pseudocode
-- per provider, identical shape to T2.2
const guarded = deps.resilience ?? PASS_THROUGH;
return guarded.execute((signal) => vendorCall({...}, {signal}), opts.signal);

-- decision recorded per SDK
audit(sdk) -> { hasRetry, defaultAttempts, honorsRetryAfter, capped, filtersStatus,
                coupledBehaviour, acceptsSignal, acceptsTimeout }
        -> keep vendor retry  (drop executeWithBackoff)
        OR keep executeWithBackoff (vendor has none)

# Example (hypothetical audit outcome for Cohere — Q3)
input:  cohere-ai has no built-in retry
output: executeWithBackoff RETAINED for cohere-embedder only; helper NOT deleted;
        CHANGELOG records the divergence and the reason
```

#### Tasks
1. Audit each of the three SDKs against the checklist; record the findings.
2. Write the RED tests per provider (wrapper honoured; pass-through default; signal still forwarded; declared budget).
3. Wire the breaker into each provider.
4. Apply the per-SDK retry decision.
5. Delete `executeWithBackoff` + its test **only if** zero production callers remain; otherwise document why it survives.
6. Correct the doc comment at `embedders/types.ts:19` to match reality.
7. Extend composition-root wiring; add the `CHANGELOG.md` entries.

#### TDD
```
RED:     test_anthropic_provider_routes_through_the_injected_wrapper() — execute() called once per call.
RED:     test_cohere_embedder_routes_through_the_injected_wrapper() — same.
RED:     test_openai_embedder_routes_through_the_injected_wrapper() — same.
RED:     test_each_provider_defaults_to_pass_through_without_a_wrapper() — existing behaviour preserved.
RED:     test_each_provider_still_forwards_the_caller_signal_to_the_vendor() — regression pin; losing
         this would silently break T0.2's deadline per provider.
RED:     test_each_provider_makes_at_most_its_declared_upstream_attempts() — stub to always fail; count.
RED:     test_openai_embedder_batch_surfaces_breaker_rejection_as_a_batch_failure() — negative case:
         assert it does NOT return a silently-short batch.
RED (EC-6): test_embedder_breaker_rejection_leaves_the_document_recoverable() — with the embeddings
         circuit open, run an ingest job; assert the document lands in a state a later retry or
         reconciler can pick up, and that the failure is the TYPED breaker error. Rationale: 
         INGEST_SEND_OPTIONS pins retryLimit: 0 (queue.ts:67-68), so a transient brownout would
         otherwise become a PERMANENT document failure with no job-level retry to recover it. The
         outbox/reconciler itself is M6's scope (D8) — this asserts recoverability, it does not
         build the reconciler.
RED:     test_execute_with_backoff_has_no_production_callers() — a repo-level assertion that runs ONLY
         if the audit concluded full migration; guards against a half-removed helper reaching
         /code-quality as dead_code_unallowlisted_typescript.
GREEN:   Wire all three; apply per-SDK decisions; delete or retain the helper accordingly.
REFACTOR: Remove the stale doc comment referencing the helper if it was deleted.
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag test:integration
```

#### Concurrency tests
Three more providers now share breaker instances across concurrent callers; the embedder additionally runs
under the worker's existing per-job `AbortController`.

- **Atomic-counter invariant, per provider** — N concurrent failing calls per provider key; assert the circuit
  opens exactly once and the failure count === N (no Lost Update on the shared counter).
- **Cancellation propagation through two sources** — abort the worker's per-job controller
  (`worker.ts:216`) mid-embed; assert the signal reaches the vendor call and the breaker does **not** count
  the resulting abort as a retryable failure. The assertion covers cancellation propagation across two composed sources
  (job controller + request deadline), which single-threaded tests cannot exercise.
- **Concurrent test of circuit independence** — a parallel test driving failing Anthropic traffic alongside
  healthy OpenAI traffic; assert the OpenAI circuit stays closed throughout.

#### Acceptance Criteria
- [ ] All four metered AI providers route through the breaker — `each_provider_routes_through_the_injected_wrapper` passes for `openai-llm`, `anthropic-llm`, `cohere-embedder` and `openai-embedder`
- [ ] Per-SDK audit findings recorded (not merely decided) — the implementation log contains one filled audit row per SDK covering `hasRetry`, `defaultAttempts`, `honorsRetryAfter`, `capped`, `filtersStatus`, `coupledBehaviour`, `acceptsSignal`, `acceptsTimeout`
- [ ] `executeWithBackoff` is either deleted with its test, or retained with a written reason — never left with zero production callers
- [ ] `embedders/types.ts:19` doc comment matches the post-change reality
- [ ] Every provider still forwards `opts.signal` to its vendor call
- [ ] Batch embedder surfaces a breaker rejection as a batch failure — `test_openai_embedder_batch_surfaces_breaker_rejection_as_a_batch_failure` asserts the call rejects rather than returning a shorter array
- [ ] **(EC-6)** A breaker rejection during ingest leaves the document recoverable and surfaces the typed breaker error (`INGEST_SEND_OPTIONS` pins `retryLimit: 0`, so there is no job-level retry to recover it)
- [ ] Existing provider tests pass unchanged with no breaker injected — `pnpm --filter @usetheo/rag test` exits 0 with zero test-file edits outside the new cases
- [ ] Pass: coverage — `pnpm -r test` reports coverage >= 90% on changed files and = 100% on the changed call paths
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files
- [ ] Pass: size — `wc -l` on every changed file returns < 500 (per `architecture.md`)

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm -r test` green
- [ ] `pnpm --filter @usetheo/rag test:deps` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Changed` (and `§ Removed` if the helper was deleted)

---

### T3.2 — Declare the attempt budget and prove it by test

#### Objective
State, as a single documented number per logical call, the maximum upstream attempts the system can make —
and prove it with a test that fails if any layer is re-added.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** Adds an executable specification asserting the total upstream attempt count for the
two logical-call shapes (`/v1/answers` request, `connector_sync` job), and documents the arithmetic.

**Why it is necessary now:** The milestone's DoD requires the maximum to be "declarado e provado por teste",
and the number is only knowable once T0.1 fixed the job factor and T3.1 fixed the in-call factor. It lands
last because it is the regression guard for everything before it: a future contributor re-adding a retry layer
breaks this test rather than silently restoring the 9× amplification.

#### Evidence
- `Blueprint §"What the job runner already guarantees"` — the attempt-multiplication table; the pg-boss row
  (stock defaults + a stock vendor client = 9 upstream calls per logical job, first three with zero spacing) is
  the exact shape `connector_sync` had before T0.1.
- The measured pre-state on the answers path: `executeWithBackoff` 3 attempts
  (`execute-with-backoff.ts:28`) × OpenAI SDK 3 attempts = **9**.
- `Blueprint §"ADRs"` — "the declared max-attempts-per-logical-call becomes vendor-default × job-retries,
  which is provable by test … and must be reconciled with the pg-boss defaults".
- `Blueprint §"Coverage Corner 1 — Integration Tests"` — the attempt-ordinal assertion
  (`expect(state.aAttempts).toEqual([0, 1])`) is strictly stronger than a bare count, and is the shape to copy;
  and the corpus-wide null result that **no project asserts a slept duration**, so this plan must not write an
  acceptance criterion that implies otherwise.

#### Files to edit
```
packages/api/tests/integration/resilience/attempt-budget.test.ts (NEW) — RED test added first (TDD)
CHANGELOG.md — [Unreleased] § Changed entry stating the declared budget
```

#### Deep file dependency analysis
- Pure test addition plus documentation; no production file changes, so the risk is confined to the test suite.
- Depends on T0.1 (job factor), T2.2 and T3.1 (in-call factor). Running it before those land yields a
  legitimate RED.
- Test path matches `packages/api/vitest.integration.config.ts` `include: ['tests/integration/**/*.test.ts']`
  — verified.

#### Deep Dives
- **The arithmetic, stated once:** `upstream attempts = job retries × in-call retries × vendor SDK attempts`.
  For `/v1/answers` the job factor is 1 (synchronous request). For `connector_sync` it is T0.1's declared
  `retryLimit + 1`.
- **Assert ordinals, not just totals.** Recording the attempt sequence catches an off-by-one that a bare count
  hides, and matches the strongest technique the blueprint found.
- **Do not assert elapsed wall-clock time.** No project in the corpus does; asserting a slept duration is the
  canonical flaky test, and `testing.md §6` names time in tests as an anti-pattern. Assert the *computed*
  delay or the attempt sequence instead.
- **Invariant:** the breaker must not inflate the count — a rejected call is **zero** upstream attempts, which
  is the entire point of load shedding and must be asserted explicitly.
- **Edge case:** a deadline firing mid-retry truncates the sequence; the test must assert the observed
  sequence is a **prefix** of the budget, never longer than it.

#### Pseudo-code / Signatures
```pseudocode
-- packages/api/tests/integration/resilience/attempt-budget.test.ts
const BUDGET = { answers_request: <N>, connector_sync_job: <M> };   -- the DECLARED numbers

test: drive an always-failing injected provider through POST /v1/answers
      collect attempt ordinals -> [0,1,2,...]
      assert ordinals.length === BUDGET.answers_request
      assert ordinals === [0..BUDGET.answers_request-1]      -- ordinals, not just a count

# Example
input:  provider always throws {status: 503}, breaker closed
output: attempt ordinals [0,1,2]; length 3 === declared budget (was 9 before this milestone)
```

#### Tasks
1. Write the RED test capturing attempt ordinals for the `/v1/answers` path.
2. Write the RED test for the `connector_sync` job path.
3. Assert a breaker-rejected call makes zero upstream attempts.
4. Assert a deadline-truncated sequence is a prefix, never longer than the budget.
5. Document the arithmetic and the two numbers in `CHANGELOG.md`.

#### TDD
```
RED:     test_answers_request_makes_at_most_the_declared_upstream_attempts() — collect ordinals from an
         always-failing injected provider; assert the exact sequence AND its length.
RED:     test_connector_sync_job_makes_at_most_the_declared_upstream_attempts() — same for the job path,
         reconciling T0.1's job factor with the in-call factor.
RED:     test_breaker_rejection_makes_zero_upstream_attempts() — with the circuit open, assert the
         provider ordinal list is EMPTY (load shedding is the point; a rejection that still calls
         upstream is not shedding).
RED:     test_deadline_truncated_sequence_is_a_prefix_of_the_budget() — fire the deadline mid-retry;
         assert observed.length <= BUDGET and observed === BUDGET.slice(0, observed.length).
GREEN:   No production change expected — these assert the state T0.1 + T2.2 + T3.1 produced. If any
         fails, the defect is in those tasks, and the fix belongs there, not here.
REFACTOR: None expected.
VERIFY:  pnpm --filter @usetheo/rag-api test:integration
```

#### Concurrency tests
The budget is a per-logical-call property, so it must hold under concurrency, not only in isolation.

- **Atomic-counter invariant on the attempt budget** — a concurrent test firing N failing requests at once;
  assert **each** request's attempt sequence independently satisfies the budget. A shared retry counter would
  show up as one request consuming another's attempts — a Lost Update a sequential test cannot see.
- **Parallel test that shed calls stay shed** — with the circuit open, fire N concurrent requests; assert zero
  upstream attempts in total across all of them.
- **Cancellation propagation under load** — abort a subset of the concurrent requests mid-flight; assert each
  aborted request's observed attempt sequence stops immediately and remains a prefix of the budget.

#### Acceptance Criteria
- [ ] Declared budget documented as an explicit number per logical-call shape — `BUDGET` in `attempt-budget.test.ts` contains a numeric literal per shape and the CHANGELOG shows the arithmetic
- [ ] Attempt ordinals asserted, not merely a total count — the test asserts `ordinals` equals `[0,1,2]`, not just `ordinals.length`
- [ ] A breaker-rejected call makes exactly zero upstream attempts — `test_breaker_rejection_makes_zero_upstream_attempts` asserts the ordinal list `equals []`
- [ ] A deadline-truncated sequence is a prefix of the budget — `test_deadline_truncated_sequence_is_a_prefix_of_the_budget` asserts `observed.length <= BUDGET`
- [ ] The budget holds per-request under concurrent load — the concurrent test asserts every request's own ordinal sequence `equals` the declared budget
- [ ] No test asserts an elapsed wall-clock sleep duration (`testing.md §6`)
- [ ] Pass: lint — `pnpm -r lint` reports 0 warnings on changed files

#### DoD
- [ ] All tasks completed and validated — `pnpm -r test` exits 0
- [ ] `pnpm --filter @usetheo/rag-api test:integration` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Changed` with the declared budget

---

## Coverage Matrix

| # | Gap / Requirement (source) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Circuit breaker on metered AI-provider calls, with declared states and thresholds (M3 DoD b1, EST-6) | T2.1, T2.2, T3.1 | `cockatiel`-backed breaker behind a domain port, keyed `(provider, workspaceId)`, applied to all four metered AI call sites |
| 2 | Integration test proves the breaker **opens** and **half-opens** — "não basta existir a classe" (M3 DoD b1, EST-6) | T2.1, T2.2 | All four transitions asserted at the adapter level; the full cycle asserted end-to-end through the handler in `breaker-openai.test.ts`, including `expect(providerCall).not.toHaveBeenCalled()` |
| 3 | Exactly **one effective retry layer** per logical call; mechanism chosen per call with losses declared (M3 DoD b2 as amended 2026-07-27, EST-8) | T2.2, T3.1, D5 | `executeWithBackoff` removed per call site after a per-SDK audit; vendor retry retained where broader; divergences recorded |
| 4 | Maximum upstream attempts per logical call **declared and proven by test** (M3 DoD b2, EST-8) | T0.1, T3.2 | Job factor fixed at the one unguarded enqueue site; budget asserted by attempt-ordinal tests for both logical-call shapes |
| 5 | `POST /v1/answers` has a request deadline and cancels upstream work on client disconnect, at parity with the SSE sibling (M3 DoD b3, EST-7) | T0.2, D1 | `c.req.raw.signal` read eagerly, merged with an absolute deadline, threaded into `pipeline.answer` |
| 6 | SDK has an explicit default timeout at `packages/sdk/src/client.ts:143` (M3 DoD b4, EST-12) | T0.3 | Default merged signal applied in `buildRequest`; caller signal still wins; streaming excluded |
| 7 | MCP does not leave calls unbounded (M3 DoD b4, EST-12) | T0.3 | MCP delegates every tool call to `RagClient`, so it inherits the SDK default; no MCP change needed for the timeout |
| 8 | Runtime metric per external dependency: breaker state, attempt count, latency (M3 DoD b5) | T1.2, T2.1, T2.2 | Bounded-cardinality recorder + span attributes + structured `retry:{attempt,max,waited}`; breaker transitions emitted through the same path; snapshot asserted non-zero in integration |
| 9 | Wiring triad — production caller, integration test with an injected failing provider, metrics observed (M3 DoD b6) | T2.2, T3.1, Final Phase | Composition-root wiring is the caller; `breaker-openai.test.ts` is the integration test with injected failure; recorder snapshot is the observed metric |
| 10 | Top Risk #1 — a mis-calibrated breaker opens under normal load; thresholds must come from measurement, not a guess | T1.2, T2.2, D4 | Metrics ship before any threshold exists; `minimumRps` volume floor; env-overridable values; kill switch; Q2 requires the shipped value to cite the observed rate |
| 11 | Top Risk #2 — disabling vendor retry loses provider-specific handling (e.g. OpenAI `Retry-After`) | D1, D5, T2.2, T3.1 | Vendor retry retained rather than zeroed; the uncapped-`Retry-After` weakness is bounded by the absolute deadline instead of re-implemented |
| 12 | Amendment 1 — `maxRetries: 0` is not a pure toggle; the mechanism must be chosen per call with losses declared | D5, T3.1 | Per-SDK audit checklist recorded per provider; divergent outcomes explicitly permitted and documented |
| 13 | Amendment 2 — `connector_sync` inherits pg-boss defaults (three back-to-back executions) | T0.1 | Explicit `SendOptions` at the sole unguarded enqueue site |
| 14 | Amendment 3 — connector retry is asymmetric (4 of 14 have retry, 10 have none) | **Deferred — D8** | Explicitly **not** covered: three distinct transport seams, no shared chokepoint, worker-not-request path. Routed to a follow-up; escalated to the human as Q1 |
| 15 | Amendment 4 — the EST-7 wording is wrong about `c.req.raw.signal` | T0.2 | Corrected with verified evidence: it **is** the right API (`@hono/node-server` builds the Request with it and aborts on client close), plus the lazy-creation trap that makes an eager read mandatory |
| 16 | Amendment 5 — thresholds have no prior art with a rationale; make them cheap to change and loud when wrong | D4, T1.2, T2.1 | Env-overridable values, volume floor, kill switch, and observability shipped before the threshold |
| 17 | Open ADR — how to probe in half-open when the probe costs money and is not idempotent | D3, T2.1 | Closed with verified library evidence: `cockatiel` bounds half-open admission by counting `inFlight`, default one probe; asserted by a concurrency test at both the adapter and end-to-end levels |
| 18 | Prior-art contradiction NOT to copy — non-retryable failures counted toward tripping, violating `error-handling.md §2` | D7, T1.1, T2.1 | One shared classifier feeds both retry and breaker; a dedicated test asserts 50 × 401 leaves the circuit closed |
| 19 | Parsimony — evaluate a maintained library against `deps-audit-golden-rule.md §6` before hand-rolling | T2.1, D3 | Both `opossum` and `cockatiel` downloaded and read; decision recorded with the rejection reason (type lag), overturning the blueprint's tentative "build" |
| 20 | Blueprint gap — breaker-key cardinality/eviction is unaddressed by every reference | D2, T2.1 | Bounded registry reusing the in-repo eviction discipline; negative-case test pins that an OPEN circuit is not evicted first |
| 21 | **EC-1** — the per-workspace breaker key is unreachable: the provider is built once at `app.ts:380` and `GenerateOptions` carries no tenant | T2.2, T3.1, D2 | Registry injected instead of a resolved breaker; optional `workspaceId` added to `GenerateOptions` and copied in `answer.ts`; key resolved per call; three RED tests pin it |
| 22 | **EC-2** — three tasks named `server.ts` as the composition root, which constructs no provider | T1.2, T2.2, T3.1 | All references corrected to `packages/api/src/server/app.ts`; the Baseline Context table gains the real root and the two contract files |
| 23 | **EC-3** — the classifier's "unknown → terminal" default silently disables both retry and the breaker for an unmatched vendor error shape | T1.1, T1.2 | `unclassified` outcome added to the recorder (not to the classifier's return type); nested-shape table test across all three vendor SDKs |
| 24 | **EC-4** — the kill switch was read once at construction, so the emergency lever needed a redeploy | T2.1 | Flag evaluated per `execute()` call; RED test flips it on a live registry |
| 25 | **EC-5..EC-8** — four SHOULD TEST gaps (eager-signal vs body parse; ingest permanence under `retryLimit: 0`; Tavily never-throws during the helper move; SSE sibling forced to change) | T0.2, T1.1, T3.1 | One RED test each, added to the respective TDD blocks |
| 26 | `/deps-audit` `FAIL_MEDIUM` — MODERATE advisories on two declared deps (`hono`, `@hono/node-server`) | Drawbacks rows, Q6, Global DoD | `hono` resolved by a lockfile-only patch bump; `@hono/node-server` escalated to the human as Q6, because the fix is a major bump that risks invalidating T0.2's verified evidence |

**Coverage: 26/26 gaps covered (100%)** — 24 resolved by tasks in this plan; rows 14 and 26 are resolved as
**explicit, reasoned escalations** (D8 / Q1 and Q6 respectively) rather than omissions, and both must be
answered by the human before implementation begins.

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Integration suites green — `pnpm -r test:integration`
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] Published-package dependency contract intact — `pnpm --filter @usetheo/rag test:deps` green (`cockatiel` never enters `packages/core`)
- [ ] File-size budget respected (per `architecture.md`); `worker.ts` and `connectors.ts` — already over budget before this plan — are not materially grown
- [ ] `CHANGELOG.md` updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved across public API — `@usetheo/rag` exports unchanged; `@usetheo/rag-sdk` gains only additive options, with the default-timeout behaviour change documented
- [ ] Plan-specific criteria:
  - [ ] Q1 (the D8 scope boundary) answered by the human **before** `/implement` starts
  - [ ] Q2 answered with observed data — the shipped threshold cites a per-provider error rate measured via T1.2
  - [ ] Q3 answered — the per-SDK audit findings are recorded, and `executeWithBackoff` is either deleted with its test or retained with a written reason
  - [ ] Q6 answered — `@hono/node-server` either bumped **with T0.2's Evidence block re-verified against the new source**, or allowlisted with a <= 90-day sunset + CHANGELOG entry
  - [ ] `hono` updated to >= 4.12.27 (lockfile-only; closes the three MODERATE advisories on a declared dep)
  - [ ] `expect(providerCall).not.toHaveBeenCalled()` asserted while the circuit is open (the Goal metric)
  - [ ] Exactly one `withTimeout` implementation exists in the repo
- [ ] **Runtime-metric proof** — the recorder snapshot shows `openai:rejected_by_breaker` non-zero in the integration workload; compiling and passing unit tests is NOT proof the wiring fires
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND the PR has been merged, move this plan to `knowledge-base/plans/completed/`. Never before the merge — the plan is the contract `/review` cites (`audit-trail-rotation.md`)

## Failure scenarios

Every dependency below is exercised through an **injected failing implementation**, never by calling a real
provider — the vendor SDKs are optional dependencies and the calls are metered.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI chat (`openai` SDK, HTTP) | Sustained 503 brownout | Injected provider throws `{status: 503}` past the threshold, fake timers | Circuit opens; subsequent calls rejected with a typed `BreakerOpenError` and `expect(providerCall).not.toHaveBeenCalled()`; recorder `openai:rejected_by_breaker` non-zero |
| OpenAI chat | 429 with `Retry-After` | Injected `{status: 429, headers: {'retry-after': '5'}}` | Classified `retryable`; vendor SDK owns the wait; the absolute deadline still bounds the total (D1) |
| OpenAI chat | Steady 401 (bad tenant credential) | Injected `{status: 401}` × 50 | Classified `terminal`; **never** retried; circuit stays **closed** (D7 — the corpus bug we refuse to inherit) |
| OpenAI chat | Connection reset mid-request | Injected `{code: 'ECONNRESET'}` | Classified `retryable`; counted toward the breaker; bounded by the declared attempt budget |
| OpenAI chat | Healthy-but-slow (exceeds deadline) | Injected provider never resolves; deadline 10ms | Request returns typed `deadline_exceeded`, not a 500; the abort **does not** count toward opening the circuit (self-inflicted-outage guard) |
| OpenAI chat | Provider recovers after cooldown | Failing provider swapped for a healthy one; timers advanced past cooldown | State → half-open; **exactly one** probe admitted under 3 concurrent calls; on success → closed |
| OpenAI chat | Provider still down at half-open | Probe rejects | State → open again; cooldown re-armed |
| Anthropic Messages (`@anthropic-ai/sdk`, HTTP) | Sustained 5xx | Injected failure past threshold | Independent circuit opens; the OpenAI circuit is unaffected (D2 isolation, asserted under concurrent mixed load) |
| Cohere embed (`cohere-ai`, HTTP) | Sustained 5xx | Injected failure past threshold | Independent circuit opens; batch caller receives a batch-level failure, never a silently short batch |
| OpenAI embeddings (`openai` SDK, HTTP) | Failure during a worker job | Injected failure under the worker's per-job `AbortController` (`worker.ts:216`) | Breaker composes with the existing job cancellation; a job-cancellation abort is **not** counted as a retryable failure |
| theo-rag API via `@usetheo/rag-sdk` (HTTP) | Server never responds | `fetch` stub that never resolves; default timeout | Request aborts at the default timeout; a caller-supplied `signal` still wins; each retry attempt gets a **fresh** timeout signal |
| theo-rag API via SDK (SSE stream) | Long healthy stream | `answers.stream(...)` held open past the default timeout | Stream is **not** truncated — the default per-request timeout must not apply to the streaming path (negative case) |
| pg-boss `connector_sync` (queue) | Handler throws; job retried | Spy on `queue.send`; inspect the declared `SendOptions` | Retries are spaced (`retryDelay > 0`, `retryBackoff: true`), never three back-to-back executions |
| Breaker's own internals (in-process state) | The policy itself throws | Inject a policy whose `execute` throws internally | Call proceeds (fail-open) **and** the recorder registers an error — never a silent degradation (`error-handling.md §5`) |
| Breaker registry (in-process cache) | Tenant churn exceeds the cap | Create keys past `MAX_BUCKETS` | Size stays bounded; an OPEN circuit is never evicted ahead of an idle CLOSED one |

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER all implementation phases. The plan is NOT done until this chain passes.

**Objective:** Validate that the resilience substrate works in a real workload — that the breaker actually
blocks calls, that the deadline actually cancels upstream work, and that the metrics actually move.

### Execution

```
pnpm -r test                      # unit + contract
pnpm -r typecheck                 # zero type errors
pnpm -r lint                      # zero lint warnings
pnpm --filter @usetheo/rag test:deps    # published-package dependency contract
pnpm -r test:integration          # integration, including the breaker + attempt-budget suites
```

Failure-scenario pass (the `## Failure scenarios` table is non-empty, so this is required):

```
pnpm --filter @usetheo/rag-api test:integration -- tests/integration/resilience
```

### Acceptance Criteria

- [ ] All test suites green — `pnpm -r test` and `pnpm -r test:integration` both exit 0 (unit + contract + integration)
- [ ] Coverage ≥ 90% on changed files; 100% on the classifier and the breaker state-transition paths (critical paths)
- [ ] Zero type errors — `pnpm -r typecheck` exits 0
- [ ] Zero lint warnings — `pnpm -r lint` exits 0
- [ ] `pnpm --filter @usetheo/rag test:deps` green — `cockatiel` is absent from the published `@usetheo/rag` manifest and from its shipped source
- [ ] **Runtime-metric proof** — recorder snapshot shows `openai:rejected_by_breaker` non-zero after the integration workload
- [ ] **Failure scenarios green** — every row of `## Failure scenarios` was exercised and the expected behavior observed
- [ ] The Goal metric passes: `test_breaker_opens_then_half_opens_then_closes_for_openai_llm`, including `expect(providerCall).not.toHaveBeenCalled()`

### If Validation Fails

1. Identify which failures are caused by this plan's changes vs pre-existing (`worker.ts` and `connectors.ts`
   file-size overages are pre-existing and do not block).
2. Fix all plan-caused failures before declaring the plan complete.
3. Re-run the validation chain to confirm fixes.
4. Pre-existing issues are logged but do NOT block plan completion (document them in the PR description).
