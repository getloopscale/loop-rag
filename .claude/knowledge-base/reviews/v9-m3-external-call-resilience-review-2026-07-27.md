# Review: v9-m3-external-call-resilience

**Date:** 2026-07-27
**Verdict:** NEEDS_FIXES
**Reviewers (spawned agents):** 7 (architecture, review-v9-m3-external-call-resilience-cross-validation, review-v9-m3-external-call-resilience-domain-api-design, review-v9-m3-external-call-resilience-domain-concurrency, review-v9-m3-external-call-resilience-domain-observability, review-v9-m3-external-call-resilience-tests, review-v9-m3-external-call-resilience-wiring)
**Total findings:** 44

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 1 |
| HIGH | 10 |
| MEDIUM | 17 |
| LOW | 13 |
| INFO | 3 |

## BLOCKER findings (1)

### F-dom-1: On the production API path the recorder emits NOTHING. All three declared channels are inert by construction: the counter has no production reader, the span goes to a NoopTracer, and the logger is never injected. This is the M1 NoopMeterProvider trap reproduced exactly one milestone after the blueprint documented it.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server.ts` line 172
- **Plan reference:** T1.2 / ADR D4 — 'in-process counter map + span attributes + one structured log line per call'
- **Domain anchor:** M3 DoD b5 — 'Sem observabilidade, a resiliência é invisível quando quebra'
- **Evidence:**

  `server.ts:172-177` is the ONLY production `createApp(...)` call site, and `opts` carries
  three keys — `logger` is never among them:
  
  ```ts
  const opts: { pool?: Pool; queue?: PgBoss; ephemeral: boolean } = {
    ephemeral: bootEnv.mode === 'ephemeral',
  };
  if (pool !== undefined) opts.pool = pool;
  if (queue !== undefined) opts.queue = queue;
  const app = createApp(opts);
  ```
  
  `app.ts:658-663` therefore builds the recorder with an EMPTY deps object — note the
  asymmetry against `app.ts:494`, which does apply a default in the same function:
  
  ```ts
  // app.ts:494  — middleware DOES default
  app.use('*', observability({ logger: options.logger ?? createJsonLogger(), tracer }));
  // app.ts:658-663 — recorder does NOT
  const externalCallRecorder = options.externalCallRecorder ?? createExternalCallRecorder({
    ...(options.tracer !== undefined ? { tracer: options.tracer } : {}),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),   // <-- never spreads in prod
  });
  ```
  
  Channel by channel, in production:
  1. LOG — `external-call-metrics.ts:104` `const logger = deps.logger;` → `undefined`;
     `:129` `logger?.info(...)` → no-op. The only channel that leaves the process is dead.
  2. SPAN — no OTel SDK exists anywhere in the repo. `packages/api/package.json:32` declares
     `@opentelemetry/api` only; a repo-wide grep for `sdk-node|sdk-trace|NodeSDK|OTEL_EXPORTER`
     returns nothing. `external-call-metrics.ts:103` `trace.getTracer(...)` → NoopTracer →
     `setAttribute` discarded. `observability.ts:9` already concedes this: "without a
     registered OTel SDK it is a no-op tracer (zero cost)".
  3. COUNTER — `snapshot()` has no non-test consumer. Grep for `snapshot()` outside tests
     returns only its own declaration/definition in `external-call-metrics.ts`. There is no
     `/metrics` route; `registerHealthzRoute` / `registerReadyzRoute` (app.ts:58) do not
     expose it. Its sole reader is `tests/integration/resilience/breaker-openai.test.ts:210`.
  
  The irony: the WORKER path — the one this span "fixed" in `7e5a4a6c` — is the only one that
  actually emits, because `worker.ts:834` passes a real logger. The path documented as
  "already wired" is the dead one.

- **Recommended action:** One line. In `app.ts:658-663` default the recorder's logger the same way the middleware does: `logger: options.logger ?? createJsonLogger()`. Add a regression test asserting that `createApp({})` produces a recorder whose `record()` writes to stdout — the assertion the current suite has no equivalent of, because every recorder test injects its own logger.


## HIGH findings (10)

### F-xval-2: The milestone's central proof obligation is carried by a non-deterministic test. In ISOLATION, on the official config, breaker-openai.test.ts failed 5 of 14 runs (~36%). Root cause is a PRE-EXISTING shared-harness race, NOT introduced by M3 — but it is undeclared, and the summary presents the Goal metric as "re-run by the orchestrator: 4 passed" without noting it is intermittent.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `packages/api/tests/integration/resilience/breaker-openai.test.ts`
- **Plan reference:** Goal metric + Global DoD 'Runtime-metric proof'; Coverage Matrix rows 2 and 9; testing.md §3 (a flaky test is a bug)
- **Evidence:**

  Isolated runs, `--config vitest.integration.config.ts` (fileParallelism: false):
    breaker-openai.test.ts        14 runs -> 5 failed (4 passed / 3 failed+1 passed / 4 failed mix)
    answers-pg.integration.test.ts 6 runs -> 2 failed   (PRE-M3 file, added 2026-06-07)
  Full official lane `pnpm --filter looprag-api test:integration`:
    12 files failed | 23 tests failed of 161, plus "Worker exited unexpectedly".
    Pre-M3 files fall too: documents-pg, elements-ingest, worker-pipeline.
    documents-pg passes 11/11 ALONE -> contention signature, not a logic defect.
  Failure signature (SQLSTATE 23503), identical to the previously-filed issue #105:
    insert or update on "documents" violates FK "documents_collection_id_collections_id_fk"
    Key (collection_id)=(col_...) is not present in table "collections".
    at seedRetrievalCorpus tests/integration/_helpers/seed-corpus.ts:101
  One variant surfaces as `AssertionError: expected 404 to be 200` (same cause — seeded collection
  wiped, route 404s).
  ATTRIBUTION (checked, not assumed): seed-corpus.ts is pre-existing and was NOT touched in the span
  (`git diff --name-only 88a3edea~1..HEAD -- packages/api/tests/integration/_helpers/` is empty), and
  a pre-M3 consumer of the same harness flakes at the same ~33% rate. M3 reused the established
  pattern; it did not introduce the race.
  Why the existing hardening misses it: packages/api/tests/integration/_helpers/db.ts:62-78 retries
  the TRUNCATE on transient lock codes, which protects TRUNCATE from FAILING — it does not stop a
  TRUNCATE from SUCCEEDING and wiping a collection a seed is mid-way through using.
  WHEN IT PASSES, THE ASSERTIONS ARE SUBSTANTIVE AND DO PASS: 9 of 14 isolated runs were 4/4 green,
  including `expect(vendor.calls())` unchanged while open, exactly-one half-open probe, per-tenant
  isolation, and the recorder showing openai:rejected_by_breaker.

- **Recommended action:** Do NOT block M3 on this — the root cause is pre-existing infrastructure and the plan's own "If Validation Fails" section says pre-existing issues are logged, not blocking. Two actions: (1) add the api-lane flake to the summary's declared gap (6), which currently scopes it to the core lane only; (2) fix the harness via issue #105 — ALREADY REOPENED BY THIS REVIEW with full repro and evidence (getloopscale/loop-rag#105, comment 5097204515). The closing comment on #105 explicitly invited reopening "com evidência de flake se algum resíduo aparecer" and asserted both "individually all pass" and "official lane green repeatedly"; this evidence contradicts both, in packages/api.

### F-dom-1: POST /v1/retrievals can now return 429 `provider_circuit_open`, but its OpenAPI response map declares only 400/404/422/503. The new shed response is undiscoverable on this route — the same defect class M2 spent a milestone removing, reintroduced on the sibling endpoint.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 130
- **Plan reference:** T3.1 — breaker on the remaining three providers (embeddings included)
- **Domain anchor:** cycle-review.md § Purpose (a response a client can receive but cannot discover in the spec); ADR 0004 openapi-public register-only — the route defs ARE the spec.
- **Evidence:**

  The reachability chain is unambiguous:
    app.ts:388-391      selectEmbedder({ ..., breakers })   ← embedder is guarded
    embedder-selection.ts:60-68                              → createOpenAIEmbedder({breakers})
    openai-embedder.ts:241                                   → guarded = breakers.for('openai-embeddings', UNKNOWN_WORKSPACE)
    openai-embedder.ts:270                                   → guarded.execute(...)  throws BreakerOpenError
    (no wrapping catch in embedBatch — BreakerOpenError propagates raw)
    vector-retriever.ts:116  const vec = await embedder.embed(params.query);  ← unwrapped
    retrievals.ts:294        const mapped = mapDomainErrorToResponse(c, err);
    helpers.ts:129-139       BreakerOpenError → 429 provider_circuit_open + Retry-After: 30
  
  But the declared contract stops at 503:
  ```ts
  // retrievals.ts:125-131
  responses: {
    200: {...}, 400: {...}, 404: {...}, 422: {...},
    503: { description: 'Embedder / retrieval infra unavailable', ... },
  },
  ```
  Contrast `/v1/answers`, which DID get the new codes documented (answers.ts:171-175).
  The plan never mentions the HTTP surface for `/v1/retrievals` (grep for
  'OpenAPI'/'/v1/retrievals' in the plan returns nothing) — this is a plan gap that
  propagated, not only an implementation slip.

- **Recommended action:** Add `429` to `retrievalsRouteDefs` responses with the same description shape used at answers.ts:173, adjusted to name the EMBEDDINGS circuit. Preferably extract the shared 429 response object so the two routes cannot drift.

### F-dom-2: The SAME failure — the embeddings circuit is open — produces a DIFFERENT status depending on the caller's `strategy`. `vector` yields 429 `provider_circuit_open` (retry later); `hybrid` yields 422 `retrieval_failed`, which tells the client its request was invalid. A well-behaved client will never retry a 422, so a transient server-side shed is reported as a permanent client error.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/core/src/domain/retrievers/hybrid-retriever.ts` line 46
- **Plan reference:** T3.1 — embeddings behind a circuit; T2.2 ADR D3 — a shed is 4xx-with-backoff, not a failure
- **Domain anchor:** rules/error-handling.md § 2 (errors are explicit and typed; distinguish failure classes, never mask) + § 5 anti-pattern "treating every error the same".
- **Evidence:**

  ```ts
  // hybrid-retriever.ts:41-50 — blanket wrap of ANY error from the vector leg
  try {
    [vectorResults, keywordResults] = await Promise.all([
      vectorRetriever.retrieve(vectorParams),
      keywordRetriever.retrieve(keywordParams).catch(() => []),
    ]);
  } catch (err) {
    throw new RetrieverError('hybrid retrieval failed', err, { query: params.query });
  }
  ```
  `BreakerOpenError` is swallowed into `RetrieverError('hybrid retrieval failed')`.
  Then:
  ```ts
  // handler-errors.ts:42-48
  export function isInfraRetrieverError(err: RetrieverError): boolean {
    const m = err.message;
    return m.includes('dimensions do not match') || m.includes('ScoredChunkSchema validation');
  }
  ```
  'hybrid retrieval failed' matches neither → helpers.ts:153
  `return c.json({ error: 'retrieval_failed', ... }, 422);`
  
  Affects BOTH `POST /v1/retrievals` (retrievals.ts:294) and `POST /v1/answers`
  (answers.ts:482) whenever `strategy: 'hybrid'`. Note the wrap also downgrades a
  genuine Postgres/infra failure on the hybrid path to 422 — pre-existing, but the
  breaker makes it newly load-bearing.

- **Recommended action:** Re-throw `BreakerOpenError` unwrapped from hybrid-retriever.ts:46 — exactly the discipline already applied at cohere-embedder.ts:135 and openai-llm-provider.ts:145 (`if (e instanceof BreakerOpenError) throw e;`). One line, and it makes the status strategy-independent.

### F-conc-1: `minimumRps` is a CALL-COUNT floor, not a RATE floor, and failure state never ages out by elapsed time. The milestone's headline mitigation for Top Risk #1 does not hold on a low-traffic provider: 30 failures spaced an HOUR apart still open the circuit.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/breaker-registry.ts` line 101
- **Plan reference:** Top Risk #1 mitigation — 'a breaker that opens too eagerly CAUSES the outage it exists to prevent'; ADR D4 (thresholds are starting points)
- **Domain anchor:** cockatiel@4.0.0 dist/breaker/SamplingBreaker.js:96-120 (window rotation)
- **Evidence:**

  The registry documents the guard as a RATE floor:
  
    breaker-registry.ts:101-103
      /** Below ~1 call/s the ratio is statistically meaningless; 3 failures out of 3 is a
       *  100% failure ratio and would otherwise open the circuit. */
      minimumRps: 1,
  
    breaker-registry.ts:67-69
      "The effective floor is `samplingDurationMs * minimumRps / 1000` calls in the window."
  
  The arithmetic (30 calls) is right. "in the window" is WRONG. `SamplingBreaker.push()`
  rotates the window ring only when a CALL arrives:
  
    SamplingBreaker.js:104-110
      push(success) {
        const now = Date.now();
        let window = this.windows[this.currentWindow];
        if (now - window.startedAt >= this.windowSize) { window = this.rotateWindow(now); }
  
  With no calls there is no rotation, therefore no aging. `rotateWindow` (`:96-103`)
  subtracts only the single slot being recycled. So `currentFailures` is "the last 30
  calls", regardless of how much wall-clock time they span.
  
  Empirically confirmed against the REAL `createBreakerRegistry` with worker.ts's exact
  config (`createBreakerRegistry({recorder})` — no threshold/minimumRps override):
  
    test 1: 30 consecutive 503s -> opened after exactly 30. (matches the documented count)
    test 2: 30 failures with `advanceTimersByTime(3_600_000)` BETWEEN each
            (~0.0003 rps, three orders of magnitude below the "1 rps" floor)
            -> circuit OPENED after 30. PASSED.
    test 3: 29 failures, then 10 minutes idle (20x the 30s sampling window), then ONE
            more failure -> circuit OPENED. Stale failures from 10 minutes ago were
            still counted. PASSED.
  
  This is how I found it: I hypothesised the opposite (that a sub-floor trickle could
  never open) and wrote a test asserting `state === 'closed'`. The test FAILED, which is
  what exposed the real semantics.

- **Recommended action:** Correct the two comments to say "the last N calls, with NO time-based expiry" — the current text asserts a safety property the library does not provide, which is the Rule 3 concern. Then decide the real policy: if time-bounded shedding is wanted, the breaker needs a periodic tick (or a `ConsecutiveBreaker` with an explicit reset), since `SamplingBreaker` cannot age out an idle window. Add a regression test pinning the count-not-rate semantics so a cockatiel upgrade that changes it is caught.

### F-conc-2: A half-open probe that HANGS parks every subsequent caller indefinitely, and a parked caller's own AbortSignal does NOT free it. There is no deadline on the park and no deadline on half-open. The ingest worker path has no outer race to compensate, so this is an unbounded stall there. No test covers a hanging probe.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 123
- **Plan reference:** T2.1/T3.1 — bounded half-open admission; T0.2 ADR D1 (absolute deadline as a ceiling, because 'a deadline that only cancels cooperatively is not a ceiling')
- **Domain anchor:** cockatiel@4.0.0 dist/CircuitBreakerPolicy.js:194 — `await state.decision.promise`
- **Evidence:**

  The park is not signal-aware. `CircuitBreakerPolicy.js:193-199`:
  
    if (state.successes + state.failures + state.inFlight >= this.halfOpenSampling.calls) {
        await state.decision.promise;                       // <-- no Promise.race(signal)
        if (this.state === CircuitState.Closed && signal.aborted) {
            throw new TaskCancelledError();
        }
        return this.execute(fn, signal);
    }
  
  The signal is consulted only AFTER the deferred resolves, and only in the Closed branch.
  The deferred is resolved exclusively by `open()` (`:286-288`) or `close()` (`:297`),
  both of which are driven by the probe settling. A probe that never settles therefore
  parks its followers forever and pins the circuit in HalfOpen permanently.
  
  Empirically confirmed (real cockatiel, harness): tripped the circuit, admitted a probe
  returning `new Promise(() => {})` (never settles), then issued a caller with its own
  AbortController. After `ac.abort()` + 100ms the caller had NOT settled; racing it
  against a further 150ms timeout returned `STILL_PARKED`, and `p.state` was still
  `HalfOpen`. The caller's cancellation was fully defeated by the park.
  
  Blast radius is ASYMMETRIC across the two guarded paths:
  
  (a) POST /v1/answers — PROTECTED. `answers.ts:395-414` wraps the pipeline in
      `Promise.race([pipeline.answer(...), deadline.expired])`, so the HTTP caller is
      released at the deadline regardless of the park. Residue is a leaked suspended
      continuation + its closure, retained until the probe settles. This is exactly the
      "a deadline that only cancels cooperatively is not a ceiling" reasoning in
      `request-deadline.ts:66-69` paying off — the race is load-bearing here, not
      decorative.
  
  (b) INGEST WORKER (T3.1) — NOT PROTECTED. Three independent bounds are all absent:
      - no deadline race: `worker-stage-executor.ts:226` is a bare
        `await embedStage(...)`, and `openai-embedder.ts:296` passes only
        `callOpts?.signal` into `guarded.execute`.
      - no job-level expiry: `INGEST_SEND_OPTIONS` is `{retryLimit: 0}` only
        (`queue.ts:67-69`); `expireInSeconds` is deliberately unset (documented as
        ROADMAP-v9 M6's scope at `queue.ts:122-124`) — correct as an ownership call,
        but it means nothing reaps a wedged ingest job.
      - no client timeout at the composition root: `grep timeout` over
        `server/providers/*.ts` and `server/app.ts` returns nothing, so
        `clientOptions.timeout` is never set and the only bound is the vendor default
        `OpenAI.DEFAULT_TIMEOUT = 600000` (`openai@6.42.0 client.js:695`) — which the
        SDK's own docs warn is itself retried: "request timeouts are retried by default,
        so in a worst-case scenario you may wait much longer than this timeout"
        (`client.d.ts:81-82`).
      The per-job cancel AbortController (`worker.ts:216`, threaded at `:296`) is the
      documented way to cancel a document mid-flight — and it is silently inert while a
      job is parked.
  
  Test coverage: `breaker-registry.test.ts:113` covers probe-SUCCEEDS and `:151` covers
  probe-FAILS. Neither covers probe-HANGS. `grep -rn "hang"` across the new resilience
  suites returns only `breaker-openai.test.ts:68`, which is about the test's own timeout.

- **Recommended action:** Bound the probe inside the adapter — wrap the guarded fn in the already-promoted `withTimeout` (`with-timeout.ts`) at `cockatiel-breaker.ts:123` so no probe can pin half-open indefinitely, which fixes every parked caller at once and needs no cockatiel change. Cheapest complementary hardening: set `clientOptions.timeout` where the embedder/LLM clients are constructed so the vendor default is not the only ceiling. Add the missing probe-hangs test.

### F-dom-2: The breaker-state dimension is not met. Exactly ONE of four available state hooks is wired, recovery is never emitted, and the one transition that IS emitted collides with a different event under the same label — so breaker state cannot be reconstructed even from a perfect log stream.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 110
- **Plan reference:** T1.2 Downstream — 'T2.1 emits breaker state transitions through this same recorder'
- **Domain anchor:** DoD b5 — 'estado do breaker'
- **Evidence:**

  ```ts
  // cockatiel-breaker.ts:108-110
  // State transitions are REPORTED. No reference in the corpus emits one, so an operator
  // there cannot answer "when did the breaker for provider X open?" at all.
  policy.onBreak(() => report('rejected_by_breaker', 0));
  ```
  
  Three defects in those three lines:
  
  (a) `cockatiel` exposes four hooks — verified in
  `packages/api/node_modules/cockatiel/dist/CircuitBreakerPolicy.d.ts`:
  `onBreak` (:87), `onReset` (:93), `onHalfOpen` (:98), `onStateChange` (:102).
  Only `onBreak` is hooked. **There is no close signal and no half-open signal.** An operator
  sees the circuit open and never learns it recovered — which is strictly worse than silence,
  because the last event on record says "open" forever.
  
  (b) The open TRANSITION is reported under `rejected_by_breaker` — the same label a genuinely
  shed call uses at `:128`. So `openai:rejected_by_breaker = 17` may be 1 transition + 16
  sheds, or 17 sheds; the counter cannot separate "the circuit opened" from "a call was
  dropped". The comment's own claim ("when did the breaker open?") is not answerable from the
  signal it emits.
  
  (c) The current-state gauge exists but is unreadable. `cockatiel-breaker.ts:113` exposes
  `get state(): BreakerState`, and the plan's Drawbacks (`plan.md:492`) explicitly relies on
  "the per-replica state gauge from T1.2" to detect replica divergence. Its only production
  reader is `breaker-registry.ts:158`, internal to eviction. Nothing surfaces it. A monotone
  counter cannot answer a point-in-time state question — that is what a gauge is for, and the
  gauge is present but unwired.

- **Recommended action:** Hook `policy.onStateChange` and emit the transition on a distinct channel from call outcomes (a `breaker_state_change` log event carrying `{provider, from, to}`), leaving `rejected_by_breaker` to mean only "a call was shed". Expose registry state on the existing healthz surface (or an admin route) so the gauge the plan's own risk register depends on is actually readable.

### F-dom-3: The attempt-count dimension is a hardcoded constant at every production call site. The `retry:{attempt,max,waited}` field the plan singles out as the one instrumentation worth copying verbatim from the prior art always emits `{attempt: 0, max: 1, waited: undefined}`.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server/handlers/answers.ts` line 493
- **Plan reference:** T1.2 Deep Dives — 'The one field to copy verbatim': retry:{attempt,max,waited}
- **Domain anchor:** DoD b5 — 'contagem de tentativas'
- **Evidence:**

  All three production `record()` call sites — there are exactly three, enumerated by grep:
  
  ```
  cockatiel-breaker.ts:99-105   attempt: 0, max: 1
  cockatiel-breaker.ts:168      attempt: 0, max: 1, latencyMs: 0
  answers.ts:490-497            attempt: 0, max: 1
  ```
  
  This is not an oversight that a later call site fixes — it is now structural. ADR D5
  (`openai-llm-provider.ts:188-196`) REMOVED the in-repo `executeWithBackoff` and delegated
  retry to the vendor SDKs, whose internal attempts never surface to a recorder:
  
  ```
  | axis             | openai@6.42.0 | anthropic@0.105.0 | cohere-ai@8.0.0 |
  | default attempts | 3             | 3                 | 3               |
  ```
  (implementation summary § "Corrections to the plan's premises")
  
  So the system performs up to 3 upstream attempts per logical call and reports `attempt: 0,
  max: 1` for all of them. The plan's stated value of the field — "the exact key names are the
  contract a dashboard binds to" (`external-call-metrics.ts:134-136`) — yields a dashboard
  panel that is a flat line by construction.

- **Recommended action:** Either (a) populate `attempt`/`max` from the vendor SDK's retry telemetry, or (b) amend the DoD bullet honestly — record that after D5 the attempt count is owned by the vendor SDK and is out of this milestone's reach — and drop the constant field rather than shipping a contract that is always the same value.

### F-tests-1: The three NEW resilience integration files are mutually non-independent. Running the directory `tests/integration/resilience/` on its own — the natural workflow for anyone iterating on or re-verifying this milestone — fails 6 of 9 runs, with a DIFFERENT set of failures each time. The milestone's own Goal-metric test is repeatedly among them.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/api/tests/integration/resilience/` line attempt-budget.test.ts:211 (probable mechanism)
- **Plan reference:** T2.2 / T3.2 — the Goal metric and the attempt budget
- **Evidence:**

  All runs use the project's own config (`--config vitest.integration.config.ts`,
  fileParallelism: false) on a restored, unmutated tree.
  
  Directory subset (3 files, 11 tests) — 9 runs total:
    batch A (5 runs): 11 passed / 11 passed / 7-failed / 3-failed / 8-failed
    batch B (4 runs): 4-failed / 3-failed / 3-failed / 11 passed
    => 6 of 9 runs RED (~67%)
  
  Failure set is non-deterministic across runs, e.g.
    run: FAIL breaker-openai > test_breaker_opens_then_half_opens_then_closes_for_openai_llm
         FAIL breaker-openai > a shed request costs ZERO upstream calls...
         FAIL breaker-openai > the breaker is keyed per tenant...
         FAIL breaker-openai > the app wires ITS OWN registry...
    run: FAIL attempt-budget > test_answers_request_makes_at_most_the_declared_upstream_attempts
         FAIL attempt-budget > test_breaker_rejection_makes_zero_upstream_attempts
         FAIL attempt-budget > test_deadline_truncated_sequence_is_a_prefix_of_the_budget
  
  Underlying error (representative):
    Error: seed-corpus partial failure at index 0/4 ...
    insert or update on table "documents" violates foreign key constraint
    "documents_collection_id_collections_id_fk"
    detail: 'Key (collection_id)=(col_...) is not present in table "collections".'
  i.e. a collection inserted by one file is TRUNCATEd out from under it.
  
  CONTROLS that isolate it (all on the same restored tree, same config):
    - breaker-openai.test.ts ALONE, 3 runs -> 4 passed, 4 passed, 4 passed (3/3 green)
    - FULL api integration lane (42 files, 174 tests) -> 173 passed / 1 failed, and the
      single failure is gmail-connector-isolation (PRE-EXISTING, not in span).
    So: green alone, green in the full lane, red ~67% of the time as a 3-file subset.
  
  MECHANISM (evidence, not assertion): the harness logged live connection count to
  `therag` immediately before each run. A settled database is 1 (the psql probe itself).
  Observed before successive runs: 1, 1, 4, 2, 1 ... and 1, 6, 1. Runs are LEAKING pg
  connections, i.e. the vitest fork does not exit cleanly and its pool outlives the file.
  The strongest candidate is attempt-budget.test.ts:211, which hands the provider a
  promise that NEVER resolves (`return new Promise(() => undefined)`); the request is
  ended by the 50 ms deadline but the underlying call and its pool dangle, so a dead
  file's `truncateAll`/queries can still race the next file's seed.
  I am stating the mechanism as the best-supported hypothesis; the FLAKE ITSELF is
  measured and reproducible, and that part is not a hypothesis.

- **Recommended action:** Make the never-resolving double resolvable — give attempt-budget.test.ts:211 an abortable promise that rejects on the injected signal instead of `new Promise(() => undefined)`, and assert the pool is drained in `afterAll`. Then re-run the directory 10× and require 10/10 before accepting. If the leak persists, scope the truncate: the three resilience files use distinct fixed ids (col_ec6, budget-shed, budget-deadline, budget-concurrent) and do not need a global `TRUNCATE collections CASCADE`.

### F-wire-1: Three production LLM call sites on the SAME guarded provider omit `workspaceId`, so they resolve the shared `openai:__unknown__` circuit while the main completion in the same request resolves `openai:<tenant>`. ADR D2's per-tenant isolation does not hold for self_check / corrective / query-rewrite traffic.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/core/src/domain/graders/llm-grader.ts` line 65
- **Plan reference:** T2.2 EC-1 / ADR D2 — per-(provider, workspaceId) circuit
- **Evidence:**

  Tenanted (correct):
    packages/core/src/domain/pipeline/answer.ts:58  — `if (opts.workspaceId !== undefined) generateOpts.workspaceId = opts.workspaceId;`
    packages/core/src/domain/pipeline/answer.ts:60  — main completion, uses generateOpts
    packages/core/src/domain/pipeline/answer.ts:83  — regen, uses generateOpts
  
  UNtenanted (defect) — all three pass a bare `{ signal }`:
    packages/core/src/domain/graders/llm-grader.ts:63-66
        await llmProvider.generate(messages, opts.signal !== undefined ? { signal: opts.signal } : {})
    packages/core/src/domain/graders/llm-grader.ts:89-92   (same shape)
    packages/core/src/domain/query-rewriter/llm-query-rewriter.ts:25-28 (same shape)
  
  All three share the instance built at packages/api/src/server/app.ts:413 and handed to
  selectGrader (app.ts:417) and selectQueryRewriter (app.ts:420), so they hit the same
  registry with a different key. Reachable in production from POST /v1/answers via
  `self_check` / `corrective` (packages/api/src/server/handlers/answers.ts:411-412 →
  packages/core/src/domain/pipeline/answer.ts:71).
  
  Consequences:
    1. Cross-tenant contamination — every tenant's grader/rewriter failures accumulate in
       ONE circuit. A single noisy tenant opens `openai:__unknown__` and denies grading and
       query-rewriting to EVERY tenant. That is verbatim the counter-example the registry
       docstring rejects (breaker-registry.ts:6-11: "A global circuit would let one noisy
       tenant deny service to every other").
    2. Split-brain shedding — a tenant whose own circuit is open still burns paid grader
       calls on the shared circuit, and vice versa.
    3. It contradicts an explicit claim. The implementation summary's declared gap #3 says
       "Embedder circuits are per-provider, not per-workspace... Chat *does* key per tenant."
       Chat keys per tenant only for the main completion. CHANGELOG likewise asserts
       "Cada workspace tem seu próprio circuito".
  This is an UNDECLARED gap, not one of the seven the summary carried into review.

- **Recommended action:** Thread the tenant into both sub-paths: add `workspaceId?: string` to `GradeOptions` and `RewriteOptions`, populate `gradeOpts` at answer.ts:72 from `opts.workspaceId` (the value is already in scope there), and forward it in llm-grader.ts:65/91 and llm-query-rewriter.ts:27. Add a regression test asserting that one `/v1/answers` request with `self_check: true` produces exactly ONE registry key, `['openai', <tenant>]` — the spy-registry pattern already at breaker-openai.test.ts:271-296 makes this cheap. If the shared bucket is instead intended for these calls, say so in an ADR and correct the "chat does key per tenant" claim in the summary and CHANGELOG.

### F-wire-2: Commit 7e5a4a6c fixed pillar (c) on the worker path (registry built with NO recorder → ingest circuit opening silently) but shipped NO test. `git show --stat 7e5a4a6c` = 1 file changed, worker.ts only. Nothing in the suite would notice the same regression again.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/api/src/worker.ts` line 832
- **Plan reference:** Global DoD — Runtime-metric proof (per-dependency metric); cycle-implement.md § Wiring triad pillar (c)
- **Evidence:**

  The fix, unprotected:
    packages/api/src/worker.ts:832-836
        const sharedBreakerRegistry = createBreakerRegistry({
          recorder: createExternalCallRecorder({ logger: {...} }),
        });
    git show --stat 7e5a4a6c → "packages/api/src/worker.ts | 13 ++++++++++++-  1 file changed"
  
  Why no existing test covers it:
    - packages/api/tests/integration/resilience/embedder-breaker-ingest.test.ts:38-53 injects
      `alwaysOpenRegistry()`, a hand-built stub with NO recorder, and calls
      `buildDefaultStageExecutor` directly (:74) — bypassing bootWorker entirely. It proves
      the executor→embedder link, never the bootWorker→executor link.
    - packages/api/src/worker-boot.test.ts mocks `loadModules` (:60, :107, :149, :323) and
      makes no assertion about the registry or the recorder. The registry is built behind a
      dynamic `await import('./server/resilience/breaker-registry.js')` (worker.ts:825) that
      is NOT injectable through `loadModules`, so it cannot be observed by these tests.
  
  By contrast the API path IS observed: breaker-openai.test.ts:210 asserts the counter moved.
  The asymmetry is the finding — the path that was actually broken is the one left unasserted.
  
  I verified the wiring by trace and it is CORRECT today: registry → createCockatielBreaker
  (breaker-registry.ts:181-196, recorder forwarded twice) → shed report at
  cockatiel-breaker.ts:128 → external-call-metrics.ts:129-140 structured `external_call` log.
  The bare method references `{ info: logger.info, ... }` are safe: worker.ts:782-785 builds
  the logger from arrow closures, no `this` binding.

- **Recommended action:** Add one test that boots the worker (or extracts the registry construction into an injectable seam) and asserts the registry passed to `buildDefaultStageExecutor` carries a recorder whose `snapshot()` moves on a shed. The cheapest shape: make the `createBreakerRegistry` / `createExternalCallRecorder` pair reachable through `BootWorkerDeps.loadModules` like the other modules already are, then spy on it.


## MEDIUM findings (17)

### F-xval-1: Declared gap (8) understates app.ts growth by ~3x. The summary reports "app.ts 732->751 (+19, ~14 comments)". The pre-milestone baseline is 688, not 732.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `.claude/knowledge-base/implementations/v9-m3-external-call-resilience-implementation.md:158`
- **Plan reference:** Global DoD — 'File-size budget respected; worker.ts and connectors.ts — already over budget before this plan — are not materially grown'; plan Baseline Context line 98 records app.ts at 688 LoC
- **Evidence:**

  git show 88a3edea~1:packages/api/src/server/app.ts | wc -l  -> 688
  wc -l packages/api/src/server/app.ts                        -> 751
  git diff --numstat 88a3edea~1..HEAD -- .../app.ts           -> 71 added, 8 removed  (net +63)
  Per-commit trace: 88a3edea~1=688, 1458a5b7=732, 8fa02af4=748, d4ef7874=751.
  "732" is the state AFTER T1.2 (1458a5b7), i.e. a mid-milestone snapshot, so the +19 figure omits
  the 44 lines T0.2 and T1.2 already added.
  The plan's own Baseline Context (line 98) independently records app.ts at 688 LoC.
  worker.ts is correct: 1074 -> 1091 (+17) matches exactly.

- **Recommended action:** Correct gap (8) to "app.ts 688->751 (+63)". No code change required — app.ts was already over the 500-line budget before this milestone and the plan explicitly logs that overage as pre-existing and non-blocking. The issue is the accuracy of the declared-gap record that /review and /release cite, not the growth itself.

### F-xval-3: This Acceptance Criterion is NOT satisfied, and cannot be: no per-provider error rate is cited beside the shipped threshold because no production traffic has been observed. The implementation resolved the contradiction honestly rather than fabricating a number.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `packages/api/src/server/resilience/breaker-registry.ts:96-106`
- **Plan reference:** T2.2 Acceptance Criteria (plan line 1731) and Global DoD (plan line 2084) — 'the shipped threshold cites the error rate observed via T1.2 ... the value carries a comment naming the measured per-provider rate (Q2 answered with data, not a guess)'
- **Evidence:**

  breaker-registry.ts:89-94 — "So these are STARTING POINTS ... T1.2's recorder is already measuring
  the real per-provider error rate that T2.2 must cite when it ships the value it actually runs with
  (plan Q2). A number presented here as 'measured' would be a Rule 3 violation — no production traffic
  has been observed yet."
  The plan created a contradiction it could not resolve: D4/Q2 require measurement BEFORE calibration,
  but the only source of that measurement is production traffic, which exists only AFTER merge. So the
  AC is unsatisfiable pre-merge by construction.
  Distinction that matters for the verdict: the ROADMAP M3 DoD bullet b1 requires thresholds
  "declarados" (DECLARED) — env-overridable, documented, validated at boot — which IS satisfied. It
  does not require them calibrated. The unmet criterion is the plan's own stricter one.

- **Recommended action:** Accept as declared (summary gap 1 states it accurately). Fabricating a rate to tick the AC would be the Rule 3 violation the code names. Recommend a follow-up task in the next milestone to revisit LOOPKNOWLEDGE_BREAKER_THRESHOLD against T1.2's recorder output after the first production window, and to fix the plan template so an AC that requires post-merge data is not written as a pre-merge gate.

### F-dom-3: `Retry-After: 30` is a hardcoded literal while the cooldown it is supposed to describe (`halfOpenAfterMs`) is env-overridable. A deployment that sets `LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS=300000` still tells every shed client to come back in 30s — and each of those obedient retries is shed again for another 4.5 minutes. The header then amplifies exactly the load the breaker exists to shed.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/api/src/server/handlers/_internal/helpers.ts` line 137
- **Plan reference:** T2.1 ADR D4 — every breaker threshold is env-overridable, not a redeploy
- **Domain anchor:** rules/error-handling.md § 2 (fail clear — the message must be true); Unbreakable Rule 3 (honestidade extrema).
- **Evidence:**

  ```ts
  // helpers.ts:129-139
  if (err instanceof BreakerOpenError) {
    return c.json({ error: 'provider_circuit_open', detail: err.message,
                    provider: err.provider, state: err.state },
                  { status: 429, headers: { 'Retry-After': '30' } });   // ← literal
  }
  ```
  vs the configurable cooldown:
  ```ts
  // breaker-registry.ts:132-133
  const halfOpenAfterMs =
    config.halfOpenAfterMs ?? envInt('LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS', DEFAULTS.halfOpenAfterMs);
  ```
  The literal happens to equal today's default (`DEFAULTS.halfOpenAfterMs = 30_000`,
  breaker-registry.ts:104) — so the header is true only for an untuned deployment.
  `BreakerOpenError` (core/src/domain/resilience/circuit-breaker.ts) carries `provider`
  and `state` but NO timing field, so the boundary has nothing to derive the header
  from even if it wanted to.

- **Recommended action:** Add a `retryAfterMs` (or `openUntil`) readonly field to `BreakerOpenError`, populated by the cockatiel adapter from the same `halfOpenAfterMs` the registry was configured with, and render the header as `String(Math.ceil(err.retryAfterMs / 1000))`. Until then, at minimum document in the answers.ts:173 OpenAPI description that the value is the default cooldown and is not tracked when `LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS` is tuned.

### F-dom-4: The EC-11 asymmetry reappears in a milder form for `provider_circuit_open`. HTTP callers get `{error, detail, provider, state}` + `Retry-After`; an MCP agent gets the string "ask failed: API returned HTTP 429." — no error code, no provider, no state, no backoff hint. An MCP agent cannot distinguish "the LLM circuit is open, back off 30s" from an edge/gateway rate limit, and will typically retry immediately.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/mcp/src/tools.ts` line 75
- **Plan reference:** T2.2 — the shed response names provider + state so the caller can act
- **Domain anchor:** Prior review finding EC-11 (MCP client got a generic error while HTTP got a good one); rules/error-handling.md § 2 (distinguish failure classes at every surface).
- **Evidence:**

  ```ts
  // tools.ts:70-82 — safeMessage
  if (err instanceof RagAPIError) {
    return `${toolName} failed: API returned HTTP ${err.status}.`;
  }
  ```
  The SDK does carry the payload — `errorFromResponse` maps 429 → `RateLimitError`
  with `body` and `headers` retained (sdk/src/errors.ts:129-130, and the class doc at
  :34 notes "Response headers (carries `Retry-After` on 429/503)"). MCP discards it.
  
  Honest framing: this is NOT the EC-11 bug verbatim. The status number IS forwarded
  (EC-11 forwarded nothing useful), and the redaction is a deliberate secret-safety
  rule documented at tools.ts:64-69 ("NEVER echo the raw error message"). The gap is
  narrower than EC-11 and the fix is correspondingly narrow.

- **Recommended action:** The `error` field is a SERVER-AUTHORED enum (`provider_circuit_open`, `llm_unavailable`, `deadline_exceeded`, …), not user-controlled data — allowlist it alongside the status, e.g. `API returned HTTP 429 (provider_circuit_open); retry after ${retryAfter}s`. Keep `detail` redacted (it embeds `err.message`). Add an MCP test pinning the shed path, mirroring the HTTP assertion at breaker-openai.test.ts:203.

### F-dom-5: The `/v1/answers` 429 description was written for T2.2 and says "The circuit breaker for the answering LLM provider is OPEN". After T3.1 the identical 429 also fires for the EMBEDDINGS circuit — from the semantic-cache embed and from the retrieval embed. The published description is narrower than the implemented behaviour, so a consumer reading the spec will mis-attribute the outage.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 173
- **Plan reference:** T2.2 (LLM breaker) then T3.1 (embeddings breaker) — same milestone
- **Domain anchor:** ADR 0004 openapi-public — the registered description IS the published contract.
- **Evidence:**

  Description (answers.ts:173): "The circuit breaker for the answering LLM provider is
  OPEN … Scoped to `(provider, workspace)`, so another tenant is unaffected."
  
  Two claims that no longer hold universally for this status:
  1. Provider scope — the embeddings circuit is keyed `('openai-embeddings',
     UNKNOWN_WORKSPACE)` (openai-embedder.ts:241) / `('cohere', UNKNOWN_WORKSPACE)`
     (cohere-embedder.ts:99). The embeddings circuits are per-PROVIDER, NOT
     per-workspace — so "another tenant is unaffected" is false for that variant.
     The CHANGELOG states this limit correctly ("As embeddings compartilham um
     circuito por provider (não por workspace…)"); the OpenAPI does not.
  2. Reachable paths on this route: answers.ts:358 (semantic-cache embed) and the
     pipeline retrieve leg, in addition to the LLM generate call.

- **Recommended action:** Broaden the description to "the circuit breaker for one of the AI providers this request needs (chat OR embeddings)", state that the `provider` body field identifies which, and move the per-workspace scoping claim to be provider-conditional — matching the honesty already present in the CHANGELOG entry.

### F-dom-6: The chunk re-embed path swallows every error with a bare `catch {}` and returns a generic 502 `reembed_failed`. Now that the embedder is breaker-guarded, an open circuit on this route is reported as an untyped 502 with the cause discarded — the one route where the new typed failure mode is completely invisible.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/api/src/server/handlers/chunks.ts` line 147
- **Plan reference:** T3.1 — embeddings behind a circuit
- **Domain anchor:** rules/error-handling.md § 5 ("catch (e) {} — swallowed; nobody learns what happened")
- **Evidence:**

  ```ts
  // chunks.ts:145-149
  try {
    embedding = await embedder.embed(body.text);
  } catch {                                    // ← error discarded entirely
    return c.json({ error: 'reembed_failed', message: 'could not regenerate the embedding' }, 502);
  }
  ```
  Mitigating context (stated honestly): this route has no `createRoute` definition —
  only list (chunks.ts:37) and get (chunks.ts:62) are registered — so it was already
  undocumented, and the blanket catch predates M3. This is a newly-relevant masking,
  not a new discoverability regression.

- **Recommended action:** Catch to a bound variable and delegate to `mapDomainErrorToResponse(c, err)` first, falling back to the 502 only when it returns `undefined`. That gives this route the same 429/503 vocabulary as its siblings for zero new concepts.

### F-conc-3: `TaskCancelledError`, a cockatiel-internal type, escapes the adapter and is then misclassified downstream as a provider outage (503), polluting the very error-rate metric T1.2 exists to measure.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 125
- **Plan reference:** T2.1 — 'Re-thrown as the domain's typed error so no caller has to know `cockatiel` exists' (cockatiel-breaker.ts:126-127)
- **Domain anchor:** rules/error-handling.md § 2 — errors are explicit and typed; distinguish failure classes, never mask
- **Evidence:**

  A parked caller that wakes to a CLOSED circuit with its own signal already aborted
  throws cockatiel's `TaskCancelledError` (`CircuitBreakerPolicy.js:195-197`) — a real
  path whenever the probe succeeds after the caller's deadline fired.
  
  The adapter converts only broken-circuit errors:
  
    cockatiel-breaker.ts:124-132
      } catch (err) {
        if (isBrokenCircuitError(err)) { ...; throw new BreakerOpenError(...); }
        throw err;            // <-- TaskCancelledError propagates raw
      }
  
  This defeats the file's own stated contract at `:126-127`. Downstream,
  `wrapLlmError` (`openai-llm-provider.ts:138-151`) matches cancellation on
  `e.name === 'AbortError'` only. `TaskCancelledError`'s name is not `AbortError`, and it
  is neither `LlmProviderError`, `BreakerOpenError`, nor `OptionalDependencyMissingError`
  — so it falls through to `throw new LlmProviderError('OpenAI completion failed', ...)`
  and surfaces as 503 `llm_unavailable`.
  
  Note the classifier itself would get this right if it saw the raw error — but it never
  does, because the wrap happens first. `classify-failure.ts:79-83` deliberately lists
  abort identities as ALWAYS terminal precisely to stop cancellation from counting, and
  its own docstring (`:76-78`) names the failure mode: "Without it a slow-but-healthy
  provider trips its own breaker via OUR deadline: a self-inflicted outage."

- **Recommended action:** Add `TaskCancelledError` to the adapter's catch and re-throw it as the domain's cancellation shape (or add `'TaskCancelledError'` to `ABORT_ERROR_NAMES` in `classify-failure.ts:79-83` AND to `wrapLlmError`'s pass-through list). Prefer the adapter: it keeps the cockatiel name confined to the one file that is meant to know it.

### F-conc-4: Eviction protects OPEN circuits but treats a closed-but-degraded circuit as disposable, silently discarding accumulated failure state. Combined with F-conc-1's count semantics, a circuit one failure short of opening is evicted exactly like a pristine one.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/breaker-registry.ts` line 158
- **Plan reference:** ADR D2/D6 — bounded per-tenant registry; 'an OPEN circuit is never evicted ahead of an idle CLOSED one'
- **Domain anchor:** middleware/rate-limit.ts:27-43 (the cited in-repo eviction precedent)
- **Evidence:**

  breaker-registry.ts:156-162
    for (const [key, entry] of circuits) {
      if (dropped >= excess) break;
      if (entry.breaker.state === 'closed') { circuits.delete(key); dropped += 1; }
    }
  
  The guard is binary on `state`. Per F-conc-1 a circuit needs 30 counted failures to
  open, so a circuit holding 29 failures is indistinguishable here from one holding zero.
  The rationale comment (`:149-151`) reasons only about OPEN circuits — "state we paid
  failures to learn" — but a closed circuit at 29/30 is the same paid state, one call
  from mattering.

- **Recommended action:** Either evict on "closed AND zero accumulated failures" (needs a counter the port does not currently expose), or accept and DOCUMENT the trade-off in the same comment that already reasons about open circuits, so the next reader knows the case was considered rather than missed. Documenting is sufficient at current defaults.

### F-dom-4: Observability granularity is coarser than breaker granularity. Circuits are keyed `(provider, workspaceId)` but every breaker-originated event carries `provider` only, so two tenants' circuits are indistinguishable in every emitted signal. "Which tenant tripped it?" is unanswerable.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 99
- **Plan reference:** ADR D2 — one circuit per (provider, workspaceId)
- **Domain anchor:** DoD b5 — 'por dependência externa'; cycle-review § domain attribution
- **Evidence:**

  `breaker-registry.ts:167` builds the key `${provider}:${workspaceId}`, but passes only
  `provider` down:
  
  ```ts
  const breaker = failOpenButReport(
    createCockatielBreaker({ provider, threshold, ... }), provider, config.recorder);
  ```
  
  `CockatielBreakerConfig` (`cockatiel-breaker.ts:41-64`) has no `workspaceId` field, so
  `report()` at `:99-105` and `failOpenButReport` at `:168` both omit it. `ExternalCallEvent`
  supports `workspaceId` (`external-call-metrics.ts:57`) and it rides the log/span where
  per-request cardinality is acceptable — the seam exists and is simply not filled.
  
  Only `answers.ts:496` populates it, and that is the handler-level record, not the breaker's.
  So on the tenant-keyed path (chat providers) the breaker's own events are tenant-blind.
  Consistent-by-design on the ingest path: `openai-embedder.ts:241` resolves under
  `UNKNOWN_WORKSPACE`, so embedder circuits are per-provider and have no tenant dimension to
  lose — that part is not a defect.

- **Recommended action:** Add `workspaceId` to `CockatielBreakerConfig`, pass it from `breaker-registry.ts:167`, and include it in `report()`. Keep it OFF the counter key (the bounded-cardinality discipline in `external-call-metrics.ts:52-57` is correct) — put it on the log line and span only.

### F-dom-5: The one real latency value in the system measures the wrong thing. `latencyMs` on the `external_call` event is whole-handler duration — cache lookup, retrieval, reranking and generation — attributed to the LLM provider label.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server/handlers/answers.ts` line 495
- **Plan reference:** T1.2 Objective — 'the outcome class, the attempt number and the latency' per external provider call
- **Domain anchor:** DoD b5 — 'latência' (per external dependency)
- **Evidence:**

  `startedAt` is taken at the top of the handler:
  ```ts
  answers.ts:189   const startedAt = Date.now(); // M5: in-handler latency
  ...
  answers.ts:495     latencyMs: Date.now() - startedAt,
  ```
  Between those two points sit the collection lookup (`:236`), the exact/semantic answer cache
  (`:262-370`) and the full retrieval + rerank + generate pipeline (`:403-416`). The comment at
  `:189` is honest — it says "in-handler latency" — but the value is emitted on an event named
  `external_call` under a `provider` label and a span attribute literally named
  `external.latency_ms` (`external-call-metrics.ts:119`).
  
  Operator consequence: a slow Postgres retrieval inflates the measured "OpenAI latency". An
  operator asking "is OpenAI slow?" gets an answer contaminated by every other component. The
  breaker-originated records are no better — they pass `0` (`:110`) or the shed duration
  (`:128`), which is ~0 because a shed call never leaves the process.

- **Recommended action:** Measure inside the guarded closure (the `guarded.execute(async (signal) => {...})` boundary in `openai-llm-provider.ts:198`) so the value is the provider round trip, or rename the field to `handler_latency_ms` and stop claiming it is external-call latency.

### F-tests-2: The runtime-metric assertion is a presence check, not a substantive one, and cannot detect the per-rejection metric being dropped. The implementation summary lists it under "The assertions are substantive, not presence checks".

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/api/tests/integration/resilience/breaker-openai.test.ts` line 210
- **Plan reference:** T2.2 Global DoD — 'Runtime-metric proof' (wiring triad pillar c)
- **Evidence:**

  Assertion under test:
    breaker-openai.test.ts:210
    expect(recorder.snapshot().get('openai:rejected_by_breaker') ?? 0).toBeGreaterThan(0);
  
  M5 — removed the per-shed-call recorder call:
    packages/api/src/server/resilience/cockatiel-breaker.ts:129
    -  report('rejected_by_breaker', Date.now() - startedAt);
    Result: breaker-openai.test.ts 4/4 PASSED; src/server/resilience/ unit 35/35 PASSED.
    39 tests, zero detection.
  
  M6 — M5 plus removal of the state-transition report:
    cockatiel-breaker.ts:110
    -  policy.onBreak(() => report('rejected_by_breaker', 0));
    Result: 1 failed — 'AssertionError: expected 0 to be greater than 0' at :210.
  
  Conclusion: `> 0` is satisfied by the single `onBreak` transition event. Whether the
  breaker records ONE event per circuit-open or one per SHED CALL is invisible to the
  suite — yet those are different metrics with different operational meaning (the summary
  itself frames the milestone as being about how much load is shed).

- **Recommended action:** Replace `.toBeGreaterThan(0)` with a count tied to the shed calls actually made, e.g. drive K shed requests and assert the counter advanced by K (or at minimum `>= K`), and keep a separate assertion for the single open-transition event so the two paths are distinguishable.

### F-tests-3: The regression guard is a filename text-scan and does not detect a re-added retry layer. Its own docstring claims the opposite, and explicitly dismisses the test that actually does the job.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/core/src/domain/resilience/one-retry-layer.test.ts` line 39
- **Plan reference:** T3.1 / ADR D5 — 'exactly one retry layer'
- **Evidence:**

  The guard greps production sources for `from '...execute-with-backoff'` (:41) and for a
  file path containing `execute-with-backoff` (:52).
  
  M4 — re-added a genuine in-call retry layer WITHOUT that import:
    openai-llm-provider.ts, inside guarded.execute:
    +  for (let attempt = 0; attempt < 3; attempt += 1) { try { ...create... } catch {} }
    Result: one-retry-layer.test.ts -> 2/2 PASSED (survived).
            openai-llm-provider.test.ts:348 -> FAILED (caught it).
            attempt-budget.test.ts :113 and :270 -> FAILED (caught it).
  
  The file's docstring (:13-16) states: "This test is what stops it coming back by
  accident. A future contributor who re-introduces an in-call retry loop ... and nothing
  else in the suite would notice: the per-provider attempt tests only see the layer inside
  their own adapter." Both halves are inverted — the per-provider attempt test is the only
  thing that noticed, and this test noticed nothing.

- **Recommended action:** Keep the test — it correctly guards against the deleted module returning, which is a real dead-code/FAIL_HARD concern — but rewrite the docstring to state what it actually proves, and point at openai-llm-provider.test.ts:348 / attempt-budget.test.ts:113 as the behavioural guard.

### F-tests-4: The deadline-truncation test's upper bound is the OLD ceiling. It permits exactly the 3x in-call amplification this milestone removed, so it cannot notice the layer returning.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/api/tests/integration/resilience/attempt-budget.test.ts` line 229
- **Plan reference:** T3.2 — the declared attempt budget
- **Evidence:**

  :229  expect(ordinals.length).toBeLessThanOrEqual(BUDGET.answers_request);  // 3
  :231  expect(ordinals).toEqual(full.slice(0, ordinals.length));
  
  `BUDGET.answers_request` is 3 = in-call(1) x vendorSDK(3). But the vendor SDK is not in
  play here: the client is injected, so `ordinals` only ever counts OUR OWN in-call
  attempts, whose declared budget is `BUDGET.answers_request_in_call_layer` = 1.
  Under M4 (in-call layer restored to 3) this test PASSED — confirmed in the M4 run,
  where only 2 of the 6 attempt-budget tests went red and this was not one of them.

- **Recommended action:** Bound it by `BUDGET.answers_request_in_call_layer` (1), consistent with :114 in the sibling test which correctly uses that constant.

### F-tests-5: RED-before-GREEN is not verifiable from git history for any task, and for T3.2 the implementers state the test was green on first run — i.e. written after the behaviour.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `.claude/knowledge-base/implementations/v9-m3-external-call-resilience-implementation.md` line 24
- **Plan reference:** cycle-implement § Chain (RED before GREEN)
- **Evidence:**

  Per-commit test-file / non-test-file counts across the span:
    54a3d5d7 T0.2  testfiles=1 srcfiles=3
    f7ef3004 T0.3  testfiles=2 srcfiles=3
    5fddc2b8 T1.1  testfiles=3 srcfiles=6
    1458a5b7 T1.2  testfiles=3 srcfiles=6
    44c20861 T2.1  testfiles=2 srcfiles=6
    8fa02af4 T2.2  testfiles=4 srcfiles=10
    d4ef7874 T3.1  testfiles=9 srcfiles=12
    93059c23 T3.2  testfiles=1 srcfiles=0   <- test-only, and LAST
  Every task ships test+implementation in a single commit, so no RED commit precedes any
  GREEN commit. T3.2's test-only commit lands after all implementation, and the summary
  records it was green on first run.
  The summary is candid that all three agents "drove TDD by hand rather than through the
  ralph-loop halt-loop", and that `.progress-{slug}.json` therefore does not exist.

- **Recommended action:** No rework. Record as a process finding: future milestones should drive the halt-loop so the RED commit is separable, per cycle-implement.

### F-wire-3: `failOpenButReport`'s fail-open branch is UNREACHABLE in production. Its trigger, `BreakerInternalError`, is constructed only by a test, so `isInternalBreakerFault` can never return true at runtime — and the docstring's claim that the adapter marks such errors is not backed by code.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 191
- **Plan reference:** T2.1 — fail-open-but-report; error-handling.md § 5
- **Evidence:**

  Only construction site in the repo (grep `new BreakerInternalError`):
    packages/api/src/server/resilience/breaker-registry.test.ts:270 — `throw new BreakerInternalError('policy exploded')`
  Production references are confined to the defining file itself:
    cockatiel-breaker.ts:187 — `err.name === 'BreakerInternalError'`
    cockatiel-breaker.ts:191-193 — the class declaration
  Inaccurate claim at cockatiel-breaker.ts:182-183:
    "`createCockatielBreaker` marks such errors when it can" — it never does; there is no
    throw site anywhere in `createCockatielBreaker`.
  Net effect: a genuine `cockatiel` machinery fault propagates as an ordinary rejection into
  `countsAsFailure` (breaker-registry.ts:190) and can therefore COUNT toward opening the
  circuit. The guard fails CLOSED on its own bug — sheds traffic — which inverts the stated
  fail-open intent. The boot-time threshold validation (breaker-registry.ts:141-146) removes
  the one fault mode that was concretely identified, but not the general case.

- **Recommended action:** Either (a) throw `BreakerInternalError` from `createCockatielBreaker`'s catch for the error shapes it can actually recognise, so the branch has a production trigger; or (b) delete `failOpenButReport`'s fail-open branch and `BreakerInternalError` and record in an ADR that breaker faults propagate, since the boot-time validation covers the known one. Do not leave a resilience guarantee whose only trigger is a test. Correct the docstring either way.

### F-wire-4: The BREAKING removal left a caller still passing all three removed options. It compiles only because `packages/core/tests/**` is outside the typecheck project, so the blast-radius sweep for the BREAKING change was not actually complete.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/core/tests/integration/embedders/openai-embedder.test.ts` line 274
- **Plan reference:** T3.1 — BREAKING removal of maxRetries / initialBackoff / maxBackoff
- **Evidence:**

  packages/core/tests/integration/embedders/openai-embedder.test.ts:270-277
      const e = createOpenAIEmbedder({
        client,
        maxRetries: 5,
        initialBackoff: 10,
        maxBackoff: 100,
      });
  `OpenAIEmbedderOptions` no longer declares any of the three (openai-embedder.ts:58-66 —
  they were replaced by `breakers`). TypeScript excess-property checking would reject this
  object literal, but packages/core/tsconfig.contract.json `include` is
  ["src/**/*.ts","scripts/**/*.ts","eval/**/*.ts"] — tests are excluded, so
  `pnpm -r typecheck` (exit 0, re-run by me) cannot see it. ESLint on tests uses
  ../../eslint.tests.config.ts, which is not type-aware for this.
  The test still passes (26 passed | 1 skipped, re-run) — but it passes because there is no
  retry layer at all now, not because `maxRetries: 5` was honoured. A reader takes the
  options as meaningful; they configure nothing. This is precisely the defect the CHANGELOG
  says the removal existed to prevent: "manter seria oferecer um botão que não liga em nada".

- **Recommended action:** Delete the three dead options from that call site and re-read the test's intent (it asserts AbortError propagates with exactly 1 call — still true, but now for a different reason; the comment should say so). Separately, consider adding tests to a typecheck project so the next BREAKING removal cannot hide there.

### F-wire-5: The milestone threaded `BreakerOpenError` through every re-throw guard it touched EXCEPT the grader's inner fail-soft catch, so a shed grader call is silently swallowed — the one place the new error class was not propagated.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/core/src/domain/pipeline/answer.ts` line 95
- **Plan reference:** T2.2 — BreakerOpenError must stay distinguishable (error-handling.md § 2)
- **Evidence:**

  Threaded correctly:
    openai-llm-provider.ts:141-145      wrapLlmError re-throws BreakerOpenError
    anthropic-llm-provider.ts:135-137   same
    cohere-embedder.ts:133-136          same
    pipeline/answer.ts:135-142          OUTER catch adds 'BreakerOpenError' to the re-throw list
  NOT threaded:
    pipeline/answer.ts:91-97
        } catch (graderErr) {
          if (graderErr instanceof Error && graderErr.name === 'AbortError') throw graderErr;
          // fail-soft: keep the first answer, leave confidence unset.
        }
  So when the grader's circuit is open (which, per F-wire-1, is the SHARED circuit), the
  request returns 200 with no `confidence` field — indistinguishable at the HTTP boundary from
  "the grader had nothing to say". self_check silently degrades for every tenant at once.
  The registry-level counter still moves, so the event is not invisible; but the boundary
  signal the rest of the milestone was careful to preserve is lost here.

- **Recommended action:** Decide explicitly and record it: either add `|| graderErr.name === 'BreakerOpenError'` to the re-throw at answer.ts:95 (consistent with the outer catch and with every provider wrapper), or keep fail-soft and state in an ADR that a shed grader degrades silently by design — with the response carrying a marker so a caller can tell the two apart.


## LOW findings (13)

### F-xval-4: The summary says "the sole remaining mention (anthropic-llm-provider.ts:169) is a comment". There are four comment mentions in production files, not one. The substantive claim (zero callers) is correct.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `.claude/knowledge-base/implementations/v9-m3-external-call-resilience-implementation.md:112-113`
- **Plan reference:** T3.1 Acceptance Criteria — 'executeWithBackoff is either deleted with its test, or retained with a written reason'
- **Evidence:**

  Comment-only mentions in production source:
    packages/core/src/domain/llm-providers/openai-llm-provider.ts:7
    packages/core/src/domain/llm-providers/openai-llm-provider.ts:190
    packages/core/src/domain/llm-providers/anthropic-llm-provider.ts:169
    packages/core/src/domain/transcription/openai-transcription-provider.ts:9
  All four are prose recording the removal; zero are imports. The AC is satisfied — the deletion is
  real and guarded by one-retry-layer.test.ts. Only the summary's count is wrong.

- **Recommended action:** Reword to 'the surviving mentions are comments recording the removal'. No code change.

### F-xval-5: The declared budget of 3 upstream attempts is proven COMPOSITIONALLY, not end-to-end. Only the in-call factor (1) is measured; the x3 vendor factor is CITED. The test asserts ordinals [0], not the [0,1,2] the plan's AC literally specifies.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `packages/api/tests/integration/resilience/attempt-budget.test.ts:103-126`
- **Plan reference:** T3.2 Acceptance Criteria (plan line 2020) — 'the test asserts ordinals equals [0,1,2], not just ordinals.length'; ROADMAP DoD b2 — 'O número máximo de tentativas upstream por chamada lógica é declarado e provado por teste'
- **Evidence:**

  attempt-budget.test.ts:114 asserts `expect(ordinals).toEqual([0])` and
  :115 `toHaveLength(BUDGET.answers_request_in_call_layer)` (= 1).
  :117-126 ties the arithmetic: `answers_request_in_call_layer * VENDOR_SDK_ATTEMPTS === answers_request`
  with `const VENDOR_SDK_ATTEMPTS = 3; // openai@6.42.0 client.js:159 — maxRetries ?? 2`.
  Commit 93059c23 discloses this explicitly and gives the reason: measuring the vendor factor requires
  stubbing fetch INSIDE openai-node, which tests their code, not ours.
  The plan's own [0,1,2] example assumed the budget of 3 would be observable at our counter; after D5
  removed our retry layer, 2 of the 3 attempts happen inside the vendor client, so [0] is the correct
  observation and the plan's literal AC text became stale.
  I independently confirmed the arithmetic assertion is load-bearing: mutating
  answers_request_in_call_layer 1 -> 2 turns it red.

- **Recommended action:** Accept. The divergence is disclosed, the reasoning matches testing.md §4 ("don't test third-party libraries"), and the guard is real. Worth one line in the summary noting that the declared 3 is 1 measured x 3 cited, so a future reader does not over-read "provado por teste".

### F-xval-6: Three of the fourteen span commits carry no CHANGELOG entry. All three are defensible; recorded for completeness because Rule 6 is per-change, not per-batch.

- **Found by:** review-v9-m3-external-call-resilience-cross-validation
- **File:** `commits 7e5a4a6c, c286a79e, c284dc3b`
- **Plan reference:** Unbreakable Rule 6 / cycle-review.md hard gate — CHANGELOG.md not updated despite production source changes
- **Evidence:**

  7e5a4a6c  fix(worker): T3.1 wiring-triad pillar (c) — touches production worker code, but it
            completes T3.1 whose CHANGELOG entry landed in d4ef7874 (same task, same logical change).
  c286a79e  style(answers): whitespace only, to meet the 500-line budget — no consumer-visible change.
  c284dc3b  fix(test): test-only fix for #145 — no production source changed (stat: 1 file, the
            contract test). Arguably warranted a `### Fixed` line since it closes a tracked issue.
  All other 11 task commits touch CHANGELOG.md.

- **Recommended action:** No action required. Optionally add a `### Fixed` line for #145.

### F-dom-7: The `Retry-After` response header is emitted on 429 and on every 503 but is not declared in any route's OpenAPI `headers` block, so generated clients will not model it. Pre-existing pattern (all 503s already do this); the new 429 continues it rather than fixing it. Advisory.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 173
- **Plan reference:** T2.2 — shed response carries Retry-After
- **Domain anchor:** ADR 0004 openapi-public register-only
- **Evidence:**

  helpers.ts:137 / :143 / :150 / :158 / :169 all set `Retry-After`; no `headers:` key appears in `answersRouteDefs` (answers.ts:167-176) or `retrievalsRouteDefs` (retrievals.ts:125-131).

- **Recommended action:** Add `headers: { 'Retry-After': { schema: oz.string(), description: '...' } }` to the 429/503 entries. Low value on its own; worth folding into the F-dom-1 edit.

### F-dom-8: The BREAKING removal offers a real migration path only for OpenAI. A Cohere consumer who tuned `maxRetries` has no replacement knob: `CohereEmbedderOptions` exposes only `apiKey` and a whole-`client` injection seam — there is no `clientOptions` passthrough equivalent to OpenAI's.

- **Found by:** review-v9-m3-external-call-resilience-domain-api-design
- **File:** `packages/core/src/domain/embedders/cohere-embedder.ts` line 32
- **Plan reference:** T3.1 ADR D5 — remove the in-call retry layer; vendor SDK retry survives
- **Domain anchor:** Unbreakable Rule 6 — a BREAKING entry says what the consumer must DO
- **Evidence:**

  OpenAI has the escape hatch the CHANGELOG names, and it is real (I verified it):
    openai-embedder.ts:74   clientOptions?: OpenAIClientOptions;
    openai-embedder.ts:231  client = new mod.default(opts.clientOptions);
  Cohere does not:
    cohere-embedder.ts:32   apiKey?: string;
    cohere-embedder.ts:42   client?: CohereEmbedClient;
    cohere-embedder.ts:77   client = new mod.CohereClientV2({ token: opts.apiKey! })
  The CHANGELOG is honest about the consequence ("na Cohere valem os defaults do
  próprio cohere-ai (2 retries, Retry-After respeitado e limitado a 60s)") — so this is
  a declared capability loss, not a hidden one. Flagged for completeness, not deceit.

- **Recommended action:** Either add a `clientOptions` passthrough to `createCohereEmbedder` for parity, or add one clause to the CHANGELOG entry stating explicitly that Cohere retry tuning now requires injecting a pre-configured `client`.

### F-conc-5: On a SUCCESSFUL probe every parked caller is released simultaneously into a real call. The wait set is unbounded and there is no admission ramp onto the just-recovered provider.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/cockatiel-breaker.ts` line 123
- **Plan reference:** T2.1 — bounded half-open admission
- **Domain anchor:** cockatiel@4.0.0 dist/CircuitBreakerPolicy.js:269-274 (maybeCompleteHalfOpen -> close)
- **Evidence:**

  `close()` (`:292-301`) resolves the deferred once; all parked callers wake in the same
  microtask drain and each re-dispatches into the now-Closed branch, issuing its own call.
  Empirically: 5 parked callers -> exactly 5 concurrent paid calls the instant the probe
  resolved (harness assertion `paid === before + 5` PASSED).
  
  Nothing bounds the parked set. Each parked caller retains a suspended frame plus its
  closure over `fn`/`signal` for the probe's whole duration.

- **Recommended action:** No code change recommended. Worth one line in the plan's Drawbacks so the herd is a declared property rather than a surprise; if it ever bites, a bulkhead around the guarded call is the standard remedy.

### F-conc-6: The declared multi-replica drawback understates the effect: the `minimumRps` floor is per-replica, so the failure budget before ANY shedding begins multiplies by the replica count.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/resilience/breaker-registry.ts` line 22
- **Plan reference:** ADR D6 — in-process registry; 'each replica forms its own opinion, and a restart forgets — is recorded in the plan's Drawbacks'
- **Domain anchor:** cockatiel@4.0.0 dist/breaker/SamplingBreaker.js:76 (per-instance floor)
- **Evidence:**

  ADR D6's recorded cost is stated qualitatively ("each replica forms its own opinion").
  Quantitatively, per F-conc-1 each replica independently requires 30 counted failures
  (`SamplingBreaker.js:76`, `total < this.duration * this.minimumRpms`). Across N replicas
  behind a load balancer, roughly N x 30 failures must occur before every replica sheds,
  and a tenant's requests are spread across replicas, so per-replica accumulation is
  slower than the aggregate failure rate suggests. Half-open probes also multiply: N
  replicas each admit their own probe, so the "exactly ONE paid probe" guarantee is
  per-process, not per-deployment.

- **Recommended action:** Add the multiplier to the plan's Drawbacks entry: "with N replicas the effective pre-shed failure budget is N x the configured floor, and up to N probes are admitted per cooldown." Tune `LOOPKNOWLEDGE_BREAKER_MIN_RPS` per deployment accordingly.

### F-conc-7: The two cancellation sources race on the discriminator. When the deadline fires first but the client disconnects before the listener runs, the cause is misattributed to the client and a real deadline breach is not counted.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/api/src/server/handlers/_internal/request-deadline.ts` line 85
- **Plan reference:** T0.2 ADR D1 — the merged signal 'Carries WHICH of the two causes fired, so the response is specific rather than a generic failure'
- **Domain anchor:** rules/error-handling.md § 2 — distinguish failure classes
- **Evidence:**

  request-deadline.ts:82-86
    const onMergedAbort = (): void => {
      fail(new RequestAbortedError(clientSignal.aborted ? 'client_disconnected' : 'deadline_exceeded'));
    };
  
  `clientSignal.aborted` is read when the listener RUNS, not when the merged signal fired.
  The merged controller aborts synchronously from the timer callback (`with-timeout.ts:39`),
  but if the client disconnects in the same tick before `onMergedAbort` executes, the read
  returns `true` and the deadline breach is reported as a disconnect.
  
  Consequence at `answers.ts:465-474`: `clientGone` becomes true, so the
  `outcome = 'deadline_exceeded'` assignment is skipped and the response is a bodyless 408
  instead of a 504.
  
  Correctly NOT a defect in the ordinary orderings — both are covered by tests
  (`answers.test.ts:234` client-first -> 408, `:251` deadline-first -> 504). Only the
  same-tick overlap is exposed.

- **Recommended action:** Latch the cause at abort time rather than at listener time: record which source fired by giving the timeout its own flag (set inside the `setTimeout` callback) and read that flag in `onMergedAbort`, falling back to `clientSignal.aborted`.

### F-dom-6: T0.3 ships with no runtime metric, and this is an honest architectural limit rather than an unclosed gap — but it should be recorded as a deliberate exception, not left implicit.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/sdk`
- **Plan reference:** T0.3 — SDK default per-attempt request timeout (f7ef3004)
- **Domain anchor:** cycle-implement § wiring triad pillar (c) — runtime metric
- **Evidence:**

  The implementation summary lists T0.3 (`f7ef3004`, "SDK default per-attempt timeout in
  `buildRequest`") with no accompanying observability claim. That is correct: `looprag-sdk`
  is a published client that runs in a customer's process. It has no telemetry surface in this
  repo, and adding one would mean the SDK phoning home — a product and privacy decision, not an
  engineering omission. A timeout default is also observable to the SDK's own consumer as a
  thrown timeout error, which is the appropriate feedback channel for a library.

- **Recommended action:** Record the exception explicitly (an ADR line or a note in the implementation summary's wiring table) so a future reviewer does not re-litigate it. No code change.

### F-tests-6: 'the total budget is the in-call layer times the vendor SDK default' is a tautology over the test file's own constants — no change to production code can ever fail it.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/api/tests/integration/resilience/attempt-budget.test.ts` line 117
- **Plan reference:** T3.2
- **Evidence:**

  :121  const VENDOR_SDK_ATTEMPTS = 3;
  :122  expect(BUDGET.answers_request_in_call_layer * VENDOR_SDK_ATTEMPTS)
          .toBe(BUDGET.answers_request);
  :125  expect(3 * VENDOR_SDK_ATTEMPTS).toBeGreaterThan(BUDGET.answers_request);
  Every operand is a literal or a const declared at :52-56 of the same file. It survived
  M4 and every other mutant, necessarily.

- **Recommended action:** Keep it if the intent is documentation — but it belongs in a comment or is worth re-pointing at the real SDK default (e.g. assert against the installed `openai/client.js` default) so an SDK upgrade that changes `maxRetries ?? 2` is caught.

### F-tests-7: Filler assertions that assert nothing about behaviour.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/api/tests/integration/resilience/attempt-budget.test.ts` line 163
- **Plan reference:** T3.2
- **Evidence:**

  :163  expect(registry).toBeDefined();
  :194  expect(ask).toBeDefined();
  Both are true by construction (`boot()` always returns them) and exist only to consume
  otherwise-unused destructured bindings.

- **Recommended action:** Drop the bindings from the destructure instead of asserting on them.

### F-wire-6: The integration tests that constitute the wiring proof are non-deterministic in the lane they live in. NOT attributable to this milestone — the identical failure signature reproduces in files it never touched — but it means "11 tests pass" is a run-in-isolation result, not a repeatable lane result.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `packages/api/tests/integration/resilience/attempt-budget.test.ts` line 75
- **Plan reference:** testing.md § 3 — tests MUST be deterministic; § 6 — no shared mutable state
- **Evidence:**

  With the CORRECT config (`--config vitest.integration.config.ts`, which sets
  fileParallelism: false), 4 consecutive runs of tests/integration/resilience/:
    run 1 → 10 passed | 1 failed
    run 2 →  8 passed | 3 failed
    run 3 →  8 passed | 3 failed
    run 4 → 11 passed | 0 failed
  attempt-budget.test.ts ALONE, 3 runs: 6 passed, 6 passed, 3 passed | 3 failed.
  
  Failure signature (always the same):
    Error: seed-corpus partial failure at index 0/4 ...
    insert or update on table "documents" violates foreign key constraint
    "documents_collection_id_collections_id_fk"
    detail: 'Key (collection_id)=(col_...) is not present in table "collections".'
  i.e. a TRUNCATE lands between seed-corpus's collections INSERT
  (tests/integration/_helpers/seed-corpus.ts:52) and its documents INSERT (:86).
  
  NOT introduced by M3 — the same signature reproduces in pre-existing files untouched by
  this diff:
    tests/integration/reranking.integration.test.ts        → 2 of 3 runs failed, same FK error
    tests/integration/retrievals-strategies.integration.test.ts → 3 of 3 runs failed
  Full-lane runs: run 1 = 8 failed / 171; run 2 = 16 failed / 164 (note the collected count
  also differs between runs). Root cause is upstream of this milestone: fire-and-forget work
  on the answers path (`void deps.cache.set` answers.ts:419, `void recordAnalyticsSafe`
  answers.ts:432) plus the Promise.race at answers.ts:395 leave pg work in flight past test
  end; `pg_stat_activity` after a run still showed an active `TRUNCATE TABLE collections`
  and an idle `insert into "query_events"`. `truncateAll` already carries a retry for this
  class (tests/integration/_helpers/db.ts, issue #105) — it is not sufficient.

- **Recommended action:** Do NOT charge this to M3. Filed separately as a repo-level issue (dedup-checked: no existing match for "flaky integration" / "seed truncate"). For this review: treat the resilience integration results as valid-in-isolation, and note that the wiring proof for openai-chat and openai-embeddings currently cannot be re-run reliably as part of the lane.

### F-wire-7: Two small accuracy drifts in prose that a reader would take as fact.

- **Found by:** review-v9-m3-external-call-resilience-wiring
- **File:** `CHANGELOG.md`
- **Plan reference:** T3.1 CHANGELOG entry; public-copy.md § 3 (honesty)
- **Evidence:**

  (a) CHANGELOG T3.1 entry: "as quatro chamadas a provider de IA medido do produto ficam
      atrás de um circuito". There is a FIFTH metered AI call —
      packages/core/src/domain/transcription/openai-transcription-provider.ts — which is
      explicitly NOT guarded (declared at :7-10 of that file). "The four former
      executeWithBackoff call sites" would be accurate; "every metered AI call" is not.
  (b) packages/core/src/domain/web-search/tavily-web-search.ts:16 says withTimeout was
      promoted because "three call sites need it". There are exactly TWO production call
      sites: tavily-web-search.ts:88 and
      packages/api/src/server/handlers/_internal/request-deadline.ts:72. The promotion is
      still sound (it was a move, not a copy), but the Rule-of-3 justification as written
      does not hold.

- **Recommended action:** Correct both sentences. No code change.


## INFO findings (3)

### F-conc-8: A finding I INVESTIGATED AND WITHDREW. The embedder's per-provider (non-tenant) keying is materially LOWER risk than the ADR D2 framing implies, because the failure classes that can actually open that circuit are genuinely deployment-global.

- **Found by:** review-v9-m3-external-call-resilience-domain-concurrency
- **File:** `packages/core/src/domain/embedders/openai-embedder.ts` line 241
- **Plan reference:** T3.1 — 'EmbedOptions carries no tenant, so every caller shares it; that limit is declared, not hidden'; ADR D2 (per-tenant keying, rejecting a global circuit)
- **Domain anchor:** packages/core/src/domain/resilience/classify-failure.ts:185-213
- **Evidence:**

  The keying is real: `openai-embedder.ts:241` resolves
  `for('openai-embeddings', UNKNOWN_WORKSPACE)`, so all tenants share one circuit —
  structurally the global breaker ADR D2 rejected for chat.
  
  I hypothesised the escalation path "one tenant's content-filter rejections open the
  circuit for every tenant's ingest", and traced it. It DOES NOT EXIST. The content-filter
  guard throws `new EmbedderError(msg, null, {...})` (`:285-293`) with `cause: null` and
  the context as a third argument, NOT as `cause`. Walking that through
  `explainExternalFailure` (`classify-failure.ts:185-213`): no abort identity; no `status`
  / `statusCode` / `response.status` anywhere in the (single-element) cause chain; no
  retryable network `code`; `'EmbedderError'` is not in `RETRYABLE_ERROR_NAMES`. Result:
  `{class: 'terminal', matched: false}`. The breaker predicate is
  `classifyExternalFailure(err) === 'retryable'` (`breaker-registry.ts:190`), so it never
  counts. ADR D7 holds here.
  
  What CAN open it — 408/429/5xx and socket-level codes (`:44-58, :201`) — are conditions
  of the shared API key and shared org quota, i.e. genuinely global. Shedding globally for
  a global condition is the correct behaviour, not a leaked tenant blast radius.

- **Recommended action:** No action. Optionally amend the comment at `:238-240` to say WHY the shared circuit is acceptable here (the openable failure classes are key-global), not merely that the limit is declared.

### F-dom-7: Positive finding, recorded so it is not mistaken for a gap: the absence of a metrics backend and a `/metrics` scrape endpoint is DECLARED scope, not an oversight, and the module says so in its own header. The observe-only invariant is also correctly implemented and tested.

- **Found by:** review-v9-m3-external-call-resilience-domain-observability
- **File:** `packages/api/src/server/resilience/external-call-metrics.ts` line 16
- **Plan reference:** ADR D4 Consequences — 'looprag has no metrics backend and this plan does not introduce one'
- **Domain anchor:** Honesty (Unbreakable Rule 3)
- **Evidence:**

  `external-call-metrics.ts:16-20` states the scope plainly rather than implying more coverage
  than shipped. The counter is incremented OUTSIDE the try that guards the sinks (`:108-112`),
  so a broken log sink cannot lose the measurement — the right ordering. Both sink calls are
  individually guarded (`:122-126`, `:141-143`) with comments distinguishing this from the
  swallowed-error anti-pattern in `error-handling.md § 5`, and the reasoning holds: the outcome
  is already on the counter before either sink runs.
  
  `snapshot()` returns a copy (`:149`), not the live map — correct, and the stated reason
  (a leaked reference makes an integration assertion racy) is right.
  
  Verified green: `./node_modules/.bin/vitest run src/server/resilience/external-call-metrics.test.ts`
  → 11 passed (1 file), 386ms.
  
  The gap this review reports is NOT "you did not build a metrics backend" — the plan said it
  would not. It is that the ONE channel the plan did promise to ship (a structured log line)
  is not connected on the API path (F-dom-1).


### F-tests-8: IDENTIFIED. The declared-but-unidentified core-lane flake is `integration_uses_hnsw_index_under_seqscan_off`. It is PRE-EXISTING, not caused by this milestone.

- **Found by:** review-v9-m3-external-call-resilience-tests
- **File:** `packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts` line integration_uses_hnsw_index_under_seqscan_off (R1.4.x.2 F-1+F-3+F-8)
- **Plan reference:** implementation summary § Declared gaps #6 — 'One unidentified single-test flake in the core integration lane'
- **Evidence:**

  Core integration lane (`--config vitest.integration.config.ts`), 4 consecutive runs:
    run1: 4 failed | 304 passed | 9 skipped (317)
          FAIL eval/scale-bench > test_scale_bench_produces_wellformed_curve
          FAIL eval/scale-bench > test_scale_bench_recall_is_measured_not_stubbed
          FAIL retrievers/vector-retriever > integration_top_k_ordering
    run2: 1 failed | 307 passed | 9 skipped
          FAIL retrievers/vector-retriever > integration_uses_hnsw_index_under_seqscan_off
    run3: 1 failed | 307 passed | 9 skipped
          FAIL retrievers/vector-retriever > integration_uses_hnsw_index_under_seqscan_off
    run4: 308 passed | 9 skipped (clean)
  
  Runs 2 and 3 reproduce the implementers' report EXACTLY: "one run reported `1 failed`".
  That test alone, 3 consecutive runs: 12 passed / 12 passed / 12 passed — green in
  isolation, so it is lane-contention dependent, the same failure class as F-tests-1.
  
  PROVENANCE: `vector-retriever.integration.test.ts` and `eval/scale-bench` are NOT in
  88a3edea~1..HEAD. Last touched ec264c6a (2026-06-23), well before this milestone.

- **Recommended action:** File separately against the core integration lane (sibling of #144); do not gate this milestone on it.


## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/architecture.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-cross-validation.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-domain-api-design.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-domain-concurrency.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-domain-observability.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-tests.md`
- `.claude/agents/review-v9-m3-external-call-resilience-2026-07-27/review-v9-m3-external-call-resilience-wiring.md`

---

# Orchestrator verdict analysis

## Verdict: NEEDS_FIXES

`cycle-review § Verdicts` blocks merge on any BLOCKER. There is **1 BLOCKER and 10 HIGH**.

It is **not** `NEEDS_DEEPER`. Cross-validation measured the plan frozen (`git log --follow`
returns one commit, predating the first task), **7 tasks FULL, 2 PARTIAL, 0 missing, 0
diverged**, all 8 ADRs respected, and every DoD bullet met against the amended wording. The
plan was right and was executed; the fixes are targeted.

## One defect class, five instances: protection that exists, has a test, and does not protect

| Mechanism | Exists | Protects | Found by |
|---|---|---|---|
| API-path metric | records | **emits nothing** — `logger` never passed to `createApp` | observability (BLOCKER) |
| Breaker fail-open | implemented | **no production trigger** — `BreakerInternalError` thrown only by a test double | architecture + wiring, independently |
| Sampling window | configured | **blind to time** — 30 failures an hour apart open the circuit | concurrency |
| Per-tenant keying | on the main completion | grader + rewriter share `openai:__unknown__` | wiring |
| Shed-metric assertion | asserted | **presence check** — mutant M5 survived, 39 green | tests |

Each passes an inspection asking *"does it exist?"* and fails one asking *"does it work?"*.
That is the same class M2 shipped and this review exists to catch — a surface that looks
like a guarantee and is not one. Three were found only by reading third-party source or
running an adversarial harness; none is visible in the diff.

## The BLOCKER, in one line of code

`server.ts:172` builds `opts` with exactly `{ephemeral, pool, queue}` — no `logger`. The
asymmetry sits inside one file: `app.ts:494` defaults it (`options.logger ?? createJsonLogger()`),
`app.ts:661-662` passes it only `if (options.logger !== undefined)`, which is never. So the
external-call recorder's log sink is a no-op, no OTel SDK exists, and `snapshot()` has no
non-test consumer. **This is the M1 `NoopMeterProvider` trap reproduced one milestone after
the blueprint recorded it.** It also breaks ADR D4's calibration path: Q2's threshold cannot
be derived from data that never leaves the process. The worker path — the one `7e5a4a6c`
*fixed* — is the only one that emits.

## Sharpest HIGH findings

1. **Open circuit reported as a client error.** With `strategy:'hybrid'`, `hybrid-retriever.ts:46`'s
   blanket catch wraps `BreakerOpenError` into `RetrieverError` → **422 `retrieval_failed`**.
   A well-behaved client never retries a 422. One-line fix: re-throw, as `cohere-embedder.ts:135`
   already does.
2. **Sampling window has no time bound.** `SamplingBreaker.push()` rotates the ring only when a
   *call* arrives — no calls, no aging. Measured with the worker's own config: 30 failures spaced
   an hour apart open the circuit. Top Risk #1's mitigation asserts a property the library does
   not provide, failing eager-open on exactly the low-traffic tenants most exposed.
3. **No deadline on parked callers, and `AbortSignal` does not free them.** `/v1/answers` is
   covered by its `Promise.race` — which makes that race load-bearing, not decorative. The
   **ingest worker is not**: no race, no `expireInSeconds`, no `clientOptions.timeout`; the only
   bound is OpenAI's 600s default.
4. **`/v1/retrievals` can return 429 `provider_circuit_open` but declares 400/404/422/503 only.**
   Undiscoverable in OpenAPI — a plan gap that propagated.
5. **Pillar-(c) fix shipped untested.** `7e5a4a6c` is one file; the ingest test injects a stub
   registry with no recorder, so the path that was actually broken is the one left unasserted.

## What the review confirms is genuinely right

- **The Goal metric is real.** Mutant M2 (breaker rejects but still calls the vendor — the
  blueprint's named anti-pattern) **killed 8 tests**. `vendor.calls()` unchanged at `:197`/`:237`
  is load-bearing.
- **The parking contract is UPHELD**, verified against `cockatiel` source and an adversarial
  harness: 5 concurrent callers during a pending probe produced **0** paid calls. This is the
  answer to the question the entire reference corpus could not answer.
- **`executeWithBackoff`'s deletion is complete** — zero imports, guard test against
  re-introduction, no orphaned abstraction, removed options genuinely gone.
- **The per-SDK audit table is fully confirmed on all four axes**, including that the
  orchestrator's stripe extrapolation was correctly refuted against installed source.
- **`cockatiel` confinement is real** — one import site, absent from core's manifest,
  `PASS_THROUGH_BREAKER` is a genuine second implementation proving the port is not
  library-shaped.
- **The 401-storm departure from every reference implementation is pinned at three levels**
  (mutant M3 killed 7), and deadline-vs-disconnect is covered in both orderings.

## Four false claims in the implementation summary — all the orchestrator's, all corrected

Corrected in `44e509b1` and `8d28eb3a` rather than argued away: per-tenant keying overstated;
`app.ts` growth understated 3× (+19 vs the real +63, from a mid-milestone snapshot read as a
baseline); the Goal-metric verification presented as settled when the single passing run was
~36% luck; and one assertion listed as substantive that mutation proved to be a presence check.
The pattern: measurements taken at the wrong moment, or inherited from a report, reported as
if taken first-hand.

## Pre-existing, not this milestone's — attribution established, not assumed

- The integration lane is not repeatable: FK violations from a `TRUNCATE` landing mid-seed.
  `seed-corpus.ts` is untouched in the span and the pre-M3 `answers-pg.integration.test.ts`
  flakes at the same ~33%. Reopened **#105** with repro; filed **#146**.
- The unidentified core-lane flake is **identified**: `vector-retriever.integration.test.ts >
  integration_uses_hnsw_index_under_seqscan_off`, last touched 2026-06-23. It is the same test
  proven pre-existing during M2 via a worktree.
- Two flaky `connectors.contract.test.ts` tests: **#144**.

**Method note for future reviews:** integration runs MUST use
`--config vitest.integration.config.ts`. A bare `vitest run <file>` uses the default config and
manufactures truncate/FK races. Two reviewers hit this and discarded the runs; the brief I wrote
contained the wrong invocation.

## Fix list, ordered

1. **BLOCKER** — pass `logger` in `server.ts:172` (one line), and add the test the fix lacks.
2. Re-throw `BreakerOpenError` in `hybrid-retriever.ts:46` so an open circuit stops reading as 422.
3. Thread `workspaceId` through `llm-grader.ts:63,89` and `llm-query-rewriter.ts:27`.
4. Bound the parked caller in the ingest path — a deadline, `expireInSeconds`, or
   `clientOptions.timeout`.
5. Make the fail-open branch reachable, or delete it and say the guard fails closed on its own bug.
6. Declare 429 on `/v1/retrievals` in OpenAPI; derive `Retry-After` from the configured cooldown.
7. Strengthen the shed-metric assertion so mutant M5 dies.
8. Document the sampling window's time-blindness, or add a time bound.

## Handoff

`NEEDS_FIXES` → `/implement` for the batch, then `/review` **once** over it
(`cycle-review § Anti-patterns`).
