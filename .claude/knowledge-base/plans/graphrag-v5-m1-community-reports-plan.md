---
slug: graphrag-v5-m1-community-reports
milestone_id: M1
roadmap: ROADMAP-v5.md
created_at: 2026-07-12
goal: Generate one metered LLM community report (summary + embedding) per community, cache-reused by content sha, proven by an integration test.
---

# Plan: GraphRAG v5 M1 — Community report generation (metered LLM summary per community)

> **Version 1.0** — For each community M0 detected, generate an LLM **community report** (title +
> summary + findings) from the community's member entities and intra-community-edge chunk provenance,
> embed the report text, and persist both onto the community — behind the `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS`
> flag, best-effort, with a per-run **cost meter + hard ceiling** (fail-closed) and a **content-sha
> report cache** that survives M0's community re-detection so unchanged communities never re-pay the
> LLM. Fills the nullable `summary`/`embedding` columns M0 shipped. Foundation for M2 (`strategy:'global'`).

## Goal

> "Enable ingest to generate a metered LLM community report (title + summary + findings) and its
> embedding for each detected community — reusing a cached report when the community's content sha is
> unchanged — measured by `community-reports.integration.test.ts` asserting a seeded two-cluster
> collection produces two persisted reports (summary + 1536-dim embedding), the second ingest reuses
> both (zero new LLM calls), and generation halts when the cost ceiling is exceeded."

## Context

ROADMAP-v5 M1. M0 shipped `graph_communities` (members + intra-community-edge provenance) with nullable
`summary` + `embedding vector(1536)`. M1 is the middle stage of global-sensemaking: it turns each
structural community into a durable, inspectable LLM report + embedding that M2's `strategy:'global'`
map-reduce answers from. It is the one expensive stage in v5, so per the evidence-first doctrine it is
metered (token/cost + hard ceiling, fail-closed) and cached (content-sha reuse) — the two things
Microsoft GraphRAG's summarize path lacks. Grounded in the M1 blueprint
(`knowledge-base/discoveries/blueprints/graphrag-v5-m1-community-reports-blueprint.md`).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | ~692 | `13497d2` (2026-07-12) | Drizzle schema (source of truth) | `graph_communities` unchanged; add `graph_community_reports` cache table |
| `packages/core/src/domain/graph-store/community-store.ts` | 148 | `13497d2` (2026-07-12) | M0 community persistence port | `replaceCommunities`/`countByWorkspace` backward-compatible; add report read/write methods |
| `packages/core/src/domain/graph-store/index.ts` | ~26 | `13497d2` (2026-07-12) | graph-store barrel | existing exports unchanged; add report types |
| `packages/core/src/domain/graph-store/community-report.ts` (NEW) | 0 | — | (NEW) — report context builder + prompt + sha | — |
| `packages/core/src/domain/graph-store/community-report.test.ts` (NEW) | 0 | — | (NEW unit) | — |
| `packages/core/src/domain/pipeline/stages/community-reports-stage.ts` (NEW) | 0 | — | (NEW) — best-effort metered report pass | — |
| `packages/core/src/domain/pipeline/index.ts` | ~110 | `13497d2` (2026-07-12) | pipeline barrel | existing exports unchanged; add report stage |
| `packages/api/src/worker.ts` | ~765 | `13497d2` (2026-07-12) | worker composition root | `LOOPKNOWLEDGE_GRAPH_COMMUNITIES` unchanged; add `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` + LLM/embedder inject |
| `packages/api/src/worker-stage-executor.ts` | ~310 | `13497d2` (2026-07-12) | stage executor | community stage unchanged; call report stage after it |
| `packages/api/src/server/providers/llm-provider-selection.ts` | ~55 | `ef71e67` | LLM selection (createApp-only, the worker-never-LLM convention) | reused; that asymmetry is relaxed per ADR-M1-4 |
| `packages/core/src/infrastructure/db/migrations/0020_*.sql` (NEW) | 0 | — | (generated) | — |
| `packages/core/tests/integration/graph-store/community-reports.integration.test.ts` (NEW) | 0 | — | (NEW integration) | — |
| `CHANGELOG.md` | — | — | Public contract (Rule 6) | Append under `[Unreleased] § Added` |

### Current callers / dependents

- **Symbol:** `CommunityStore` in `packages/core/src/domain/graph-store/community-store.ts:39`
  - **Callers (production):** `packages/core/src/domain/pipeline/stages/communities-stage.ts:24`, `packages/api/src/worker.ts:759`
  - **Callers (tests):** `community-store.test.ts`, `graph-communities.integration.test.ts`
  - **External:** no.
- **Symbol:** `LlmProvider.generate` in `packages/core/src/domain/llm-providers/types.ts`
  - **Callers (production):** `pipeline/answer.ts:55,78`, `graders/llm-grader.ts:63,89`, `query-rewriter/llm-query-rewriter.ts:25`
  - **External:** no — M1 adds the first ingest/worker-path caller.
- **Symbol:** `selectEmbedder` in `packages/api/src/server/providers/embedder-selection.ts`
  - **Callers (production):** `worker-stage-executor.ts:40` (already worker-side)

### Domain glossary

- **community report** — an LLM-generated `{title, summary, findings[]}` summary of a community, plus its embedding; the durable topic-map artifact M2 answers from.
- **report_sha** — a sha256 over a community's stable content (sorted member entity ids + sorted source_chunk_ids); the cache key that decides report reuse.
- **cost ceiling** — a per-run USD/token cap; when exceeded, report generation halts (fail-closed), leaving already-written reports intact.
- **report cache** — `graph_community_reports(workspace_id, collection_id, report_sha, …)` — survives M0's community DELETE+INSERT so unchanged communities reuse their report.
- **findings** — the 5-10 `{summary, explanation}` insights in a report (MS GraphRAG structure).

### Architecture boundaries affected

- **domain (inner)** — `community-report.ts` (pure context-builder + prompt + sha; no I/O) and new `CommunityStore` methods (persistence). DIP: the LLM provider + embedder are injected into the stage.
- **application (pipeline)** — `community-reports-stage.ts` orchestrates read-communities → sha-cache lookup → LLM+embed on miss → persist, metered. Best-effort (a failure never aborts ingest).
- **interface/composition (worker)** — relaxes the worker-never-LLM convention: the worker now selects an `LlmProvider` (first ingest-path LLM) + injects it + the embedder into the report stage. Outer→inner only.

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/graphrag-v5-m1-community-reports-blueprint.md` — the M1 deep-research (MS report method + our LLM/embedder/metering baseline + 5 ADRs). Cited throughout.
- **Internal (M0):** `knowledge-base/plans/graphrag-v5-m0-community-detection-plan.md` — the community surface M1 summarizes.
- **Reference (MS GraphRAG):** `references/graphrag/packages/graphrag/graphrag/prompts/index/community_report.py:5-153` (the MIT report prompt ported in ADR-M1-1) + `operations/summarize_communities/graph_context/context_builder.py:63-193` (per-community context) + `config/defaults.py:80-81` (8k input / 2k output budgets).
- **Reference (our metering):** `packages/api/dogfood/metering.ts` (the `meteringLlmProvider` decorator shape reused) + `pricing.ts` (`costUsd`).
- **Internal (sha-dedup precedent):** `schema.ts:191-243` — `documents.sha256_hash` partial-unique-index pattern (R4.1.3 D4) the report cache mirrors.

## Objective

- [ ] `graph_community_reports` cache table (migration 0020) + `report_sha` derivation, isolation-tested.
- [ ] `CommunityStore` gains a members/report read + `updateCommunityReport` writer + cache read/write.
- [ ] A pure `buildReportContext` + ported MIT prompt + `report_sha` (deterministic).
- [ ] A metered `communityReportsStage` behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` — LLM report + embedding per community, sha-cache reuse, per-run cost ceiling (fail-closed), best-effort, metrics.
- [ ] Worker relaxes the worker-never-LLM convention (injects `LlmProvider` + embedder); full gate chain green; `/review` = READY_TO_MERGE.

## ADRs

### D1 — Port the MS `COMMUNITY_REPORT_PROMPT` (MIT) + its JSON schema

- **Decision:** adopt MS GraphRAG's community-report prompt + structured `{title, summary, findings[], rating, rating_explanation}` schema; drop claims/covariates + the text-unit variant (we have neither).
- **Rationale:** battle-tested, traceable (grounding citations), MIT-licensed; a hand-written prompt is unproven (parsimony rung — reuse).
- **Alternatives considered:** hand-write a prompt — rejected (unproven, MS's is the field standard).
- **Consequences:** faithful, smaller TS port (M0 already produced communities).

### D2 — Per-run cost meter + hard ceiling (fail-closed)

- **Decision:** wrap the injected `LlmProvider`/`Embedder` in metering decorators (accumulate `LlmResponse.usage`), price via a `costUsd` table, and halt/skip generation when a configurable `LOOPKNOWLEDGE_GRAPH_REPORTS_USD_CAP` (or token cap) is exceeded — leaving already-written reports intact.
- **Rationale:** MS has no cost gate; a metered product cannot ship unbounded ingest LLM spend (the v5 constraint). Reuses the `metering.ts` decorator shape.
- **Alternatives considered:** `TokenBucket` rate-limit only — rejected (rate ≠ spend); no cap — rejected (surprise bill, the blueprint's #1 risk).
- **Consequences:** a large corpus halts report generation at the cap (fail-closed, surfaced via metric), never a runaway bill.
- **Implemented as (reconciliation):** a **token** cap (`LOOPKNOWLEDGE_GRAPH_REPORTS_TOKEN_CAP`, metric `graph_community_reports_tokens`), not a USD cap — tokens are the deterministic, provider-agnostic cost driver, so a per-USD pricing table is deferred. The env is parsed fail-fast (non-finite/negative throws at worker boot; unset = no cap; 0 = generate nothing) so a typo can never silently disable the ceiling.

### D3 — Report cache keyed by `report_sha` to survive M0's community wipe + avoid re-paying

- **Decision:** `graph_community_reports(workspace_id, collection_id, report_sha PK-within-scope, title, summary, full_content, findings jsonb, embedding vector(1536), …)` keyed on sha256 of the community's stable content (sorted `member_entity_ids` + sorted `source_chunk_ids`). M1 computes the sha, reuses the cached report on hit (no LLM call), else generates + caches; then writes `summary`+`embedding` onto the fresh `graph_communities` row from the cache.
- **Rationale:** M0's `replaceCommunities` DELETE+INSERTs communities each ingest (new uuids) — summaries on those rows are destroyed next pass and every community re-pays LLM cost. A scope-keyed cache table survives the wipe (mirrors the documents R4.1.3 D4 sha-dedup).
- **Alternatives considered:** change M0 to upsert-preserve communities — rejected (retroactively complicates M0's shipped batch-replace); no cache — rejected (re-pays LLM every ingest).
- **Consequences:** unchanged communities reuse reports across ingests (metric `graph_community_reports_reused`); the cache grows with distinct community contents (bounded by real churn; a later GC is out of M1 scope).

### D4 — Relax the "worker never invokes an LLM" asymmetry (the worker-never-LLM convention)

- **Decision:** import `selectLlmProvider` into the worker and inject it (+ the already-worker-side embedder) into the report stage, behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` (gated on `graphCommunities===true`), best-effort.
- **Rationale:** M1 is the first ingest-path LLM caller; the report data lives at ingest-time. The prior the worker-never-LLM convention asymmetry (`llm-provider-selection.ts:16-19`) is a convention, not a correctness constraint; relaxing it is the minimal wiring.
- **Alternatives considered:** a separate CLI/job for reports — deferred (ingest-time is where the community data is; a job re-reads it).
- **Consequences:** the worker now depends on an LLM provider when the flag is on; off by default → ingest byte-identical.

### D5 — Simplify roll-up: raw-context-only if communities fit the budget; defer mixed-context

- **Decision:** build each community's report from its raw members+edges context, truncated to a token budget (~8000); do NOT port MS's mixed-context child-report substitution unless a community overflows.
- **Rationale:** YAGNI — if M0 communities fit the budget, independent summarization is correct and far simpler; mixed-context adds `build_mixed_context` machinery for an overflow we may not hit.
- **Alternatives considered:** port full mixed-context now — rejected (YAGNI until a real community overflows).
- **Consequences:** a community whose raw context exceeds the budget is truncated (highest-degree-first), documented; roll-up is a later addition if needed.
- **Implemented as (reconciliation):** the report context feeds member entity NAMES + intra-community RELATIONSHIPS (src/dst names + weight, sorted by weight desc). Entity *descriptions* are NOT fed — the M19 `graph_entities` schema stores no description column (only name/type), so descriptions are genuinely unavailable, not dropped by choice. Mixed-context child-report roll-up remains deferred (YAGNI).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| LLM cost on a large corpus (one call per new community) | High | per-run cost ceiling (D2, fail-closed) + sha-cache reuse (D3) + flag off by default | core |
| Report cache table grows unbounded over churn | Low | keyed by content sha (dedups identical content); GC deferred (documented, out of M1 scope) | core |
| Worker now needs an LLM provider (the worker-never-LLM convention relaxation) | Medium | flag-gated; off by default → ingest byte-identical; stub provider when no key | core |
| Non-deterministic LLM output makes tests flaky | Medium | deterministic fake `LlmProvider` in unit/integration (real OpenAI only in dogfood); assert structure + persistence, not exact wording | core |
| A community's raw context overflows the token budget | Low | highest-degree-first truncation (D5); documented; mixed-context roll-up deferred | core |

## Unresolved Questions

- Q1 — What USD/token ceiling default is right? Resolved at plan time: default the cap to a conservative token budget (env-overridable `LOOPKNOWLEDGE_GRAPH_REPORTS_USD_CAP`, unset = a documented sane default); tuning is operator config, not M1 code.
- Q2 — Should reports embed the full report text or just the summary? Resolved: full report text (title+summary+findings), matching MS (`generate_text_embeddings.py:67`) — better global-search recall (D1).
- Q3 — Does M0's community wipe race the report cache? Resolved: the cache is a separate table keyed by sha, not by community id — M0's `replaceCommunities` never touches it (D3).

## Dependency Graph

```
Phase 0 (schema + cache table) ──▶ Phase 1 (store: read + write + cache) ──▶ Phase 3 (report stage + worker wiring)
                                            ▲                                        │
Phase 2 (report context + prompt + sha) ────┘                                        ▼
   (pure, no I/O — parallel with Phase 1)                              Final Phase (integration validation)
```

---

## Phase 0: Schema + report cache table

**Objective:** Add `graph_community_reports` (scope + report_sha + report fields + embedding) mirroring the M0/M19 scoping idioms.

### T0.1 — Add `graph_community_reports` to `schema.ts` + generate migration 0020

#### Objective
Define the cache table: `id`, `workspace_id`(FK cascade), `collection_id`, `report_sha`, `title`, `summary`, `full_content`, `findings jsonb`, `embedding vector(1536)`, `created_at`; unique index on `(workspace_id, collection_id, report_sha)`.

#### Why this step (action + reasoning)
1. **What this step does** — add one `pgTable` after `graph_community_members`, then `drizzle-kit generate` → 0020.
2. **Why it is necessary now** — the cache is the survives-M0-wipe store the report stage reads/writes (ADR-M1-3); every downstream phase needs it. Schema is the source of truth (drizzle push).

#### Evidence
`schema.ts:428-482` (M0 community tables to mirror), `schema.ts:191-243` (documents sha partial-unique-index precedent), M1 blueprint § "Coverage Corner 3".

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add graph_community_reports pgTable + row types
packages/core/src/infrastructure/db/migrations/0020_*.sql (NEW, generated)
packages/core/tests/integration/_helpers/db.ts — add graph_community_reports to truncateAll (before graph_entities/communities)
```

#### Deep file dependency analysis
- `schema.ts` — add table; existing untouched. Downstream: the store (Phase 1) imports the row type.
- `_helpers/db.ts:37` `truncateAll` — add `graph_community_reports` to the cascade. Downstream: every integration test.

#### Deep Dives
- **Data structures:** `graph_community_reports { id text PK, workspace_id text NOT NULL DEFAULT 'default' FK→workspaces cascade, collection_id text NOT NULL, report_sha text NOT NULL, title text NOT NULL, summary text NOT NULL, full_content text NOT NULL, findings jsonb NOT NULL DEFAULT '[]', embedding vector(1536), created_at timestamptz DEFAULT now() }`.
- **Index:** `UNIQUE (workspace_id, collection_id, report_sha)` = `graph_community_reports_scope_sha`; `INDEX (workspace_id)`.
- **Invariants:** workspace_id FK cascade (Model-B); `embedding` nullable (defensive; a report always embeds, but a failed embed must not block the row).
- **Edge cases:** duplicate sha → ON CONFLICT reuse (idempotent cache write).

#### TDD
```
RED:     schema-level covered by the T0.2 isolation integration test (schema-only task)
GREEN:   add pgTable; run db:generate
REFACTOR: None expected
VERIFY:  pnpm --filter looprag db:generate && git status (0020 present)
```

#### Concurrency tests

(none — single-threaded) — schema definition + migration generation is a build-time single-threaded operation with no shared runtime state.

#### Acceptance Criteria
- [ ] `0020_*.sql` + `meta/0020_snapshot.json` + `_journal.json idx:20` generated (`git status` shows them).
- [ ] `truncateAll` truncates `graph_community_reports` in FK order (verified: the T0.2 integration test's `beforeEach` leaves zero rows).
- [ ] Pass: `pnpm --filter looprag typecheck` green on `schema.ts` + `db.ts`.
- [ ] Pass: size — `wc -l schema.ts db.ts` ≤ 700 / ≤ 500 lines respectively.

#### DoD
- [ ] `db:generate` clean; migration committed; `typecheck` green.

### T0.2 — Cache table applies + isolation integration test

#### Objective
Prove the cache table applies via push and is workspace-isolated + sha-idempotent.

#### Why this step
1. **What this step does** — an integration test that inserts reports in two workspaces, asserts cross-workspace reads are empty and same-sha upsert is idempotent.
2. **Why it is necessary now** — Model-B isolation is inviolable; a cache table without an isolation test is a latent leak.

#### Evidence
`graph-communities.integration.test.ts` (the isolation pattern), M1 blueprint § "Coverage Corner 1".

#### Files to edit
```
packages/core/tests/integration/graph-store/community-reports.integration.test.ts (NEW) — isolation + sha idempotency (also covers Phase 1/3 assertions)
```

#### Deep Dives
- `describeIntegration` + `setupCleanDb`; `seedWorkspaces`; assert scope-count returns only the caller's reports; same `(scope, report_sha)` upsert → one row.

#### TDD
```
RED:     reports_are_isolated_by_workspace() — insert ws A + ws B, read ws A → only A
RED:     upsert_report_by_sha_is_idempotent() — same sha twice → one row
GREEN:   (relies on T0.1 schema + T1.1 store)
REFACTOR: None expected
VERIFY:  LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag test:integration community-reports
```

#### Concurrency tests

(none — the concurrent cache write is covered by the DB unique index; the report stage runs serially per document. A parallel test would duplicate the M0 advisory-lock coverage without new signal.)

#### Acceptance Criteria
- [ ] Both tests pass against a real pgvector DB (`vitest run ... community-reports`).
- [ ] Pass: coverage ≥ 90% on the report store paths; `lint` 0 warnings.

#### DoD
- [ ] Integration test green; isolation + sha idempotency proven.

---

## Phase 1: Store — read communities + write reports + cache

**Objective:** `CommunityStore` gains report read/write + cache methods.

### T1.1 — `CommunityStore` report methods (read members, cache get/put, update community)

#### Objective
Add: `listCommunitiesForReport(scope)` → `{id, communityKey, memberEntityIds, sourceChunkIds}[]`; `getCachedReport(scope, reportSha)` → report | null; `putCachedReport(scope, report)` (ON CONFLICT sha reuse); `updateCommunityReport(scope, communityId, {summary, embedding})`.

#### Why this step (action + reasoning)
1. **What this step does** — extend the M0 store with the reads/writes the report stage needs, reusing the pinned-client + typed-error idioms.
2. **Why it is necessary now** — the report stage (Phase 3) needs a typed, tested read of a community's members/provenance + the cache + the summary writer. Separated from report-building (SRP).

#### Evidence
`community-store.ts:39-134` (the M0 port to extend), `community-store.ts:151-165` (the count pattern), M1 blueprint § "Baseline map".

#### Files to edit
```
packages/core/src/domain/graph-store/community-store.ts — add 4 methods
packages/core/src/domain/graph-store/community-store.test.ts — unit (mapping w/ fake pool)
packages/core/src/domain/graph-store/index.ts — export new report types
```

#### Deep file dependency analysis
- `community-store.ts` — new methods on `CommunityStore` (same `PoolLike` seam). Downstream: the report stage + integration test.

#### Deep Dives
- **Signatures:** `interface CommunityReport { reportSha; title; summary; fullContent; findings: {summary:string;explanation:string}[]; embedding: number[] | null }`. `listCommunitiesForReport` joins `graph_communities` ⋈ `graph_community_members`. `putCachedReport` INSERT … ON CONFLICT (workspace_id, collection_id, report_sha) DO NOTHING (cache is immutable per sha). `updateCommunityReport` UPDATE `graph_communities` SET summary, embedding WHERE id AND workspace_id.
- **Invariants:** all scoped by workspace+collection; typed `CommunityStoreError` on failure.
- **Edge cases:** no communities → `[]`; cache miss → null; embedding null allowed.

#### TDD
```
RED:     list_communities_for_report_returns_members_and_provenance() — fake pool, assert SQL join shape
RED:     get_cached_report_returns_null_on_miss()
RED:     put_cached_report_is_idempotent_on_sha() — ON CONFLICT DO NOTHING
RED:     update_community_report_is_scoped() — UPDATE carries workspace_id
RED:     db_failure_raises_typed_error() (negative case)
GREEN:   implement the 4 methods
REFACTOR: extract a row-mapper if shared
VERIFY:  pnpm --filter looprag test community-store
```

#### Concurrency tests

(none — single-threaded) — the store methods are single statements; the report stage runs serially per document. The cache's concurrent-write safety is the DB unique index, asserted by T0.2's idempotency test.

#### Acceptance Criteria
- [ ] `community-store.test.ts` passes 5/5 via `pnpm --filter looprag test community-store`, including `db_failure_raises_typed_error()` asserting 1 `CommunityStoreError`.
- [ ] Pass: `pnpm --filter looprag test:coverage` 100% on the new store methods; `lint` 0 warnings; `wc -l` ≤ 500.

#### DoD
- [ ] Methods exported; unit + the T0.2 integration green.

---

## Phase 2: Report context + prompt + sha (pure)

**Objective:** A pure module building the LLM context, the ported prompt, and the deterministic report_sha.

### T2.1 — `community-report.ts` — context builder + prompt + report_sha

#### Objective
`buildReportContext({members, edges}, budgetTokens)` → a budgeted CSV-style string; `reportPromptMessages(context, maxWords)` → `Message[]` (ported MIT prompt); `reportSha(memberEntityIds, sourceChunkIds)` → sha256 (deterministic); `parseReportResponse(text)` → validated `{title, summary, findings[]}`.

#### Why this step (action + reasoning)
1. **What this step does** — the pure IP of M1: assemble+truncate context, build the prompt, hash the stable content, validate the LLM JSON. No I/O → unit-testable + deterministic.
2. **Why it is necessary now** — the stage (Phase 3) orchestrates these pure pieces; separating them (SRP) makes the LLM-dependent stage thin and the logic fully testable without a provider.

#### Evidence
`references/graphrag/.../prompts/index/community_report.py:5-153` (the MIT prompt), `.../graph_context/sort_context.py:34-54,116-120` (context serialization + truncation), M1 blueprint § "Coverage Corner 4".

#### Files to edit
```
packages/core/src/domain/graph-store/community-report.ts (NEW) — pure builder/prompt/sha/parse
packages/core/src/domain/graph-store/community-report.test.ts (NEW) — deterministic unit tests
packages/core/src/domain/graph-store/index.ts — export the pure fns + types
```

#### Deep file dependency analysis
- `community-report.ts` (NEW) — pure; input is members/edges (from the store), output context+prompt+sha+parsed report. Downstream: the stage.

#### Deep Dives
- **report_sha:** `createHash('sha256').update(JSON.stringify({m: [...memberIds].sort(), c: [...chunkIds].sort()})).digest('hex')` — deterministic, order-independent.
- **context:** entities section (id, name, description) + relationships section (src, dst, weight); truncate greedily to `budgetTokens` (approx by chars if no tokenizer — documented approximation).
- **prompt:** ported system+user messages with the JSON schema + `{maxWords}`.
- **parse:** JSON.parse + shape-validate (title:string, summary:string, findings: array of {summary, explanation}); on malformed → throw typed error (negative case).
- **Invariants:** `reportSha` identical for the same content regardless of input order; `buildReportContext` never exceeds the budget.
- **Edge cases:** empty members → minimal context; malformed LLM JSON → typed error.

#### Pseudo-code / Signatures
```pseudocode
reportSha(memberIds, chunkIds):
  return sha256(json({m: sort(memberIds), c: sort(chunkIds)}))

buildReportContext({members, edges}, budget):
  lines = ["Entities:"] + members.map(m => `${m.id},${m.name},${m.description}`)
  lines += ["Relationships:"] + edges.sort(byWeightDesc).map(e => `${e.src},${e.dst},${e.weight}`)
  return truncateToBudget(lines.join("\n"), budget)
```

#### TDD
```
RED:     report_sha_is_deterministic_and_order_independent() — same content, shuffled → same sha
RED:     build_report_context_truncates_to_budget()
RED:     report_prompt_includes_context_and_schema()
RED:     parse_report_response_validates_shape()
RED:     parse_report_response_rejects_malformed_json() (negative case → typed error)
GREEN:   implement community-report.ts
REFACTOR: extract truncation helper if long
VERIFY:  pnpm --filter looprag test community-report
```

#### Concurrency tests

(none — single-threaded) — pure functions over in-memory data with no shared state.

#### Acceptance Criteria
- [ ] `community-report.test.ts` passes 5/5 via `pnpm --filter looprag test community-report`, including `report_sha_is_deterministic...` (deep-equal sha on shuffled input) + `parse_report_response_rejects_malformed_json()` (1 typed error).
- [ ] Pass: `test:coverage` 100% on `community-report.ts`; `lint` 0 warnings; `wc -l` ≤ 500; complexity ≤ 10 per function.

#### DoD
- [ ] Pure module exported; deterministic; unit green.

---

## Phase 3: Report stage + worker wiring (metered, best-effort)

**Objective:** A best-effort metered stage behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS`, wired in the worker.

### T3.1 — `community-reports-stage.ts` + worker LLM/embedder inject + cost ceiling + metrics

#### Objective
`communityReportsStage(deps, target)`: for the scope's communities, compute `report_sha`, reuse the cached report on hit (no LLM), else `LlmProvider.generate` + `Embedder.embed` + cache it, then `updateCommunityReport`; meter tokens/cost with a per-run ceiling (halt on exceed); emit `graph_community_reports_generated` / `_reused` / cost metrics. Wired in `worker.ts` behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` (requires `graphCommunities`), injecting `selectLlmProvider` + `selectEmbedder`.

#### Why this step (action + reasoning)
1. **What this step does** — orchestrate read → sha-cache → LLM+embed on miss → persist, metered + fail-closed on the ceiling, best-effort; inject the providers at the worker composition root (relaxing the worker-never-LLM convention).
2. **Why it is necessary now** — the wiring triad: a production caller (worker) running the behavior end-to-end + the runtime metrics. Without it M1 is dead code. Cited seam: `worker.ts:748-759`, `worker-stage-executor.ts:271-284`.

#### Evidence
`worker-stage-executor.ts:271-284` (the M0 community stage hook to follow), `worker.ts:748-759` (the flag+inject pattern), `dogfood/metering.ts` (the metering decorator), M1 blueprint § "Ingest wiring seam".

#### Files to edit
```
packages/core/src/domain/pipeline/stages/community-reports-stage.ts (NEW) — best-effort metered orchestration
packages/core/src/domain/pipeline/index.ts — re-export the stage
packages/api/src/worker-stage-executor.ts — call the report stage after communitiesStage
packages/api/src/worker.ts — read LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS, inject LlmProvider + embedder + cost cap
packages/core/tests/integration/graph-store/community-reports.integration.test.ts — E2E stage (extends T0.2 file)
```

#### Deep file dependency analysis
- `community-reports-stage.ts` (NEW) — needs `{ communityStore, llmProvider, embedder, pool, usdCap?, seed? }`; best-effort (caught by the worker try/catch). Downstream: worker, pipeline barrel.
- `worker.ts` — add `graphCommunityReports = graphCommunities && env['LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS']==='true'`; when on, inject `selectLlmProvider({env})` + `selectEmbedder({env})` (first worker LLM — ADR-M1-4). `LOOPKNOWLEDGE_GRAPH_COMMUNITIES` path untouched.

#### Deep Dives
- **Flow:** `listCommunitiesForReport` → for each: `reportSha` → `getCachedReport` (hit: reuse, count `_reused`; miss: build context → generate → embed → `putCachedReport`, count `_generated`, add cost) → `updateCommunityReport`. Before each LLM call, check the running cost vs cap; if exceeded, STOP generating (fail-closed), log `graph_community_reports_halted_cost`, leave written reports intact.
- **Metrics:** `graph_community_reports_generated`, `graph_community_reports_reused`, `graph_community_reports_cost_usd` — observed in the integration test (wiring pillar c).
- **Invariants:** off by default → ingest byte-identical; best-effort → a failure logs + continues; cache reuse → deterministic zero-LLM on unchanged content.
- **Edge cases:** no communities → noop; LLM malformed → skip that community (best-effort, logged), continue; cost cap 0/unset → documented default.

#### TDD
```
RED:     stage_generates_reports_and_persists_summary_and_embedding() — fake LLM + stub embedder, assert graph_communities.summary set + embedding 1536, metric _generated non-zero
RED:     second_run_reuses_cache_with_zero_new_llm_calls() — run twice on same graph; assert the fake LLM generate call-count does not increase on the 2nd run; _reused non-zero
RED:     halts_when_cost_ceiling_exceeded() — tiny usdCap → generation stops fail-closed, partial reports intact
RED:     malformed_llm_output_skips_community_but_continues() (negative case)
GREEN:   implement stage + worker wiring
REFACTOR: None expected
VERIFY:  LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag test:integration community-reports
```

#### Concurrency tests

(none — single-threaded) — the stage runs serially per document in the worker; the cache's concurrent-write safety is the DB unique index (T0.2). No shared mutable state in the stage beyond the cost accumulator, which is per-invocation.

#### Acceptance Criteria
- [ ] Stage persists `summary` + a 1536-dim `embedding` per community + emits `graph_community_reports_generated` non-zero (metric observed in integration workload).
- [ ] Second run reuses the cache: the fake LLM `generate` call count is unchanged on the 2nd ingest (`_reused` non-zero) — asserted.
- [ ] `halts_when_cost_ceiling_exceeded()` asserts generation stops at a 0-budget cap with partial reports intact (1 integration test green, no exception).
- [ ] with `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` unset, `SELECT count(*) FROM graph_community_reports` returns 0 and the fake LLM `generate` call count is 0 after ingest (asserted in `community-reports.integration.test.ts`).
- [ ] Pass: `test:coverage` ≥ 90% (100% on the stage); `lint` 0 warnings; `wc -l` ≤ 500.

#### DoD
- [ ] Stage wired in worker; integration E2E green; cache-reuse + cost-halt + metrics observed.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v5 M1 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `graph_community_reports` storage (report text + embedding + provenance) | T0.1, T1.1 | cache table + store read/write |
| 2 | `generateCommunityReports` via injectable `LlmProvider`; deterministic fake in tests | T2.1, T3.1 | pure builder/prompt + stage; `fakeLlm` in tests |
| 3 | Cost meter (tokens/USD) per run + configurable ceiling halting generation | T3.1 | metering decorator + fail-closed cap + `_cost_usd` metric |
| 4 | No per-chunk LLM extraction reintroduced; flag defaults off | T3.1 | report is per-community only; `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` off by default |
| 5 | Idempotent: unchanged community → report reused by sha | T2.1, T1.1, T3.1 | `report_sha` cache + reuse (zero-LLM second run) |
| 6 | Model-B isolation on the new cache table | T0.2, T1.1 | isolation + sha-idempotency integration tests |

**Coverage: 6/6 functional requirements covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter looprag test` + `test:integration` green.
- [ ] Zero type errors — `pnpm --filter looprag typecheck`.
- [ ] Zero lint warnings — `pnpm --filter looprag lint`.
- [ ] File-size budget respected (every changed file ≤ 500 lines; schema.ts ≤ 700).
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`.
- [ ] Backward compatibility preserved (M0 community detection + ingest unchanged when the report flag is off).
- [ ] **Runtime-metric proof** — `graph_community_reports_generated` + `_reused` + `_cost_usd` observed in the integration test.
- [ ] **Plan archived** after `/review` = READY_TO_MERGE AND PR merged.

## Failure scenarios (external I/O — Postgres + LLM + embedder)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `LlmProvider` (LLM) | malformed / non-JSON response | inject a `fakeLlm` returning junk | that community is skipped (best-effort, logged), ingest continues; no partial/garbage report row |
| `LlmProvider` (LLM) | cost ceiling exceeded mid-run | tiny `usdCap` + a metering fake | generation halts fail-closed; already-written reports intact; `_halted_cost` metric |
| `postgres` (cache write) | DB error during `putCachedReport` | broken pool (integration) / rejecting fake (unit) | typed `CommunityStoreError`; at the stage level caught best-effort, ingest continues |
| `embedder` (embedding) | embed throws | fake embedder that rejects | community's report saved without embedding (nullable), logged; not a crash |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Prove the full M1 chain in a real workload.

### Execution
1. `pnpm --filter looprag build && typecheck && lint` — green.
2. `pnpm --filter looprag test` — unit green (sha determinism, prompt, parse, store mapping).
3. `LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag test:integration` — community-reports isolation + E2E (generate, cache-reuse zero-LLM, cost-halt) green.
4. Observe `graph_community_reports_generated` / `_reused` / `_cost_usd` in the stage integration output (pillar c).
5. `/code-quality` PASS on the new modules.

### Done when
- All green AND the metrics observed AND cache-reuse proven (zero-LLM second run) AND `/review` = READY_TO_MERGE.
