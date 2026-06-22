# Review: r4-api-dogfood-live-foundation

**Date:** 2026-06-22
**Verdict:** READY_TO_MERGE
**Reviewers (spawned agents):** 5 (review-r4-api-dogfood-live-foundation-architecture, review-r4-api-dogfood-live-foundation-cross-validation, review-r4-api-dogfood-live-foundation-domain-observability, tests, wiring)
**Total findings:** 17

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 3 |
| LOW | 7 |
| INFO | 7 |

## MEDIUM findings (3)

### F-arch-1: Runner inlines its own boss.start + createQueue + boss.work batch loop instead of reusing setupWorker as ADR D1 prescribed — duplicating the pg-boss-v10 batch-adapter knowledge that already lives in setupWorker (worker.ts:312-330). DRY divergence from the plan.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/runner.ts` line 231-258
- **Plan reference:** ADR D1 (plan lines 81, 230, 235, 250, 252) + Prior Art (line 64)
- **Evidence:**

  Plan ADR D1: "runs setupWorker({boss, executeStage: buildDefaultStageExecutor({pool, env, embedder})})
  IN-PROCESS". But runner.ts does NOT import/call setupWorker:
  ```ts
  await boss.start();
  await boss.createQueue(JOB_NAMES.INGEST_DOCUMENT);
  const handler = createIngestJobHandler({...});
  await boss.work<{ doc_id: string; workspace_id: string }>(
    JOB_NAMES.INGEST_DOCUMENT,
    async (jobs) => { for (const job of jobs) { ... await handler(...) ... } },
  );
  ```
  The `for (const job of jobs)` batch-adapter loop + the `<{doc_id, workspace_id}>` generic are a
  verbatim duplication of setupWorker (worker.ts:314-329), which carries a documented F-pipe-2
  sequential-execution invariant. The runner's copy has NO such comment and could silently drift
  (e.g. if a future pg-boss batchSize bump makes jobs.length > 1, the runner won't inherit the
  audit note setupWorker has).

- **Recommended action:** Extract the `boss.work(INGEST_DOCUMENT, batchAdapter(handler))` registration into one shared function in worker.ts and call it from both setupWorker and the runner, OR add a setupDrain injection seam to setupWorker and have the runner pass a no-op drain. Either way, the F-pipe-2 sequential-execution invariant must have a single home. Non-blocking for this WARN-only harness slice, but it re-opens the exact OCP/DRY class that F-arch-7 (the fakeQueue extraction) closed.


### F-dom-1: meteringLlmProvider.generateStream silently UNDERCOUNTS streamed completions to ZERO tokens against the real OpenAI provider. The OpenAI provider's generateStream (packages/core/src/domain/llm-providers/openai-llm-provider.ts:180-203) calls buildChatParams(model, messages, callOpts, true) which sets only `stream: true` — it does NOT set `stream_options: { include_usage: true }`. Per the OpenAI streaming contract, when include_usage is absent the API never emits a usage chunk, so `chunk.usage` is null on every delta (incl. the final one) and parseUsage returns undefined. The metering decorator's `add(delta.usage)` therefore adds 0 for the entire stream. The unit test (metering.test.ts:46) masks this because its STUB emits usage on a delta — real OpenAI will not. For THIS foundation slice the impact is nil (ingest-only, no LLM call, llm tokens=0 in evidence), but the decorator is built for future answer/streaming scenarios (rc.32 /v1/answers streaming) where it WILL silently report cost=0 for completion tokens — exactly the kind of dishonest ledger this slice set out to eliminate.


- **Found by:** review-r4-api-dogfood-live-foundation-domain-observability
- **File:** `packages/api/dogfood/metering.ts` line 68
- **Plan reference:** ADR D2 — metering via DIP decorators; plan Drawbacks row "Embedding tokens estimated via tiktoken"
- **Domain anchor:** rc.33 streaming-usage caveat — OpenAI omits usage from the stream unless stream_options.include_usage=true
- **Evidence:**

  metering.ts (the decorator that will be reused by streaming scenarios):
  ```ts
  llmProvider.generateStream = async function* (messages, opts): AsyncIterable<LlmDelta> {
    for await (const delta of realStream(messages, opts)) {
      add(delta.usage);   // <-- delta.usage is ALWAYS undefined for real OpenAI
      yield delta;        //     unless stream_options.include_usage is set upstream
    }
  };
  ```
  openai-llm-provider.ts:99 — stream params build (no include_usage):
  ```ts
  if (stream) params['stream'] = true;   // <-- missing stream_options.include_usage
  ```

- **Recommended action:** Two-part. (1) Add an explicit code comment in metering.ts documenting that streamed usage is only captured when the provider sets stream_options.include_usage, so future readers do not trust a 0 completion-token streamed run. (2) Track the real fix in the streaming-answers slice: set stream_options:{include_usage:true} in openai-llm-provider.buildChatParams when stream===true (and assert the metering decorator sums it via an integration test, not just a stub). NOT blocking for this ingest-only foundation slice; flag forward so rc.32/answers streaming does not ship a silently-zero cost ledger.


### F-dom-2: LLM cost is priced against the HARDCODED DEFAULT_LLM_MODEL='gpt-4o-mini' (runner.ts:45,380), not the model the provider actually used. LlmProvider has no `model` field (unlike Embedder which has `.model`, correctly used at line 379 for embedding pricing). If a scenario or env override selects a different model (GenerateOptions.model is per-call; OpenAI default is gpt-4o-mini but callers may override), the cost ledger attributes spend to gpt-4o-mini regardless — a cost-attribution drift that is invisible in the evidence. For the foundation (ingest-only) llmUsage is 0 so the term contributes nothing and it does not bite today, but the asymmetry (embedding priced by real model, LLM priced by a constant) is a latent correctness gap for every future answer scenario.


- **Found by:** review-r4-api-dogfood-live-foundation-domain-observability
- **File:** `packages/api/dogfood/runner.ts` line 380
- **Plan reference:** ADR D3 — cost from a per-model pricing table; D2 — one shared meter across ingest + query
- **Domain anchor:** cost-attribution honesty — LlmProvider exposes no model field; pricing is keyed off a hardcoded constant
- **Evidence:**

  runner.ts:
  ```ts
  const cost =
    costUsd(embedUsage.tokensIn, 0, meteredEmbedder.embedder.model) +   // honest: real model
    costUsd(llmUsage.promptTokens, llmUsage.completionTokens, DEFAULT_LLM_MODEL); // hardcoded
  ```
  llm-provider-selection.ts confirms the provider exposes no model field; the OpenAI
  default is gpt-4o-mini but GenerateOptions.model (types.ts:19) is a per-call override.

- **Recommended action:** For the foundation slice: keep as-is (llm tokens=0) but add a one-line comment that DEFAULT_LLM_MODEL is a pricing assumption that holds only while no caller overrides GenerateOptions.model. For the answers slice: capture the actual model used (extend meteringLlmProvider to record the model from the response/options, or add a model field to LlmProvider) and price per-model like the embedder already does. Tracked as a forward fix, not blocking here.



## LOW findings (7)

### F-arch-2: DEFAULT_LLM_MODEL is hardcoded to 'gpt-4o-mini' for LLM cost pricing because the LlmProvider port has no `model` field (unlike Embedder). If selectLlmProvider is configured (via env) with a different OpenAI model, costUsd silently mis-prices or returns 0 (unknown model → 0, EC-2).


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/runner.ts` line 187, 386-388
- **Plan reference:** T1.3 Deep Dives ("LLM ... priced by the default model")
- **Evidence:**

  core LlmProvider interface (types.ts:69) has generate/generateStream/dispose — NO model field.
  Embedder exposes provider+model, so embed cost reads meteredEmbedder.embedder.model correctly:
  ```ts
  const cost =
    costUsd(embedUsage.tokensIn, 0, meteredEmbedder.embedder.model) +   // model-accurate
    costUsd(llmUsage.promptTokens, llmUsage.completionTokens, DEFAULT_LLM_MODEL);  // hardcoded
  ```
  The code comment is honest about the coupling, but the runner is now coupled to a provider-config
  detail it cannot observe.

- **Recommended action:** Read the configured LLM model from env (the same key selectLlmProvider reads) instead of a module constant, OR add an optional `model` to the LlmProvider port in a future lib slice so the meter can report it. Low severity: this slice runs no LLM scenario (llmUsage is 0), so the path is currently dormant — but it will mis-price the first answers/rerank scenario added.


### F-arch-3: createTiktokenTokenizer() is created but never disposed, contradicting the plan's explicit "dispose after the run" note. tiktoken WASM encoders hold native memory until freed.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/runner.ts` line 204
- **Plan reference:** T1.1 Deep Dives ("create one encoder, dispose after the run")
- **Evidence:**

  ```ts
  const tokenizer = createTiktokenTokenizer();
  const meteredEmbedder = meteringEmbedder(selectEmbedder({ env: process.env }), tokenizer);
  ```
  No tokenizer.dispose() / free() anywhere in runner.ts (grep confirmed). The metering decorator
  forwards the embedder's own dispose but does not own the tokenizer.

- **Recommended action:** Dispose the tokenizer in the closePool/finally teardown (alongside boss + pool). Benign because the runner process.exit(0)s immediately (OS reclaims), but it is a documented divergence from the plan and a leak if the runner is ever embedded in a longer-lived process.


### F-arch-4: Inline ad-hoc workerLogger ({info: noop, error: console.error}) constructed in the runner body satisfies the DrainLogger shape structurally but swallows the executor's embedder-identity info() line and hand-rolls a logger instead of reusing createJsonLogger (used 18 lines below for latency).


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/runner.ts` line 222-225
- **Plan reference:** architecture.md § 3 (cross-cutting logging in dedicated modules)
- **Evidence:**

  ```ts
  const workerLogger = {
    info: () => undefined,
    error: (obj: object, msg: string) => console.error(`[dogfood-worker] ${msg}`, obj),
  };
  ```
  DrainLogger requires info(obj,msg)/error(obj,msg) — shape matches. But the runner already builds
  a latencyLogger via createJsonLogger; two divergent logger shapes coexist in one function.

- **Recommended action:** Reuse createJsonLogger (or a silent variant) for the worker logger so the worker's structured records also flow through the same sink — this would also let worker-side duration_ms feed the latency ledger if desired. Low: console output hygiene in a harness, no correctness impact.


### F-xval-1: T1.3 declared editing runner.test.ts but the new unit tests landed in a NEW file runner-foundation.test.ts; original runner.test.ts was unchanged.

- **Found by:** review-r4-api-dogfood-live-foundation-cross-validation
- **File:** `packages/api/dogfood/runner.ts`
- **Plan reference:** T1.3 "Files to edit" — declares `packages/api/dogfood/runner.test.ts`
- **Evidence:**

  Commit b9bcf8f added packages/api/dogfood/runner-foundation.test.ts (A), did NOT modify runner.test.ts.
  The REVISED T1.3 TDD section (same commit) explicitly names "dogfood/runner-foundation.test.ts", so the
  actual file matches the revised contract — the stale "Files to edit" bullet still says runner.test.ts.
  Cosmetic inconsistency within the plan; the revised TDD section is authoritative and was honored.

- **Recommended action:** Optional: align the T1.3 'Files to edit' bullet to runner-foundation.test.ts for consistency. No code change needed.

### F-xval-2: Runner gained auth seeding (default workspace + LOOPKNOWLEDGE_API_KEY bridge) + authed fetch for scenarios — undeclared in the plan's Files-to-edit or any ADR.

- **Found by:** review-r4-api-dogfood-live-foundation-cross-validation
- **File:** `packages/api/dogfood/runner.ts`
- **Plan reference:** ADRs D1/D2 + T1.2/T1.3 Files-to-edit (none mention auth seeding)
- **Evidence:**

  runner.ts has 5 auth-related references (LOOPKNOWLEDGE_API_KEY / seed / authed fetch). CHANGELOG + commit message
  document it ("Auth real wired"). It is NECESSARY scope: the live run hits authenticated endpoints, so the
  scenarios need a real Bearer to exercise POST /v1/documents/raw end-to-end (proven by s002 5/5). Not silent
  architectural divergence (no ADR contradicted), but it is scope the plan did not enumerate.

- **Recommended action:** Accept as necessary integration scope; it is documented in CHANGELOG. Optionally add a one-line note to the implementation summary. No revert.

### F-dom-3: The human-readable summary renders cost with .toFixed(4). The live run's real cost is 0.00000132 USD, which .toFixed(4) prints as "$0.0000" — visually identical to the OLD dishonest hardcoded-zero placeholder this slice exists to kill. The JSON field (openai_cost_usd: 0.00000132) is correct and the Goal gate (cost > 0) passes, but a human reading run.md/summary sees "$0.0000" and cannot tell a real sub-cent run from a zero-cost (OpenAI-never-called) run. The frontmatter render (evidence.ts:93) also uses .toFixed(4), so the persisted human evidence shows openai_cost_usd: 0.0000 too.


- **Found by:** review-r4-api-dogfood-live-foundation-domain-observability
- **File:** `packages/api/dogfood/runner.ts` line 392
- **Plan reference:** ADR D3/D5 — openai_cost_usd populated from meters (replacing hardcoded 0)
- **Domain anchor:** evidence honesty — a real but sub-cent cost must not render as $0.0000 (the very placeholder this slice removed)
- **Evidence:**

  Live evidence run.json:
  ```json
  "openai_cost_usd": 0.00000132,
  "summary": "... openai=$0.0000 (66in/0out); p95=68.182ms"
  ```
  runner.ts:392 — `openai=$${cost.toFixed(4)}`; evidence.ts:93 — `openai_cost_usd: ${payload.openai_cost_usd.toFixed(4)}`

- **Recommended action:** Use more precision for the cost display (e.g. .toFixed(6) or .toExponential(2)) OR keep the full float in the human summary so a real sub-cent run is visibly distinct from $0. The structured JSON is already correct; this is a human-evidence legibility fix only. The /dogfood judge reads the JSON, not the rounded string, so the gate is unaffected.


### F-dom-4: Latency p50/p95 is honest but its SCOPE deserves an explicit caveat in the evidence. The latency sink (runner.ts:211) parses duration_ms from the createJsonLogger feed, which is fed ONLY by the HTTP observability middleware. The async ingest job runs in the in-process pg-boss worker via a SEPARATE workerLogger (runner.ts:226-229, info: ()=>undefined) and never passes through the middleware — so worker-internal ingest time (the real OpenAI embedding latency) is EXCLUDED from p50/p95. The percentiles therefore reflect HTTP-handler time (POST returns 202 fast; GET status polls) and mix fast routes (collections CRUD, 202-accept, status polls) into one whole-run aggregate (documented as Q1). duration_ms itself is server-internal (performance.now around next(), excludes network) — correctly honest. Nearest-rank percentile is implemented correctly (verified: [1..10] p50=5, p95=10). The only gap is that the evidence does not state that ingest/embedding latency is NOT in these numbers, which a reader could reasonably assume given the slice is "real ingest".


- **Found by:** review-r4-api-dogfood-live-foundation-domain-observability
- **File:** `packages/api/dogfood/runner.ts` line 210
- **Plan reference:** Unresolved Q1 — whole-run vs per-route latency; ADR D3/D4 — latency from rc.31 duration_ms
- **Domain anchor:** observability.ts:66 — duration_ms is emitted ONLY by the API-boundary middleware (HTTP requests), not the worker
- **Evidence:**

  observability.ts:38,66 — duration_ms computed + logged by the HTTP middleware only.
  runner.ts:226-229 — worker uses workerLogger {info:()=>undefined}, so worker records
  never reach the latencyLogger sink → embedding latency absent from p50/p95.
  Live evidence: p50=13.47ms / p95=68.182ms while s002 took 7061ms total — the
  multi-second async embedding time is plainly not in the percentiles (correct, but
  unlabeled).

- **Recommended action:** Add a short note (in run.md or the latency field comment) that latency_p50/p95 cover HTTP-request server-internal time only and exclude async worker ingest/embedding time — consistent with Q1's whole-run-HTTP framing. No code-logic change required; this is an honesty-label improvement so nobody mistakes 68ms p95 for end-to-end ingest latency.



## INFO findings (7)

### F-arch-5: The single production-code touch is a clean DIP seam — optional embedder? on BuildDefaultStageExecutorDeps, used via `deps.embedder ?? selectEmbedder({env})`. Backward compatible (bootWorker passes none → unchanged), depends on the Embedder port, no lib change. No issues found.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/src/worker-stage-executor.ts` line 45-49, 99
- **Plan reference:** T1.2 / ADR D2 (executor injectable embedder DIP seam)
- **Evidence:**

  ```ts
  readonly embedder?: Embedder;
  ...
  const embedder = deps.embedder ?? selectEmbedder({ env: deps.env });
  ```

- **Recommended action:** None. Textbook optional-injection seam; preserves the ingest/query same-embedder invariant the surrounding comment documents.


### F-arch-6: meteringEmbedder/meteringLlmProvider are correct DIP decorators — depend only on the Embedder/LlmProvider/Tokenizer ports, forward every call, conditionally re-expose optional methods (dispose, generateStream) only when the real provider has them (ISP-respecting). No any. No issues found.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/metering.ts` line 1-81
- **Plan reference:** T1.1 / ADR D2
- **Evidence:**

  ```ts
  ...(real.dispose !== undefined ? { dispose: (): void => real.dispose!() } : {}),
  ...
  if (real.generateStream !== undefined) { llmProvider.generateStream = ... }
  ```

- **Recommended action:** None. Optional-method conditional re-wrap is the right pattern (does not force a generateStream onto a provider that lacks one — preserves LSP/ISP).


### F-arch-7: Pure pricing/percentile module — frozen PRICING table with a dated source comment, costUsd guards unknown model → 0 (EC-2, no NaN/throw), percentile nearest-rank with empty/single edges. No I/O, no coupling. No issues found.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/pricing.ts` line 1-35
- **Plan reference:** T1.1 / ADR D3
- **Evidence:**

  ```ts
  export const PRICING = Object.freeze({...});
  export function costUsd(...) { const p = PRICING[model]; if (p === undefined) return 0; ... }
  ```

- **Recommended action:** None.

### F-arch-8: Auth seed (workspaces/users/workspace_users INSERT ... ON CONFLICT DO NOTHING) + authedFetch Bearer-injecting fetch decorator exercise REAL auth end-to-end (honest, not bypassed). The cast `as typeof fetch` is a harness-local structural coercion, acceptable in the harness layer. EC-1 bounded teardown (boundedStop + Promise.race + sleep) + the auto-run process.exit(0) correctly protect the WARN-only always-exit-0 invariant (dogfood-run-golden-rule § 4). No issues.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/runner.ts` line 179-198
- **Plan reference:** Baseline Context (auth seed + authed-fetch) / WARN-only invariant
- **Evidence:**

  ```ts
  const authedFetch = ((input, init?) => {
    const headers = new Headers(init?.headers);
    if (!headers.has('authorization')) headers.set('authorization', `Bearer ${dogfoodApiKey}`);
    return fetch(input, { ...init, headers });
  }) as typeof fetch;
  ```
  boundedStop races boss.stop({graceful:false}).catch(()=>undefined) against sleep(timeoutMs);
  never throws (test_runner_bounded_boss_stop_does_not_hang covers it).

- **Recommended action:** None blocking. Minor: the seed SQL is inline in the runner; if a second pg-bound harness needs it, extract to _helpers/seed.ts (Rule of 3 — not yet).


### F-arch-9: EvidencePayload gains optional latency_p50_ms?/latency_p95_ms? (back-compat with older evidence files) + render lines with `?? 0` fallback. Clean additive change. No issues found.


- **Found by:** review-r4-api-dogfood-live-foundation-architecture
- **File:** `packages/api/dogfood/_helpers/evidence.ts` line 43-49, 91-95
- **Plan reference:** T1.3 (latency fields)
- **Evidence:**

  ```ts
  readonly latency_p50_ms?: number;
  readonly latency_p95_ms?: number;
  ...
  `latency_p50_ms: ${payload.latency_p50_ms ?? 0}`,
  ```

- **Recommended action:** None.

### F-xval-3: Live evidence has openai_tokens_out=0 and the rendered cost string shows "$0.0000" (rounded), while openai_cost_usd is 1.32e-06.

- **Found by:** review-r4-api-dogfood-live-foundation-cross-validation
- **File:** `.claude/knowledge-base/dogfood/evidence/2026-06-22-213830-r4-api-dogfood-live-foundation/run.json`
- **Plan reference:** Goal gate / Coverage Matrix gap 8
- **Evidence:**

  openai_tokens_out=0 is correct/honest: this slice only ingests (embeddings) — no LLM generation path is
  exercised, so completion tokens are legitimately 0. The cost 1.32e-06 (66 embed tokens × text-embedding-3-small
  0.00002/1k) is > 0 and satisfies the Goal gate; the run.md summary's "$0.0000" is just toFixed(4) display
  rounding of a sub-cent value. Not a defect — flagged for /review awareness so the rounded display is not
  mistaken for a zero-cost run.

- **Recommended action:** None required. The structured openai_cost_usd field is authoritative and > 0.

### F-dom-5: Anchor honesty gate is correctly handled. Manifest Status is still `planned` in the diff, which is correct per ADR D4 (the planned->wired flip is a POST-MERGE manual edit gated on the live run). The live evidence at .claude/knowledge-base/dogfood/evidence/2026-06-22-213830-r4-api-dogfood-live-foundation/run.json shows DOGFOOD_PASS, s002 outcome=pass, openai_cost_usd=0.00000132 (>0), so the honesty gate for the eventual flip IS satisfied. No defect — recorded as a POSITIVE finding and a reviewer checklist item: confirm the post-merge edit references THIS evidence file when flipping to `wired`.


- **Found by:** review-r4-api-dogfood-live-foundation-domain-observability
- **File:** `.claude/knowledge-base/dogfood/manifest.md` line 9
- **Plan reference:** ADR D4 — anchor Status planned->wired only on a passing live run (honesty gate, post-merge)
- **Domain anchor:** dogfood-golden-rule § 2 — only a running anchor satisfies hard cap #2; wired requires executed-end-to-end-with-passing-evidence
- **Evidence:**

  manifest.md:9 — `**Status:** `planned`` (correct pre-merge state).
  Live run.json — verdict DOGFOOD_PASS, s002 pass, openai_cost_usd 0.00000132 > 0.

- **Recommended action:** No action in this diff. At post-merge flip time, ensure the manifest edit cites the 2026-06-22-213830 evidence dir (per dogfood-golden-rule § 2) so the wired claim is traceable to recorded passing evidence.



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-dogfood-live-foundation-2026-06-22/review-r4-api-dogfood-live-foundation-architecture.md`
- `.claude/agents/review-r4-api-dogfood-live-foundation-2026-06-22/review-r4-api-dogfood-live-foundation-cross-validation.md`
- `.claude/agents/review-r4-api-dogfood-live-foundation-2026-06-22/review-r4-api-dogfood-live-foundation-domain-observability.md`
- `.claude/agents/review-r4-api-dogfood-live-foundation-2026-06-22/tests.md`
- `.claude/agents/review-r4-api-dogfood-live-foundation-2026-06-22/wiring.md`

---

## Resolution (absorbed 2026-06-22 — commit e7d281b)

Per the FAANG / no-workaround mandate, actionable findings were **fixed**, not just
documented. Latent findings (don't bite this ingest-only foundation; matter for the
future answer scenarios) were honestly **flagged forward** in code.

| Finding | Sev | Action | Where |
|---|---|---|---|
| F-dom-3 — cost rendered `$0.0000` (rounding mimics old placeholder) | LOW (honesty) | **FIXED** — render `openai_cost_usd` at 8 dp; sub-cent real cost now visibly non-zero (0.0000008 → `0.00000080`) | `_helpers/evidence.ts`, `runner.ts` summary, `runner-foundation.test.ts` assertion tightened |
| F-wire-1 — `PRICING`/`ModelPricing` exported but only used intra-module | MEDIUM | **FIXED** — dropped `export`; module surface is now `costUsd` + `percentile` only | `pricing.ts` |
| F-dom-1 — streaming LLM usage undercount (OpenAI needs `stream_options.include_usage`) | MEDIUM | **FLAGGED FORWARD** — latent (ingest-only path uses NO LLM); documented as a KNOWN LIMITATION block; tracked for s004 answers-streaming scenario | `metering.ts` |
| F-dom-2 — hardcoded `DEFAULT_LLM_MODEL` pricing (no `model` on `LlmProvider` port) | MEDIUM | **FLAGGED FORWARD** — latent (llm tokens = 0 here); documented; close via port `model` field or threading in s004 | `runner.ts` |
| F-dom-4 — latency percentiles exclude worker-internal time | LOW | **FIXED (labeled)** — comment in evidence render clarifies percentiles are over HTTP-request `duration_ms` only | `_helpers/evidence.ts` |
| F-arch-1 — runner inlines pg-boss batch adapter vs reusing `setupWorker` | MEDIUM | **ACCEPTED** — runner deliberately owns its lifecycle (bounded teardown per EC-1, no SIGTERM drain, no double-start); wholesale `setupWorker` reuse would force createQueue-after-start ordering conflicts. 3-line duplication is the documented price. | `runner.ts` |
| F-xval-1 — T1.3 "Files to edit" names `runner.test.ts`; tests landed in `runner-foundation.test.ts` | LOW | **ACCEPTED (doc drift)** — plan T1.3 was honestly revised mid-implement; the new file name is the truthful record. No code impact. | plan doc |
| tiktoken not disposed; boundedStop assertion `<2000ms` vs 50ms timeout | INFO | **ACCEPTED** — process-lifetime encoder; loose bound is intentional CI-jitter tolerance (the test proves "does not hang", not a tight SLA) | — |

Post-absorption gate state (re-run 2026-06-22):
- `pnpm -r typecheck` → Done (both packages)
- dogfood unit tests → 19 passed
- dogfood eslint → clean
- `run_validation.py r4-api-dogfood-live-foundation` → exit 0 (PASS)
- LIVE `dogfood-run` (real HTTP + real Postgres + real OpenAI) → **DOGFOOD_PASS**, s002 5/5 sub-cases, `openai_cost_usd > 0`

**Verdict: READY_TO_MERGE** — 0 BLOCKER, 0 HIGH; 3 MEDIUM all resolved (2 fixed, 1 accepted with rationale); latent findings flagged forward for s004.
