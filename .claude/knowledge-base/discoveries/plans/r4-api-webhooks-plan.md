# Discovery Plan: r4-api-webhooks — Webhook delivery system (HMAC + retry + DLQ)

> **Version 1.1** (2026-06-07) — absorbs 3 MUST FIX + 4 SHOULD TEST items from `r4-api-webhooks-edge-cases-2026-06-07.md`. Diff v1.0 → v1.1: Q4 Fase A adds pg-boss version drift check (EC-1); Q7 Fase A adds Lua-delegation pre-detection (EC-2); Halt-loop Checkpoints adds Q8-after-Q4 ordering (EC-3) + 4 SHOULD TEST guards (EC-4 fixture side-effects, EC-5 import-filter, EC-6 cloud-dev-server divergence, EC-7 derived-key scheme).
>
> Investigates how three SOTA TypeScript/Node delivery systems (Inngest, BullMQ, pg-boss) shape webhook signing, HTTP delivery, exponential retry, and DLQ persistence patterns. Output: a technical blueprint that informs `/to-plan r4-api-webhooks` (R4.1.6 — `POST/GET/DELETE /v1/webhook_endpoints`, `GET /v1/webhook_deliveries`, plus a background delivery worker emitting `document.*` + `collection.*` events with HMAC-signed payloads).

**Slug:** `r4-api-webhooks`
**Owner:** paulohenriquevn
**Created:** 2026-06-07
**Time budget:** 70min total (Inngest 30min, BullMQ 20min, pg-boss 20min)

## Context

R4.1.5 Answers shipped as `v0.0.0-rc.14` (2026-06-08). Five things are already in place that scope this slice:

- **Lib already defines the wire-level contract.** `packages/rag/src/core/webhook/` ships `EventTypeSchema` (8 events: `document.{created,status_changed,deleted}`, `collection.{created,updated,deleted,limit_exceeded}`, `reserved`), `endpoint.ts` and `payload.ts`. The API slice REUSES these Zod schemas; ZERO contract reimplementation (Unbreakable Rule 9).
- **Delivery row writes already happen.** `packages/api/src/worker.ts:148-295` declares a `WebhookDeliveryWriter` interface that the document ingest worker invokes on every status transition (F-xval-1 fix from rc.11). What is missing is (a) the HTTP delivery worker that consumes `webhook_deliveries WHERE delivered_at IS NULL`, (b) HMAC signing of the body, (c) retry/backoff, (d) collection-event emission, (e) the four CRUD endpoints for `webhook_endpoints`.
- **Storage is provisioned.** Tables `webhook_endpoints` + `webhook_deliveries` exist since R0.2.
- **Background-worker infra is in place.** R4.1.3 shipped pg-boss as the ingest queue; the same pg-boss instance can carry a `webhook.delivery` job kind (Rule of 3 favors reusing it; YAGNI rejects a second queue).
- **The cross-cutting `r4-api-openapi-public` slice is queued for R4.1.6+**, so this slice ships handlers with plain `app.post()/get()/delete()` (matching rc.10–rc.14 pattern). The marker enumeration in `packages/api/ROADMAP.md § Princípios` bump to "webhook_endpoints / webhook_deliveries" is part of this slice's plan.

What is genuinely unknown — and worth investigating before locking the plan:

1. **HMAC scheme.** Header name, signed material (body vs body+timestamp+nonce vs canonicalized), algorithm version negotiation, replay-protection window. Inngest is the gold standard for TypeScript webhook signing.
2. **HTTP delivery semantics.** Timeout per attempt, success criteria (`2xx` only? `3xx` follow? `4xx` permanent fail?), what to do on partial network failure (ECONNRESET vs HTTP 503).
3. **Retry/backoff math.** Exponential? Jittered? Capped? At what attempt do we permanently mark `failed`?
4. **DLQ design.** Is `delivered_at IS NULL AND attempts >= max` the canonical DLQ predicate, or do we need a separate `webhook_dead_letters` table?
5. **Event emission point.** Synchronously in the handler that mutates the resource, or asynchronously via outbox? pg-boss has `sendAfter` — does that fit our `delivered_within_5s` gate?
6. **Integration testing.** How do peers exercise real HTTP delivery + HMAC verification without a flaky mock receiver?

Project rules consulted (Step 0):

- `.claude/rules/architecture.md § 2 (DIP)` — api depends on `WebhookSender` interface (HTTP client) + `Clock` interface (for timestamp + jitter determinism in tests); concrete impls injected via `createApp({webhookSender?, clock?})` per existing `createApp` DI-seam pattern.
- `.claude/rules/testing.md § 2 Pyramid` — contract tests stub the HTTP delivery (deterministic); integration test against real pgvector + real pg-boss + an ephemeral receiver inside the test process (Hono mini-server on port 0); real-network smoke is dogfood territory (s006 placeholder per ROADMAP gates table).
- `.claude/rules/discover-blueprint-golden-rule.md` — every citation in the blueprint MUST resolve to a real `.claude/knowledge-base/references/` path; zero fabricated citations.
- **Unbreakable Rule 8 (Error Handling)** — webhook delivery is the classic "transient vs permanent" classification problem: `4xx` permanent (caller bug), `5xx`/network transient (retry with backoff), `429` transient with `Retry-After` honored. Detector pattern must be explicit, not collapsed into "try/catch retry".
- **Unbreakable Rule 9** — DO NOT reimplement HMAC, queue, or HTTP client. Use Node `crypto.createHmac`, existing pg-boss instance, Node 20+ `fetch` (or undici if delivery semantics require).
- **Unbreakable Rule 11 (YAGNI)** — no per-event signature versioning beyond `v1`, no end-to-end encryption, no transformation filter (consumers transform on their side), no consumer-side replay tooling — out of scope for first webhook slice.

## Objective

What should the produced blueprint enable us to decide?

> **"How should `POST/GET/DELETE /v1/webhook_endpoints` + the background HTTP delivery worker be shaped to (a) sign payloads with a verifiable HMAC scheme, (b) deliver via pg-boss with retry/backoff/DLQ, (c) emit `document.*` + `collection.*` events at the right point in their lifecycles, (d) be integration-testable against a real receiver without flake — borrowing what from Inngest/BullMQ/pg-boss and deliberately rejecting what?"**

Measurable success criteria for the blueprint:

- [ ] All 8 research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table across all 3 in-scope reference projects (HMAC scheme · retry math · DLQ shape · integration-test pattern)
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/inngest-js/` | `packages/inngest/src/components/InngestCommHandler.ts`, `packages/inngest/src/helpers/net.ts`, `packages/inngest/src/helpers/consts.ts`, `packages/inngest/src/test/integration/auth.test.ts`, `packages/inngest/src/test/helpers.ts` | Gold standard for TypeScript HTTP signature + verification. Has production integration tests for signing+verification across multiple framework handlers. Same Node 20+ runtime profile as us. |
| `.claude/knowledge-base/references/bullmq/` | `src/classes/backoffs.ts`, `src/classes/worker.ts`, `src/interfaces/backoff-options.ts`, `src/classes/job.ts`, `tests/repeat.test.ts` | The canonical TS retry/backoff implementation. `backoffs.ts` enumerates the algorithm shapes (fixed/exponential/custom) — direct comparison for our pg-boss-backed delivery worker. |
| `.claude/knowledge-base/references/pg-boss/` | `src/manager.ts`, `src/worker.ts`, `src/plans.ts`, `src/attorney.ts`, `test/retryTest.ts`, `test/failureTest.ts`, `test/completeTest.ts` | We ALREADY use pg-boss for the ingest queue (R4.1.3). For webhook delivery we will reuse the same instance — so the integration-test patterns and retry-config surface in this codebase are directly portable. |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestStepTools.ts` and `InngestGroupTools.ts` | Step orchestration / DAG — we deliver ONE-shot webhooks, not multi-step workflows. |
| `.claude/knowledge-base/references/inngest-js/examples/**` | Framework adapters (Next.js, SvelteKit, Bun) — irrelevant for our Hono-only stack. |
| `.claude/knowledge-base/references/inngest-js/packages/realtime/` | Realtime/SSE — webhooks are explicitly request/response per slice. |
| `.claude/knowledge-base/references/bullmq/rust/`, `.claude/knowledge-base/references/bullmq/php/`, `.claude/knowledge-base/references/bullmq/elixir/` | Non-TS ports. |
| BullMQ Lua scripts directory (`bullmq/src/classes/scripts/` if present in the tree) | Lua scripts for Redis atomicity — pg-boss handles atomicity in Postgres, different mechanism. |
| `.claude/knowledge-base/references/pg-boss/test/scheduleTest.ts`, `cronTest.ts` | Cron/schedule semantics — webhook delivery is event-driven, not scheduled. |
| `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/anythingllm/` | RAG/agent runtimes — already mined in r4-api-answers; their webhook surfaces (where present) are afterthoughts. |
| `.claude/knowledge-base/references/*/build/`, `dist/`, `.venv/`, `node_modules/`, `.git/` | Build artifacts and VCS metadata. |

## ADRs

### D1 — Time budget per project

**Decision:** Inngest 30min · BullMQ 20min · pg-boss 20min. **Total 70min.**

**Why:** Inngest is the closest analog (TS webhook signing + delivery + auth in one codebase) and has production integration tests — it deserves the largest slice. BullMQ contributes to the retry/backoff comparison only; 20min for `backoffs.ts` + one focused test read suffices. pg-boss we already use — 20min is enough to extract the worker registration + retry-config surface (NOT to re-learn the entire codebase).

**Alternatives rejected:**
- Equal 25/25/20: Inngest's auth/signing path is denser than BullMQ's `backoffs.ts` enum — proportional allocation reflects information density.
- 45/15/10 favoring Inngest: pg-boss is what actually ships, leaving it at 10min risks missing the retry-config dial we'll actually configure.
- Adding r2r/anythingllm: their webhook surfaces are weak (no canonical signing); budget bloat without payoff.

### D2 — Investigation depth (Fase A first, then Fase B)

**Decision:** Every code-shape question uses Fase A (ast-grep / Grep for hotspot map) BEFORE Fase B (Read at hotspot). Text-shape questions (configs, READMEs) may skip Fase A.

**Why:** Mirrors r4-api-answers and r4-api-retrievals discovery practice — Fase A bounds the budget per question by listing finitely-many hotspots upfront. Skipping Fase A risks unbounded Read iteration that exhausts the time budget. Project rule `.claude/rules/cycle-discover.md § Halt-loop checkpoints` mandates per-question Fase A budget enforcement.

**Alternatives rejected:**
- Single Read pass per file: blows the budget on first dense file (e.g., `worker.ts` in pg-boss is 1k+ lines).
- LLM-only synthesis (no ast-grep): violates Unbreakable Rule 3 (no fabrication) — Fase A is what makes citations verifiable.

### D3 — Stop conditions (per question + per project)

**Decision:** Inherits the canonical stop conditions from the discovery-plan template:
- Per question Fase A: 3 retries with different query variants. If all empty → mark BLOCKED with reason "Fase A exhausted", continue.
- Per project: when time budget exhausted with N questions still pending, mark all remaining for that project BLOCKED with reason "budget exhausted", continue with next project.
- Loop terminal: emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `_COMPLETE`) when any question remains BLOCKED at exhaustion. Honest BLOCKED > false COMPLETE (Unbreakable Rule 3).

**Why:** Without explicit stop conditions, `/discover-execute` halt-loop drifts and burns through context. The template encodes the patterns that worked for r4-api-answers and r4-api-retrievals.

**Anti-pattern:** Fabricating Fase B answers to close a Fase-A-exhausted question.

### D4 — Accepted Risk: confidence assessment OVERRIDE

**Decision:** `/auto-plan r4-api-webhooks` ran with `--force-override` because `assess_confidence.py` returned LOW (20/100). Override accepted and logged here per `.claude/skills/auto-plan/SKILL.md § Confidence band` rules.

**Why:** R4.1.6 is documented in `packages/api/ROADMAP.md` since rc.9 (queued slice; not ad-hoc speculation). The LOW score reflects the absence of pre-existing `references/{webhooks}` or `*-patterns` skill (this is the FIRST webhook investigation in the repo) — not absence of intent or scope clarity. The discovery cycle itself populates `references/` and (potentially) produces a `*-patterns` skill that lifts confidence for future slices that touch the webhook subsystem.

**Consequences:** the resulting plan may cap at SHIPPABLE_WITH_CAVEATS rather than SHIPPABLE. Acceptable for a first-of-its-kind slice; not a license to skip gates.

## Research Questions

Numbered list. Each question maps to a Coverage Corner (tests / deps / tools / techniques). Each declares BOTH phases upfront:

- **Fase A (broad)** — produces a hotspot map.
- **Fase B (deep)** — reads each hotspot end-to-end with intent + edge-case capture.

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep/grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does Inngest test signature creation + verification across HTTP framework handlers (Next, Hono, Node) with deterministic inputs? | tests | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/helpers.ts` | `grep -nE "describe\|signature\|sign\(" .claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts` to list test blocks; ALSO `grep -nE "createHmac\|sha256\|fetchMock" .claude/knowledge-base/references/inngest-js/packages/inngest/src/test/helpers.ts` | Read each test block + its fixture setup; capture which clock is fixed, which request body is canonicalized, which framework adapter is exercised | Table: test name → fixture (clock, body) → assertion (header name, scheme) → adapter used, with a `file:line` citation under each row pointing to a real path under `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/` |
| Q2 | How does pg-boss's existing integration-test pattern exercise retry + failure transitions against a real Postgres? | tests | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts`, `.claude/knowledge-base/references/pg-boss/test/failureTest.ts`, `.claude/knowledge-base/references/pg-boss/test/completeTest.ts` | `grep -nE "^\s*(it\|describe)\(" .claude/knowledge-base/references/pg-boss/test/retryTest.ts` AND same for `failureTest.ts` + `completeTest.ts` — enumerate test cases | Read 3-4 most representative tests per file (retry-with-backoff, max-attempts→DLQ, success-after-failure) | Per-file table: test name → setup (job options) → expected state transition → assertion mechanism (poll vs await), with citations |
| Q3 | What runtime dependencies does Inngest pull for HMAC + HTTP + headers? Versions? Are they Node-native or third-party? | deps | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json`, plus grep for `import` statements in signature-relevant files | SKIP Fase A — text-shape. `cat .claude/knowledge-base/references/inngest-js/packages/inngest/package.json` then `grep -rnE "import.*from.*('crypto'\|'node:crypto'\|'undici'\|'cross-fetch')" .claude/knowledge-base/references/inngest-js/packages/inngest/src` | Read package.json + cited imports in context to identify HMAC primitive (node:crypto vs lib) + HTTP client (fetch vs undici vs cross-fetch) | Dependency table: name → version → purpose → Node-native or 3rd-party + citation |
| Q4 | What does pg-boss expose as job options for retry/backoff/expiration and DLQ — i.e., the exact configuration surface our delivery worker will configure? | deps | `.claude/knowledge-base/references/pg-boss/src/types.ts`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts`, `.claude/knowledge-base/references/pg-boss/package.json`, `packages/api/package.json` | **(EC-1 absorbed)** STEP 0: `cat .claude/knowledge-base/references/pg-boss/package.json` AND `grep '"pg-boss"' packages/api/package.json` — if versions differ, every option in the answer MUST be qualified with `(verified for pg-boss vX.Y.Z; check installed vZ.A.B before adoption)`. STEP 1: `grep -nE "retryLimit\|retryDelay\|retryBackoff\|expireIn\|deadLetter" .claude/knowledge-base/references/pg-boss/src/types.ts .claude/knowledge-base/references/pg-boss/src/attorney.ts` to enumerate option definitions + their validators. | Read each option's declaration + default + how `attorney.ts` validates it before persistence | Option table: name → type → default → validation rule → maps to which DB column → version qualifier, with citations |
| Q5 | What's Inngest's local-dev story for testing webhook delivery end-to-end (Docker? In-process receiver? Mock server?)? | tools | `.claude/knowledge-base/references/inngest-js/` top-level + `examples/framework-express/` (closest to our Node profile) | SKIP Fase A — text-shape. Glob for `docker-compose*.y?ml`, `Makefile`, `README*.md`, `.devcontainer/` in the root and chosen example | Read each file fully — capture how a developer runs an end-to-end webhook delivery against their own machine | Step-by-step instructions + dependency list (Docker images, scripts) + recommendation on what to borrow for `packages/api/dogfood/scenarios/s006-webhook-document-created/` |
| Q6 | What HMAC scheme does Inngest use? Specifically: header name(s), signed material (body only? body+timestamp+nonce?), algorithm version negotiation, replay-protection window, verification path on the receiver side. | techniques | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/consts.ts` | `grep -nE "signature\|sign\(\|verify\|x-inngest\|hmac\|sha256" .claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts` AND same for `helpers/net.ts` AND `helpers/consts.ts` to enumerate signing/verification call sites + constants | Read each cited call site end-to-end — capture (a) algorithm, (b) signed material, (c) header structure, (d) version negotiation, (e) replay window, (f) error class on verification failure | Specification-style summary: algorithm · header name(s) · signed-material recipe · version field · replay window · verification pseudo-code, with citations per claim |
| Q7 | How does BullMQ implement the exponential-backoff math (formula, jitter, cap)? Where does it expose retry-limit / DLQ-on-exhaustion semantics? | techniques | `.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts`, `.claude/knowledge-base/references/bullmq/src/interfaces/backoff-options.ts`, `.claude/knowledge-base/references/bullmq/src/classes/job.ts` | **(EC-2 absorbed)** STEP 0: `grep -nE "redis\|lua\|\.call\(" .claude/knowledge-base/references/bullmq/src/classes/backoffs.ts` — if Lua delegation detected, scope the answer to "TS-side surface only" and surface the Lua boundary as a known limitation rather than fabricating math from the cited TS path. STEP 1: `grep -nE "calculate\|exponential\|fixed\|jitter\|backoff" .claude/knowledge-base/references/bullmq/src/classes/backoffs.ts` AND `grep -nE "attemptsMade\|maxAttempts\|moveToFailed\|deadletter" .claude/knowledge-base/references/bullmq/src/classes/job.ts`. | Read `backoffs.ts` end-to-end + the cited blocks of `job.ts` (focus on moveToFailed transitions). | Backoff comparison table: strategy name → formula → has-jitter → max-cap → default; PLUS DLQ predicate (when does a job become "dead"?); PLUS explicit `lua-delegation: yes/no` row, with citations |
| Q8 | When and how should the API emit `document.*` and `collection.*` events — synchronously in the handler, or via an outbox? Reference: how pg-boss publishes vs how bullmq emits worker events. | techniques | `.claude/knowledge-base/references/pg-boss/src/manager.ts`, `.claude/knowledge-base/references/pg-boss/src/worker.ts`, `.claude/knowledge-base/references/bullmq/src/classes/worker.ts` | `grep -nE "publish\(\|emit\(\|complete\(\|fail\(" .claude/knowledge-base/references/pg-boss/src/manager.ts .claude/knowledge-base/references/pg-boss/src/worker.ts` AND `grep -nE "emit\(\|completed\|failed" .claude/knowledge-base/references/bullmq/src/classes/worker.ts` to enumerate emission points | Read 3-4 emission sites per project; capture (a) whether emission is in the same transaction as the state change, (b) whether failure-to-emit reverts the state change, (c) whether emission is idempotent | Architecture comparison: pg-boss emit semantics vs bullmq emit semantics vs proposed LoopScaleRag emit point, with citations + recommendation table |

## Coverage Matrix

Every Coverage Corner MUST have at least one Research Question mapped to it.

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered |
| Dependencies | Q3, Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q6, Q7, Q8 | Covered |

**Coverage: 4/4 corners covered (100%)**

Total questions: 8 (within budget 5-10). Max per corner: 3 (Techniques — Q6/Q7/Q8). Min per corner: 1 (Tools — Q5). Inside budget.

## Halt-loop Checkpoints

For `/discover-execute`: what intermediate state MUST hold before the loop can mark a question DONE.

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | every `.claude/knowledge-base/references/{project}/{path}` declared in Fase A exists on disk | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has at least one citation `.claude/knowledge-base/references/{project}/{path}:{line}` | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total citations to `.claude/knowledge-base/references/` ≥ 1 per ~150 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project time budget not exhausted (Inngest 30min, BullMQ 20min, pg-boss 20min) | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance to next project |
| **(EC-3) Question ordering — Q8 after Q4** | Q4 status is `done` before Q8 starts | If Q4 BLOCKED, also skip Q8 (mark BLOCKED with reason "Q4 dependency blocked") because emission-point semantics require the job-options vocabulary from Q4 |
| **(EC-4) Q1 static-vs-runtime fixture capture** | Q1 Fase B captures STATIC structure (test name + fixture inputs + assertion shape) even if a specific test relies on `vi.useFakeTimers()` / `fetchMock` / live dev server | If a single test case cannot be statically interpreted, mark THAT test case BLOCKED for Q1; do NOT drop the whole question |
| **(EC-5) Q3 import-filtered deps table** | Q3 "Dependency table" contains ONLY deps imported by signing/HTTP code paths (the second grep produces this set) | If filtering drops the table below 2 rows, surface that the runtime depends only on Node-natives — that IS the answer |
| **(EC-6) Q5 cloud-dev-server divergence** | If Q5 finds Inngest's dev story uses cloud (e.g., `INNGEST_DEV_SERVER_URL`, `inngest dev` CLI, cloud signup), the blueprint EXPLICITLY documents the divergence and Recommendations propose an in-process receiver (Hono mini-server on port 0) for our `s006-webhook-document-created` dogfood scenario | Do not silently transplant Inngest's dev story — it is structurally different from what we need |
| **(EC-7) Q6 derived-key vs pure-HMAC scheme honesty** | If Q6 finds `hkdf` / `pbkdf2` / key-versioning prefixes / a derived per-deploy signing key, the actual scheme is documented verbatim and the Recommendations section translates (not transplants) it to our per-endpoint secret model | Do NOT silently rebrand a derived-key scheme as "HMAC" — that misleads `/to-plan` into implementing the wrong cryptography |
| Before promising complete | All 4 coverage corners have populated sections AND ≥ 1 ADR section synthesizes decisions | Refuse promise, continue iterating |

## Acceptance Criteria

Observable conditions for "this discovery is done":

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All 4 coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions taken (HMAC scheme proposal, retry math proposal, DLQ predicate, emit-point recommendation)
- [ ] Time budget respected per project (70min total)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations (every `.claude/knowledge-base/references/{...}` path resolves)
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules (SOLID/DRY/KISS/YAGNI) or project rule file (`architecture.md`, `testing.md`, `discover-blueprint-golden-rule.md`)
