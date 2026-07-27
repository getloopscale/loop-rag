# Discovery Plan: External-call resilience — circuit breaker, one retry layer, request deadline

> **Version 1.0** — ROADMAP-v9 `## M3` must close the audit's **consensus-level** (Nygard) gap: zero circuit
> breakers in the whole repository against ~20 external dependencies, nested retry layers (shared
> `executeWithBackoff` + vendor-SDK internal retries + per-connector retry loops), and a missing request
> deadline on `POST /v1/answers` while its SSE sibling already cancels upstream work. This discovery reads
> the prior art already cloned under `.claude/knowledge-base/references/` — **nango** (the only reference that
> actually ships hand-rolled circuit breakers, against the same 14-API connector problem), **stripe-node**
> (the canonical well-engineered API client: bounded retries, idempotency, `Retry-After`, max-attempt caps),
> **openai-node** / **anthropic-sdk** (the exact vendor retry behaviour M3 proposes to switch off), **bullmq**
> / **pg-boss** / **inngest-js** (job-runner retry semantics that in-call retry would nest under), and
> **mcp-typescript-sdk** (signal/timeout propagation). The blueprint it produces must let the M3 plan choose
> breaker **granularity**, **threshold-calibration method**, **retry-layer placement**, and **deadline
> propagation shape** from measured prior art rather than from a guess — the milestone's own Top Risk #1 is a
> mis-calibrated breaker that opens under normal load.

**Slug:** `v9-m3-external-call-resilience`
**Owner:** paulohenriquevn
**Created:** 2026-07-27
**Revised:** 2026-07-27 (v1.1 — absorbed MUST-FIX EC-1, EC-2, EC-3 from
`.claude/knowledge-base/reviews/v9-m3-external-call-resilience-edge-cases-2026-07-27.md`)
**Time budget:** 9.25h (per-project breakdown in ADR D1)

## Context

`ROADMAP-v9.md` § `## M3 — [ ] Resiliência das chamadas externas` is the milestone this discovery serves. Its
Definition of Done contains four findings from the 2026-07-25 Staff-level system-design audit
(`system-design-output/final_report.md`): **EST-6** (no circuit breaker anywhere), **EST-7** (`POST /v1/answers`
has no request deadline and does not propagate an abort signal, while `POST /v1/answers/stream` does),
**EST-8** (nested retry layers — the roadmap computes up to 9 upstream attempts per logical call), and
**EST-12** (the SDK at `packages/sdk/src/client.ts` has no default timeout; MCP does not pass a signal).
M3's declared dependency **M2** is already `[x]` (GraphRAG excision — the LLM extractor left with it), so the
external call-site census this discovery informs is the post-excision one.

Why discovery before planning: the milestone's own text names the trap. Top Risk #1 — *"breaker mal calibrado
abre sob carga normal e derruba disponibilidade — limiares saem de medida, não de chute"*. A plan that invents
`failureThreshold: 5` is exactly the failure this milestone is trying to prevent. Top Risk #2 — turning off
vendor-SDK retries *"pode perder tratamento específico de provider (ex.: `Retry-After` da OpenAI)"* — cannot be
assessed without reading what those SDKs' retry code actually does. Both risks are answerable only by reading
prior art, which is what `cycle-discover` exists for.

### Re-verified repository baseline (input, not a research question — see ADR D4)

Measured directly on `develop` on 2026-07-27. Where it **corrects** the roadmap text, that is flagged — the
blueprint's applicability framing must use these numbers, not the roadmap's.

| Fact | Measured | vs roadmap/audit |
|---|---|---|
| Circuit breakers in source | **0** — the token appears only in prose (`ROADMAP-v9.md`, `CHANGELOG.md`, `.claude/rules/error-handling.md`, the audit). No `opossum`/`cockatiel` in any `package.json` | confirms EST-6 |
| `executeWithBackoff` production importers | **4** (`anthropic-llm-provider.ts:19`, `openai-llm-provider.ts:33`, `cohere-embedder.ts:15`, `openai-embedder.ts:33`) | **corrects** the "6 files" figure — the transcription provider does not use it |
| `executeWithBackoff` policy | `maxRetries` default 3 = **total attempts**; full jitter over `[0, backoff)`; **no `Retry-After`**; **no status filter** (a 401 is retried 3×); **no total deadline** | audit did not record the missing status filter |
| Retry-layer count | **4**, not 3: `executeWithBackoff`, vendor-SDK internal retries, per-connector loops, **and** pg-boss job retries | the roadmap counts 2 |
| Connectors with their own retry loop | **4** — slack `:94`, jira `:37`, confluence `:38`, microsoft365 `:92`, all `maxRetries ?? 4`, all honoring `Retry-After` | **not mentioned in the roadmap at all** |
| Connectors with **no** retry | **9** — box, dropbox, github, gmail, google-drive, notion, salesforce, zendesk, web-crawler: a 429 fails the sync immediately | **new** — the gap is asymmetric, not uniform |
| Vendor SDK config | 4 of 5 construction sites set **neither** `maxRetries` **nor** `timeout` (SDK default 2 retries applies); only `openai-transcription-provider.ts:109-110` sets both | roadmap implies `maxRetries` is configured |
| External call sites | **27** non-test files, ~17 distinct provider families; the `*-client.ts` layer is the real `fetch` chokepoint | roadmap says ~20 |
| Abort asymmetry (EST-7) | confirmed: `answers-stream.ts:169-170,184` uses its **own** `AbortController` + `stream.onAbort`; `answers.ts` has zero abort tokens. **`c.req.raw.signal` is used nowhere in the repo** | **corrects** the roadmap's "não propaga `c.req.raw.signal`" framing — neither route uses it |
| SDK client (EST-12) | no default timeout (confirmed); but the SDK **does** honor `Retry-After` (capped 60s), filters retryable statuses, and forces `maxRetries=0` for non-idempotent verbs — its policy is **strictly better than core's** | **new**: the correct policy already exists in-repo, unreused by core |
| Metrics primitive | none. The only counter convention is a module-level mutable object (`element-ingest.ts:17-21`); `@opentelemetry/api` is imported for **traces only** | **new**: M3's metric DoD has no existing primitive to follow |
| `maxRetries` semantics | **collides across packages**: total-attempts in core vs retries-after-first in the SDK | **new**: any unified config will silently mis-tune one |
| Streaming paths | `generateStream()` is **not** wrapped by `executeWithBackoff` — the longest, most expensive call has zero retry | **new** |
| pg-boss send options | `webhook_delivery` fully tuned (`queue.ts:93-101`); `ingest_document` deliberately `retryLimit: 0`; `connector_sync` passes **no options** (`connectors.ts:612`) → library defaults | confirms the roadmap |

Project rules that constrain any pattern this blueprint recommends:

- `.claude/rules/architecture.md` § 2 (Dependency Inversion) — a breaker is infrastructure; the domain must not
  import a concrete breaker library. Any borrowed pattern must land behind a domain-declared interface with the
  composition root wiring the concrete, per § 1 ("Composition root is at the top").
- `.claude/rules/error-handling.md` § 2 — *"Distinguish **recoverable** from **unrecoverable**. External-API
  timeout → retry with backoff. Business-rule violation → fail immediately, no retry."* A breaker that counts
  4xx validation errors as failures violates this rule; the blueprint must record how references classify.
- `.claude/rules/testing.md` § 4.1 (edge vs negative cases) — the M3 DoD explicitly says *"não basta existir a
  classe"*: the breaker must be **proven** to open and half-open. That is a negative-case obligation, and this
  discovery must find how references write that test deterministically (without `sleep`).
- `.claude/rules/parsimony-ladder.md` rungs 2–4 — "does a maintained dependency already do this?" must be
  answered with evidence before any hand-rolled breaker is written. Rung 4 (reuse an already-installed dep)
  applies too.
- `.claude/rules/deps-audit-golden-rule.md` § 6 — the criteria a candidate breaker library must survive
  (release recency, issue responsiveness, licence, transitive tree) before M3 may adopt it.

## Objective

Produce a blueprint that lets the M3 implementation plan choose — with cited prior art on both sides of every
fork — the breaker **granularity**, the **threshold-calibration method**, the **retry-layer placement**, the
**retry × breaker × deadline composition order**, and the **observability surface**, without inventing a single
number.

Measurable success criteria for the blueprint:

- [ ] All research questions in this plan answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] Every fork where the references **disagree** is recorded as a trade-off with both sides cited — never
      collapsed into a single recommendation (per this plan's ADR D3)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/nango/` | `packages/webhooks/lib/`, `packages/logs/lib/storage/`, `packages/shared/lib/services/proxy/`, `packages/utils/lib/` | The **only** reference that ships working circuit breakers (`packages/webhooks/lib/circuitBreaker.ts`, `packages/logs/lib/storage/circuitBreaker.ts`) *and* faces the same many-external-APIs connector problem. Highest-value source for granularity, thresholds and breaker tests. |
| `.claude/knowledge-base/references/stripe-node/` | `src/RequestSender.ts`, `src/stripe.core.ts`, `src/Types.ts`, `test/RequestSender.spec.ts` | Canonical well-engineered API client: bounded retry policy, `Retry-After`, max-attempt cap, idempotency keys, timeouts — and a deterministic retry test suite. |
| `.claude/knowledge-base/references/openai-node/` | `src/client.ts`, `src/internal/request-options.ts` | The exact vendor retry that M3's DoD proposes to disable (`maxRetries:0`). Reading it is the only way to price Top Risk #2. |
| `.claude/knowledge-base/references/anthropic-sdk/` | `src/client.ts`, `src/internal/utils/backoff.ts`, `src/internal/request-options.ts` | Second vendor SDK on the same path; `internal/utils/backoff.ts` isolates the jitter/backoff maths for direct comparison against our `executeWithBackoff`. |
| `.claude/knowledge-base/references/bullmq/` | `src/classes/backoffs.ts`, `src/interfaces/backoff-options.ts`, `src/types/backoff-strategy.ts` | Job-runner retry semantics — the outer layer any in-call retry would nest under. |
| `.claude/knowledge-base/references/pg-boss/` | `src/manager.ts`, `src/attorney.ts`, `src/types.ts`, `docs/` | The queue **we actually run**. Its declared retry contract bounds what M3 may add inside a job. |
| `.claude/knowledge-base/references/inngest-js/` | `packages/inngest/src/test/integration/retry.test.ts`, `packages/inngest/src/test/integration/retryAfterError.test.ts` | Durable-execution framing of `Retry-After` and of retry-count assertions in tests. |
| `.claude/knowledge-base/references/mcp-typescript-sdk/` | `src/shared/protocol.ts` | Signal/timeout propagation across an RPC boundary — the MCP half of EST-12. |
| `.claude/knowledge-base/references/composio/` | `ts/packages/core/` | Second connector-platform datapoint for the granularity question (per-provider vs per-connection isolation). |
| `.claude/knowledge-base/references/superglue/` | `packages/core/` | Third connector-platform datapoint; also a negative datapoint if no breaker is found (recording absence is a first-class result per ADR D3). |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/*/node_modules/` | Vendored transitive trees — not the reference's own design. |
| `.claude/knowledge-base/references/*/docs/`, `*/examples/`, `*/CHANGELOG.md` (except `pg-boss/docs/`) | Marketing/tutorial prose; source is the source of truth. `pg-boss/docs/` is the exception because its retry contract is documented rather than only implemented. |
| `.claude/knowledge-base/references/stripe-node/src/resources/` | Generated per-endpoint resource files; the retry/transport logic lives in `RequestSender.ts`. |
| `.claude/knowledge-base/references/nango/packages/{cli,scheduler,orchestrator}/` | Nango's own job scheduler — a different problem (task scheduling) than external-call resilience; `pg-boss` covers our queue side. |
| `.claude/knowledge-base/references/{graphrag,hipporag,lightrag,r2r,langgraph,llama-index,anythingllm,cocoindex}/` | Retrieval/RAG references — irrelevant to M3's resilience surface. Excluded to protect the time budget. |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source. Web sources allowed only per `.claude/rules/discover-web-allowlist.txt`. |
| **Writing any resilience code in this repo** | `cycle-discover` § Anti-patterns — "Discovery that turns into implementation". The output is a document. |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** nango 3h · stripe-node 2h · openai-node + anthropic-sdk 1.5h (combined — same question, two
datapoints) · bullmq + pg-boss + inngest-js 1.5h (combined) · superglue 0.5h (named Q1 source) ·
mcp-typescript-sdk 0.5h · composio 0.25h (null-result confirmation only). Total 9.25h.

**Revision v1.1 (EC-2):** superglue was originally budgeted jointly with composio at 0.5h as a breadth-only
corroborator expected to return a null result. Executing the Q1 Fase A grep showed superglue actually ships a
**third, materially different breaker** —
`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:63,181-182`
uses `consecutiveFailures >= 3 → "disabled"`, persisted per-org, with **no half-open and no auto-recovery
timer** (reset happens only on a manual test at `:270`). It is promoted to a named Q1 source with its own
0.5h; composio keeps 0.25h purely to confirm its null result.

**Rationale:** nango gets the largest slice because it is the only reference with a *working* circuit breaker
against a *many-external-API* surface — it is the single closest analog to theo-rag's ~20 dependencies, and it
carries the answer to three of the nine questions (granularity, thresholds, breaker tests). stripe-node gets
second-largest because its retry/timeout policy is the industry reference and it has the deterministic test
suite the M3 DoD needs. The vendor SDKs are budgeted jointly because Q2 asks the same question of both, and the
answer is a comparison, not two independent reads. composio/superglue get a deliberately small breadth-only
budget: they are corroboration datapoints for granularity, and a *null* result there ("no breaker found") is
itself a finding (see D3), so a deep dive is not warranted.

**Alternatives considered:** (a) equal split across all ten projects — rejected: it would spend as much on
superglue's corroboration as on nango's primary evidence, and the question distribution is not uniform;
(b) nango-only deep dive — rejected: it would give a single-source answer on granularity and thresholds, which
violates `cycle-discover` § Anti-patterns ("Stopping at one source. A blueprint needs ≥ 2 independent
references") and this plan's own two-source rule (D3); (c) no time budget — rejected: the halt-loop needs a
per-project stop condition or it cannot terminate honestly.

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3
consecutive retries with different query variants (e.g., pattern → kind-based → alternate path → broader
scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next.
Do NOT pad with unrelated hotspots from a different question's scope.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still
pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue
with the next project. If every remaining project is in the same state (every question either `done` or
honestly `blocked`), emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest
blocked-questions report. Never emit `BLUEPRINT_COMPLETE` from a state with blocked questions.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED
with reason is required (Unbreakable Rule 3).

**Consequences:** the blueprint may ship with composio/superglue questions BLOCKED on budget without
invalidating the nango+stripe core, because D3 requires two sources *per claim*, not two sources per project.

### D2 — Investigation depth: read breaker/retry/timeout modules end-to-end; grep-only elsewhere

**Decision:** Files whose whole purpose is resilience — `nango/packages/webhooks/lib/circuitBreaker.ts`,
`nango/packages/logs/lib/storage/circuitBreaker.ts`, `nango/packages/shared/lib/services/proxy/retry.ts`,
`nango/packages/utils/lib/retry.ts`, `stripe-node/src/RequestSender.ts`,
`anthropic-sdk/src/internal/utils/backoff.ts`, `bullmq/src/classes/backoffs.ts` — are read **end-to-end**,
including comments, because the *rationale* for a threshold usually lives in a comment and never in a grep hit.
Everything else (client constructors, request-options, protocol.ts, composio/superglue) is Fase-A grepped and
only the hit neighbourhoods are read.

**Rationale:** the milestone's Top Risk #1 is a threshold chosen from a guess. The provenance of a threshold —
"why 5 and not 20?" — is exactly the kind of intent that a symbol-level grep discards and a full read
preserves. Reading everything end-to-end would blow the 9h budget across ten repos; grepping everything would
answer *what* the thresholds are and never *why*, which is the question that matters here.

**Alternatives considered:** (a) grep-only everywhere — rejected: it cannot recover threshold rationale, which
is this discovery's highest-value output; (b) read everything end-to-end — rejected on budget (nango alone is a
multi-hundred-file monorepo); (c) read only tests — rejected: tests show asserted behaviour but not the
production defaults or their justification.

**Consequences:** claims about the seven fully-read files may cite intent and comments; claims about
grep-scoped files are limited to observable code and must be labelled as such in the blueprint.

### D3 — Two independent sources per claim; recorded absence is a first-class result

**Decision:** Every normative claim in the blueprint ("references bound retries at N attempts", "breakers are
scoped per X") requires **two independent reference projects** cited with `path:line`. A claim supported by one
project is written as *"observed only in `<project>`"* and explicitly flagged single-source. Where the
references **disagree**, the blueprint records the disagreement and both rationales — it does NOT pick a winner
and present it as consensus. Where prior art is **absent** ("no reference declares a breaker library"), the
absence is recorded as a finding with the search that established it, never filled with plausible invention.

**Rationale:** `cycle-discover` § Anti-patterns forbids single-source blueprints; `cycle-judge-codex` § Hard
gates names `feedback_never_single_source_evidence` as an unbreakable rule of this ecosystem; and Unbreakable
Rule 3 (Honestidade Extrema) makes "not found" a mandatory answer shape rather than an embarrassment. This M3
blueprint will be built on directly — a fabricated pattern here becomes production code.

**Alternatives considered:** (a) single-source claims allowed when the source is authoritative (e.g., "stripe
does it, that settles it") — rejected: authority is not corroboration, and stripe's constraints (payments,
idempotent by construction) differ from ours (LLM calls, expensive and non-idempotent); (b) silently omitting
questions with no prior art — rejected: an omission reads as "not investigated", whereas a recorded null result
tells the M3 plan that it must decide without prior art and say so.

**Consequences:** the blueprint will be longer and will contain explicit "single-source" and "not found"
labels. Downstream `/to-plan` must treat any single-source or not-found item as a decision requiring its own
ADR rather than as settled prior art.

### D4 — Repository baseline is INPUT, not a research question

**Decision:** The measured state of `theo-rag` itself (zero breakers; `executeWithBackoff` at
`packages/core/src/domain/embedders/_internal/execute-with-backoff.ts`; vendor SDK retries; per-connector
retry loops; the `/v1/answers` vs `/v1/answers/stream` abort asymmetry; the SDK's absent default timeout) is
carried into this discovery as **given context** and is re-verified by direct repo inspection outside the
question budget. No research question is spent re-deriving it.

**Rationale:** the question budget is 5–10 (`check_plan_completeness.py:27-29`) and every slot spent
re-measuring our own repo is a slot not spent on prior art — which is the only thing `cycle-discover` can
produce and `/to-plan` cannot. `.claude/rules/parsimony-ladder.md` rung 1 applies to research questions too:
the cheapest question is the one you do not ask.

**Alternatives considered:** (a) spend one question on the repo census — rejected: it consumes 1/9 of the
budget for a `grep` any implementer can run; (b) trust the baseline without re-verification — rejected: a
baseline that is wrong would silently invalidate the blueprint's recommendations, so it is re-verified, just
not as a *research question*.

**Consequences:** the blueprint's `## Prior art` sections cite references only; repo facts appear in the
`## Applicability to theo-rag` framing and are labelled as such, so `check_reference_citations.py` scoring is
not diluted by repo paths.

### D5 — Accepted risks recorded rather than fixed (v1.1, from EC-8 / EC-9)

**Decision:** Two risks surfaced by `/discover-edge-cases` are **accepted and recorded** rather than fixed by a
plan change. (a) **Clone drift** — reference citations are `path:line` against un-pinned working trees; the
mitigation is that the blueprint header records the SHAs read: nango `36e6462`, stripe-node `b8e8c23`,
openai-node `7c35bcd`, anthropic-sdk `ab700dc`, superglue `93ca941`, composio `a3e58a4`, pg-boss `2f44efd`,
bullmq `3fe7cb1`, inngest-js `f126ac7`, mcp-typescript-sdk `e12cbd7`. (b) **Applicability gap** — every breaker
found in the prior art guards a *cheap, fast, safely-repeatable* call (webhook delivery, log shipping, Slack
notification). theo-rag's protected calls are LLM completions and embeddings: seconds-to-minutes, metered per
token, and non-idempotent. **No in-scope reference answers "how do you probe safely in half-open when the probe
costs money and cannot be repeated".** The blueprint MUST carry this as a named applicability caveat on every
threshold it reports.

**Rationale:** (a) is neutralised by a one-line blueprint header, so spending a plan revision on it is
disproportionate (KISS, `.claude/rules/parsimony-ladder.md` rung 5). (b) cannot be fixed inside this plan at
all: closing it would require adding a reference project, which `/discover-edge-cases` § Anti-patterns #1
explicitly forbids and which would breach the D1 budget. Recording the gap honestly is the correct outcome
under Unbreakable Rule 3 — an unnamed applicability gap is how webhook-calibrated thresholds silently become
LLM-call thresholds, which is precisely M3's Top Risk #1.

**Alternatives considered:** for (a), pinning the clones by checking out fixed SHAs — rejected: it mutates the
shared read-only reference zone that `hooks/boundary-check.sh` guards, for a risk a header line already
covers. For (b), adding a new reference (e.g., an LLM gateway/proxy project) — rejected: out of bounds for
edge-case review, unbudgeted, and it would push the plan back through `/discover-plan`; it is recorded instead
as the seed for a follow-up discovery.

**Consequences:** the M3 implementation plan inherits an explicit obligation — it may **not** adopt any
threshold from this blueprint without its own ADR justifying transfer from a cheap-call context to an
expensive-call context. The half-open probe-cost question is handed to M3 as an open decision, not as settled
prior art.

## Research Questions

Each question maps to exactly one Coverage Corner and declares both phases.

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep/grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | At what **granularity** is a circuit breaker scoped — per provider, per host, per credential/connection, or global — and what state machine (closed/open/half-open) and transition rules does it implement? | techniques | `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/composio/`, `.claude/knowledge-base/references/superglue/` | `ast-grep run --pattern 'class $NAME { $$$ }' --lang typescript .claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts` and same for `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts`; then `grep -rn "circuit\|breaker" .claude/knowledge-base/references/composio/ts/packages/core/ .claude/knowledge-base/references/superglue/packages/core/` to confirm presence or **absence** | Read both nango breaker files end-to-end per D2: capture the key the breaker is registered under (what makes two calls share a breaker), the state enum, each transition trigger, and any comment justifying the design | Table: project → breaker key/scope → states → transition triggers → `path:line`; plus an explicit "absent in composio/superglue" row if the grep is empty (D3) |
| Q2 | What exactly do the vendor SDK retry paths do that a single shared retry layer would have to **absorb** if `maxRetries:0` is set — `Retry-After` parsing, jitter, which status codes/errors are retried, request-id correlation, max-attempt cap? | techniques | `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/anthropic-sdk/`, `.claude/knowledge-base/references/stripe-node/` | **PRIMARY (v1.1, EC-3):** `grep -n "retry-after\|retryAfter\|maxRetries\|shouldRetry\|calculateDefaultRetryTimeout\|x-request-id" .claude/knowledge-base/references/openai-node/src/client.ts .claude/knowledge-base/references/anthropic-sdk/src/client.ts .claude/knowledge-base/references/stripe-node/src/RequestSender.ts` (measured hit counts: 28 / 27 / 15). **SECONDARY:** same grep over `.claude/knowledge-base/references/anthropic-sdk/src/internal/utils/backoff.ts` (1 hit — helper-client only) | Read `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts` end-to-end (D2) and the retry neighbourhoods of `.claude/knowledge-base/references/openai-node/src/client.ts` + `.claude/knowledge-base/references/anthropic-sdk/src/client.ts` — these three are the **core** policies. Read `.claude/knowledge-base/references/anthropic-sdk/src/internal/utils/backoff.ts` only as a labelled **helper-client corroborator**: its own docstring says it "mirrors the jitter the core client applies", so it MUST NOT be reported as Anthropic's retry policy | Per-SDK feature matrix: `Retry-After` honored? capped? jitter formula? retried status set? default max attempts? request-id logged? — each cell with `path:line`; closing row = "what `executeWithBackoff` must absorb". Helper-client rows labelled distinctly from core-client rows |
| Q3 | How is a **request-scoped deadline / AbortSignal** created, threaded through layers, and composed with retry and timeout — and in what order do timeout, retry and breaker wrap each other? | techniques | `.claude/knowledge-base/references/stripe-node/`, `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/anthropic-sdk/`, `.claude/knowledge-base/references/mcp-typescript-sdk/` | `grep -n "AbortController\|AbortSignal\|signal\|timeout\|AbortSignal.timeout\|addEventListener('abort'" .claude/knowledge-base/references/stripe-node/src/RequestSender.ts .claude/knowledge-base/references/openai-node/src/internal/request-options.ts .claude/knowledge-base/references/anthropic-sdk/src/internal/request-options.ts .claude/knowledge-base/references/mcp-typescript-sdk/src/shared/protocol.ts` | Read each hit neighbourhood: is the deadline per-attempt or per-logical-call? is it carried in an options object or threaded through every signature? does a retry reset the deadline? Read `mcp-typescript-sdk/src/shared/protocol.ts` timeout/signal handling for the RPC-boundary variant | Sequence description + the wrapping order (e.g., `breaker(retry(timeout(call)))` vs `retry(breaker(timeout(call)))`) with citations; explicit note on per-attempt vs total-deadline semantics |
| Q4 | How is *"the breaker actually opens under sustained failure and then half-opens"* **proven by an automated test** — without `sleep`, deterministically? **And which transitions does nobody test?** | tests | `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/superglue/` | `grep -n "describe\|it(\|open\|halfOpen\|half_open\|useFakeTimers\|advanceTimersByTime\|vi.setSystemTime\|Date.now" .claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts .claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.unit.test.ts`; then `ls .claude/knowledge-base/references/superglue/packages/core/notifications/` to establish whether its breaker has any test at all | Read both nango test files end-to-end. **v1.1 (EC-1):** the webhooks test file is 29 lines with ONE `it()` covering only the redis-unavailable fallback — it does NOT assert any transition of the 3-state breaker it names; the logs test file covers open/close/counter-reset on a breaker that has **no half-open state** (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:2`). Do NOT blur the two. Also read the concurrency admission comment at `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:123` | **Per-transition coverage table**, one row each for `closed→open`, `open→half-open`, `half-open→closed`, `half-open→open`: test name → failure injection → clock control → `path:line`, or the literal **`no test found in any reference`**. The untested-transition list is a first-class result (D3) and is the direct input to M3's "não basta existir a classe" DoD bullet |
| Q5 | How are **retry counts, max upstream attempts, and timeout behaviour** asserted deterministically, so a DoD claim like "max N attempts per logical call" is provable rather than asserted? | tests | `.claude/knowledge-base/references/stripe-node/`, `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/inngest-js/` | `grep -n "maxNetworkRetries\|retries\|nock\|mock\|toHaveBeenCalledTimes\|expect(" .claude/knowledge-base/references/stripe-node/test/RequestSender.spec.ts .claude/knowledge-base/references/nango/packages/shared/lib/services/proxy/retry.unit.test.ts .claude/knowledge-base/references/nango/packages/utils/lib/retry.unit.test.ts .claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/retry.test.ts .claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/retryAfterError.test.ts` | Read each matching test block: how the failing provider is injected (HTTP interceptor vs stub vs fake transport), how attempt count is counted, whether `Retry-After` handling has its own test | Table: project → injection mechanism → attempt-count assertion style → `Retry-After` covered? → `path:line`; usable directly as the M3 test-plan shape |
| Q6 | Is there a **maintained circuit-breaker dependency** in use across the references (opossum, cockatiel, …), or do they all hand-roll — and what does that imply for parsimony-ladder rungs 2–4 and `deps-audit-golden-rule.md` § 6? | deps | all in-scope reference projects | `grep -rn "opossum\|cockatiel\|circuit-breaker\|circuitbreaker\|p-retry\|async-retry\|axios-retry\|exponential-backoff" --include=package.json .claude/knowledge-base/references/` and the same over `*/src`/`*/packages` import statements | Read the `package.json` dependency blocks of any hit; where the answer is "hand-rolled", read the breaker file's imports to confirm zero external breaker dependency and record the LOC of the hand-rolled implementation as the build-cost datapoint | Dependency census table: project → breaker dependency (or `none — hand-rolled`) → hand-rolled LOC → `path:line`. A **null result is the answer** if no reference declares one (D3) |
| Q7 | What retry semantics do the **job-runner dependencies** already provide (pg-boss — the one we run — plus bullmq and inngest-js as comparators), and how do they guide callers away from nesting in-call retry under job retry? | deps | `.claude/knowledge-base/references/pg-boss/`, `.claude/knowledge-base/references/bullmq/`, `.claude/knowledge-base/references/inngest-js/` | `grep -rn "retryLimit\|retryDelay\|retryBackoff\|RetryOptions\|backoff" .claude/knowledge-base/references/pg-boss/src/ .claude/knowledge-base/references/pg-boss/docs/ .claude/knowledge-base/references/bullmq/src/interfaces/backoff-options.ts .claude/knowledge-base/references/bullmq/src/types/backoff-strategy.ts` | Read `.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts` end-to-end (D2); read pg-boss's retry option definitions in `src/types.ts`/`src/attorney.ts` and its documented defaults; read inngest's `RetryAfterError` framing in its retry tests | Table: runner → default retry limit → backoff strategy → is `Retry-After` respected at job level? → documented guidance on in-handler retry → `path:line`; closing note on the **attempt-multiplication** arithmetic (job retries × in-call retries) |
| Q8 | What **observability surface** do the references expose for breaker state and retry attempts — metric names, labels/dimensions, log events, emitted transitions — so M3's metric DoD is grounded in practice? | tools | `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/stripe-node/`, `.claude/knowledge-base/references/bullmq/` | `grep -rn "metric\|counter\|histogram\|gauge\|logger\.\|emit(\|telemetry\|observ" .claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts .claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts .claude/knowledge-base/references/nango/packages/utils/lib/retry.ts .claude/knowledge-base/references/stripe-node/src/RequestSender.ts .claude/knowledge-base/references/bullmq/src/classes/backoffs.ts` | Read each hit neighbourhood: what is emitted on state transition vs on every call? what dimensions/labels carry the provider identity? is there an event-emitter seam (e.g., stripe's `StripeEmitter`) rather than a metric? | Table: project → signal kind (metric / log / event) → name → dimensions → emitted on which transition → `path:line`; explicit gap list of what none of them emit |
| Q9 | Where do the references' numeric **thresholds** come from — hardcoded constants, env/config, or computed at runtime — and what failure signal do they use (consecutive failures vs error rate over a rolling window vs volume floor before the ratio counts)? | tools | `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/stripe-node/` | `grep -n "threshold\|THRESHOLD\|failureCount\|errorRate\|windowMs\|window\|cooldown\|resetTimeout\|process.env\|config\." .claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts .claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts .claude/knowledge-base/references/stripe-node/src/stripe.core.ts .claude/knowledge-base/references/stripe-node/src/Types.ts` | Read each threshold's declaration site end-to-end (D2) **including surrounding comments** — the rationale for a number lives in prose, not in the token. Record whether the value is overridable per deployment and whether a minimum-volume floor guards the ratio | Table: project → threshold name → value → source (const / env / computed) → failure signal (consecutive vs rate vs window) → volume floor present? → stated rationale or `no rationale in source` → `path:line` |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4, Q5 | Covered |
| Dependencies | Q6, Q7 | Covered |
| Tools | Q8, Q9 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question budget: 9 total (within 5–10); per corner — techniques 3, tests 2, deps 2, tools 2 (all ≤ 3, all ≥ 1).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `.claude/knowledge-base/references/{project}/{path}` declared in that question's Fase A exists on disk | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue. **Exception:** for Q1 (composio/superglue) and Q6, an empty result is the *answer* — record it as a null result per D3, do NOT mark BLOCKED |
| After answering Qx | Blueprint section under Qx has at least one `path:line` citation | Re-iterate Qx (1 retry max) |
| Two-source rule (D3) | Every normative claim cites ≥ 2 independent reference projects, OR is explicitly labelled `single-source` / `not found` | Add the second source, or add the label. Never leave an unlabelled single-source claim |
| Threshold provenance (Q9) | Every threshold row states its source kind and either its rationale or the literal `no rationale in source` | Re-read the declaration site with surrounding comments (1 retry max), then record `no rationale in source` |
| Disagreement recording (D3) | Where two references differ on the same question, both positions are present with rationale | Re-iterate that question's synthesis; do not collapse to one recommendation |
| **Breaker separation (v1.1, EC-4)** | Q1 and Q9 answers report each breaker **separately** with its substrate and state set — Redis-backed 3-state (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:17-19,42-44`), in-process 2-state health-check (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:2,36-50`), per-org consecutive-failure (`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:181-182`) | If a single merged "nango does X" row appears, re-iterate (1 retry max). Divergent designs inside one repo are a trade-off to record, never an inconsistency to resolve (D3) |
| **Q3 thin-source fallback (v1.1, EC-5)** | Q3 has ≥ 2 independent datapoints on *per-attempt vs total-call* deadline semantics. Measured Fase A hit counts: `mcp-typescript-sdk/src/shared/protocol.ts` = 60, `stripe-node/src/RequestSender.ts` = 10, both `*/internal/request-options.ts` = 3 each (thin) | Follow the signal handling into `openai-node/src/client.ts` / `anthropic-sdk/src/client.ts` before declaring Q3 exhausted; if still thin, permit citing `.claude/knowledge-base/references/composio/ts/packages/core/test/tools/requestOptions.test.ts:171,272` rather than marking Q3 single-source |
| **Q7 docs fallback (v1.1, EC-6)** | If the retry-option grep over `.claude/knowledge-base/references/pg-boss/src/` yields plumbing but no default *values*, Q7 is NOT exhausted | Read `.claude/knowledge-base/references/pg-boss/docs/` before marking BLOCKED. pg-boss is the queue we actually run; a BLOCKED Q7 removes the arithmetic base for the attempt-multiplication finding |
| **Q6 null-result rigour (v1.1, EC-7)** | Before recording "no reference declares a breaker dependency", the search covered **both** `package.json` dependency blocks **and** the import statements of the breaker source files (a vendored breaker never appears in `package.json`) | Re-run the missing half; record the exact commands in the blueprint so the null result is reproducible (D3). The clones carry no `node_modules/`, so transitive false positives are not a risk |
| Mid-loop sanity | Total citations to `.claude/knowledge-base/references/` ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project time budget from D1 not exhausted | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance to next project |
| No-implementation gate | Blueprint contains no production code intended for this repo (illustrative reference excerpts are fine and must be cited) | Strip the code; restate as a described pattern (`cycle-discover` § Anti-patterns) |
| Before promising complete | All 4 coverage corners have populated sections AND ≥ 1 ADR section exists in the blueprint | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 9 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] Every normative claim carries ≥ 2 independent sources, or a `single-source` / `not found` label (D3)
- [ ] Every threshold reported carries its provenance (const / env / computed) and its rationale or an explicit
      `no rationale in source` (Q9) — this is the artifact that defuses M3 Top Risk #1
- [ ] The `Retry-After` / jitter / retried-status / request-id feature matrix for openai-node, anthropic-sdk and
      stripe-node is complete (Q2) — this is the artifact that prices M3 Top Risk #2
- [ ] At least one ADR section in the blueprint synthesizes decisions taken, each with real alternatives
- [ ] The blueprint contains **no** implementation code for this repository
- [ ] Time budget respected per project (D1)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/v9-m3-external-call-resilience-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules — this plan's D2/D4 invoke
      `.claude/rules/parsimony-ladder.md` (YAGNI/KISS rungs), D3 invokes Unbreakable Rule 3 (Honestidade
      Extrema), and the Context section binds the blueprint to `.claude/rules/architecture.md` § 2 (DIP),
      `.claude/rules/error-handling.md` § 2 and `.claude/rules/testing.md` § 4.1
