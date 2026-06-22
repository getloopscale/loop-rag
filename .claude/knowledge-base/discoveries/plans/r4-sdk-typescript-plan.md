# Discovery Plan: TypeScript REST SDK design for `@usetheo/rag-sdk`

> **Version 1.1** (edge-cases absorbed 2026-06-22: EC-1 fixed Q5's non-existent `jest.config.ts` citation → `package.json` + `scripts/`; EC-2 added the openai-node `src/core/*` real-impl checkpoint) — Investigate how three mature TypeScript SDKs design their HTTP client so we can build `@usetheo/rag-sdk` over our 39 stable `/v1` routes. Two distinct lineages are in scope: **openai-node** (Stainless OpenAPI-codegen; closest analog — it ships the SSE streaming shape our `/v1/answers/stream` already emits) and **stripe-node** (hand-written; the gold standard for resource namespaces + cursor auto-pagination). **inngest-js** (already cloned) is a third TS-client datapoint. The blueprint output decides our SDK's architecture: client core, resource composition, error hierarchy, retry/backoff, auto-pagination, SSE streaming, and the codegen-vs-hand-written question.

**Slug:** `r4-sdk-typescript`
**Owner:** paulohenriquevn
**Created:** 2026-06-22
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

R4.2 (SDK TypeScript) is the next roadmap milestone selected for end-user value: today a developer must hand-roll `fetch` against 39 `/v1` routes. The REST surface is **stable** (rc.29 OpenAPI public contract `GET /v1/openapi.json` with 36→39 operations; rc.32 hybrid retrieval; rc.33 SSE answers; rc.34 reranking). Before writing the SDK, we must study prior art rather than reinvent (Unbreakable Rule 9 — Não Reinvente a Roda). Our API already emits SSE in the exact `delta|citations|done` shape (`packages/api/src/server/handlers/answers-stream.ts`), so openai-node's SSE parser is a direct analog. Project rules in scope: `.claude/rules/architecture.md` (DIP at boundaries — the SDK's transport must be an injectable seam, not a hard-coded `fetch`), `.claude/rules/testing.md` (integration tests against mocked HTTP, unit tests for pure logic — the SDK's test pyramid must mirror this).

## Objective

Produce a blueprint that lets us decide the concrete architecture of `@usetheo/rag-sdk` — client core, resource layout, error model, resilience, iteration patterns, and build/test tooling — grounded in three real SDKs rather than guesswork.

- [ ] All research questions in this plan answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project (openai-node / stripe-node / inngest-js)
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/openai-node/` | `src/` (esp. `src/client.ts`, `src/core/`, `src/resources/chat/`), `tests/`, `package.json`, `tsconfig.json`, `.github/workflows/` | Closest analog: REST SDK with the same SSE streaming shape as our `/v1/answers/stream`; codegen lineage |
| `.claude/knowledge-base/references/stripe-node/` | `src/` (esp. `src/StripeResource.ts`, `src/RequestSender.ts`, `src/autoPagination.ts`, `src/Error.ts`, `src/resources/`), `test/`, `package.json`, `.github/workflows/` | Hand-written lineage; gold-standard resource namespaces + cursor auto-pagination |
| `.claude/knowledge-base/references/inngest-js/` | `packages/inngest/src/components/`, `packages/inngest/package.json` | Third TS-client datapoint (biome + vitest + monorepo tooling contrast) |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/openai-node/src/resources/` (beyond `chat/`) | One representative resource is enough; reading all generated resources is redundant codegen output |
| `.claude/knowledge-base/references/*/dist/`, `build/`, `node_modules/`, `.git/` | Build artifacts / VCS internals / generated `.d.ts` surface — not the design source |
| `.claude/knowledge-base/references/openai-node/src/azure.ts`, `bedrock.ts` | Cloud-vendor adapters irrelevant to a single-host REST SDK |
| `.claude/knowledge-base/references/anythingllm/`, `bullmq/`, `llama-index/`, `pg-boss/`, `r2r/` | Not REST-SDK-client designs; out of scope for this discovery |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** openai-node: 3h (primary model — deepest dive), stripe-node: 2h (pagination + hand-written contrast), inngest-js: 1h (tooling datapoint only).

**Rationale:** openai-node is the closest analog (REST + SSE streaming matching our API), so it warrants the deepest read. stripe-node is the canonical auto-pagination + resource-namespace reference but we only need the resilience + pagination + resource files. inngest-js is informational (tooling/CI shape) — a shallow pass.

**Alternatives considered:** equal 2h/2h/2h split (rejected — openai-node deserves more); single-project deep dive on openai-node only (rejected — loses the hand-written contrast that answers the codegen question); adding anthropic-sdk-typescript as a 4th (rejected — near-identical to openai-node, both Stainless, so it adds little contrast vs stripe).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project BLOCKED with reason "budget exhausted" and continue. If every remaining project is in the same state, emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest blocked-questions report.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Unbreakable Rule 3).

**Consequences:** the halt-loop stops iterating a project when its budget is exhausted; blocked questions surface explicitly and become next-discovery seed.

### D2 — Investigation depth

**Decision:** Read core design files end-to-end (client core, error, pagination, streaming, one representative resource per project); Grep/ast-grep only to LOCATE entry points, then Read in full. For deps/tools/tests, Read the config files fully.

**Rationale:** SDK design lives in the prose + edge-case handling of a handful of core files, not in the breadth of generated resources. KISS: reading one representative resource teaches the namespace pattern; reading all 60 generated resources teaches nothing more.

**Consequences:** depth over breadth; the blueprint captures intent + edge-cases of the core files, not an inventory of every resource.

### D3 — Borrowed patterns must respect our locked boundaries

**Decision:** Every pattern proposed for adoption MUST be evaluated against `.claude/rules/architecture.md` (DIP — transport is an injectable seam) and `.claude/rules/testing.md` (test pyramid). A pattern that violates a locked rule is recorded as "rejected — conflicts with {rule}".

**Rationale:** Não Reinvente a Roda (Rule 9) means borrow, but KISS + our architecture rules mean borrow-and-adapt, not copy. The blueprint must say what to adapt, not just what exists.

**Consequences:** the blueprint's Recommendations section is filtered through our own rules, not a raw transcription of upstream design.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — locate) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How is the client core structured — base request method, auth (Bearer) injection, default headers, base-URL handling — and how are resource namespaces (`client.x.create()`) composed onto the client? | techniques | `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/stripe-node/` | Grep for the request method + constructor in `openai-node/src/client.ts` and `stripe-node/src/stripe.core.ts` + `stripe-node/src/RequestSender.ts`; locate resource attachment in `openai-node/src/core/resource.ts` + `stripe-node/src/StripeResource.ts` | Read `openai-node/src/client.ts`, `openai-node/src/core/resource.ts`, `openai-node/src/resources/chat/chat.ts`, `stripe-node/src/stripe.core.ts`, `stripe-node/src/StripeResource.ts`, `stripe-node/src/resources/Customers.ts` | Side-by-side table: how auth header is injected, where base-URL is set, how a resource is declared + attached, with `path:line` per row |
| Q2 | How is the error hierarchy modelled (status-code → error class mapping) and how do retry/backoff handle 429/5xx + `Retry-After`? | techniques | `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/stripe-node/` | Locate error classes in `openai-node/src/core/error.ts` + `stripe-node/src/Error.ts`; locate retry logic in `openai-node/src/client.ts` + `stripe-node/src/RequestSender.ts` | Read both `error.ts`/`Error.ts` fully; Read the retry/backoff sections (max-retries config, jitter, which status codes retry, `Retry-After` honoring) | Error-class tree + retry policy table (which codes retry, backoff formula, max attempts, Retry-After handling) + citations |
| Q3 | How are the two async-iteration patterns implemented — cursor auto-pagination (`for await` over pages) and SSE streaming (parsing `delta` events)? | techniques | `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/stripe-node/` | Locate `openai-node/src/core/pagination.ts`, `openai-node/src/core/streaming.ts`, `stripe-node/src/autoPagination.ts` | Read all three fully; capture the AsyncIterable contract, how a page fetches the next cursor, how the SSE decoder splits events + handles `[DONE]` / abort | Two pattern descriptions (pagination iterator + SSE parser) with the AsyncIterable signatures + abort handling + citations. Note: stripe has NO SSE (honest gap) |
| Q4 | What runtime + dev dependencies does each SDK pull in, what build toolchain do they use, and what signals codegen (Stainless) vs hand-written? | deps | all three | SKIP Fase A (text-shape) — Read the manifests directly | Read `openai-node/package.json`, `stripe-node/package.json`, `inngest-js/packages/inngest/package.json` fully | Dependency table per project (runtime deps + versions, build/test deps) + a codegen-vs-handwritten verdict with the package.json evidence (scripts, `.stats.yml`, Stainless markers) |
| Q5 | What is each SDK's build/test/lint tooling + CI shape + local-dev story? | tools | all three | SKIP Fase A (text/config-shape) — Glob + Read the config files | Read `openai-node/tsconfig.json`, `openai-node/package.json` (test runner = `"test": "./scripts/test"` + jest dep) + `openai-node/scripts/test` + `openai-node/scripts/lint`, `openai-node/.github/workflows/ci.yml`, `stripe-node/.github/workflows/main.yml`, `inngest-js/biome.json` + `inngest-js/packages/inngest/tsconfig.json` | Tooling table: TS config strictness, test runner, lint/format tool, CI workflow steps, per project + citations |
| Q6 | How does each SDK test the client against mocked HTTP (which mocking approach) and what does a representative client test assert? | tests | all three | Locate the representative test files | Read `openai-node/tests/index.test.ts`, `stripe-node/test/RequestSender.spec.ts`, `inngest-js/packages/inngest/src/components/InngestCommHandler.test.ts`; capture the HTTP-mocking mechanism (mock fetch / nock / node-mocks-http) + a representative assertion | Table: project → mocking mechanism → representative assertion → `path:line`; recommendation for our SDK's test approach |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question count: 6 (within 5–10 budget; techniques 3 = max; deps/tools/tests 1 each = min). No corner empty.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Each `.claude/knowledge-base/references/{project}/{path}` declared in the question exists | Mark Qx BLOCKED with reason "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| openai-node techniques real-impl (EC-2) | For Q1/Q2/Q3, the real implementation is under `src/core/*`; the matching `src/*.ts` files are `@deprecated` re-export shims | If a hotspot resolves to a 1-line `export * from './core/...'`, follow the re-export to `src/core/` and cite that — never cite the shim |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total citations to `.claude/knowledge-base/references/` ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project budget (D1) not exhausted | When exhausted, mark remaining Qx for that project BLOCKED with reason "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated sections + ≥ 1 ADR synthesizes a decision | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions taken (codegen-vs-handwritten, error model, iteration patterns)
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r4-sdk-typescript-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules — D1/D2 invoke KISS, D3 invokes Rule 9 (Não Reinvente) + `architecture.md` (DIP) + `testing.md` (pyramid)
