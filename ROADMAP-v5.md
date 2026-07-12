# ROADMAP v5 — GraphRAG global-sensemaking (community summarization + global query)

> Strategic roadmap for extending `@usetheo/rag` from **local/bounded** graph retrieval to
> **global-sensemaking**: answering corpus-level, aggregative questions ("what are the main themes
> across these 10k documents?", "what tensions run through the whole knowledge base?") that top-k
> vector RAG — and even the bounded 1–2 hop graph retriever shipped in M19/M20 — structurally
> cannot answer. Grounded in `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md`
> (SHIPPABLE 98.2), the shipped M19/M20 (`graph_entities`/`graph_edges` pgvector store + bounded
> `strategy:'graph'` retriever), and the Microsoft GraphRAG community-summarization method.
> Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release
> pass per milestone).
>
> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is
> `## M<N> — [ ] <name>` with Objective + Definition of Done + Dependencies. The implementing plan
> carries `milestone_id: M<N>` in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and
> writes `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.

> **Kind:** strategic successor to `ROADMAP-v2.md` (multimodal — COMPLETE), `ROADMAP-v3.md`
> (measured quality & scale — COMPLETE), `ROADMAP-v4.md` (connector catalogue — COMPLETE). Authored
> via the full 7-question inception grill at
> `.claude/knowledge-base/grills/graphrag-global-sensemaking-v5-roadmap-grill.md` (spine chosen by
> the project owner: GraphRAG global-sensemaking; the other two candidate themes — new providers,
> retrieval-SOTA — are consciously deferred to a future v6, keeping v5 to a single spine).

## Why v5, why now

The bounded graph layer is **done**: M19 shipped the eval-harness + a plain-pgvector
entity/edge store + cheap (non-LLM) extraction; M20 shipped `createGraphRetriever()` — a 1–2 hop
recursive-CTE expansion behind the `Retriever` port, selectable as `strategy:'graph'`; M22/M23 made
that strategy user-selectable on the retrieval and answer paths. That closes **local relational and
multi-hop lookup**.

What it does **not** close — and what the `graphrag-sota` blueprint explicitly reserved as the next
frontier — is **global-sensemaking**: the Microsoft-GraphRAG headline capability. A consumer with a
large corpus asking a corpus-level question still gets top-k fragments that, by construction, cannot
synthesize a global answer (the model sees 20 chunks, not the structure of the 10k docs). The
missing layer is **community summarization**: cluster the entity graph into communities (Leiden),
summarize each community into a hierarchical **community report** with one LLM call per community
(not per chunk — the ~75% cost driver the blueprint's D2 deliberately avoided stays avoided), then
answer global queries by map-reduce over those reports.

We build it now because the foundation (store + eval + `Retriever` port) is already in production,
making this a **continuation at near-zero framework risk** — the only genuinely new pieces are the
clustering pass, the per-community summarization, and the global-query strategy. And we build it the
v3 way: **prove-before-build, evidence-gated** — nothing expensive ships until the harness proves a
win on the global-sensemaking strata.

## Vision

Make `@usetheo/rag` a primitive that answers **both** lookup and sensemaking questions: keep the
Self-RAG / CRAG / web-fallback answer-quality lead and the bounded graph retriever, and add a
selectable `strategy:'global'` that returns a synthesized, corpus-level answer built from community
reports — exposed the same way `strategy:'graph'` already is, so the consuming Agent decides *when*
to use it. Still a primitive: we deliver the global-query capability as a mode; we do not become the
orchestrator.

## Scope

**In scope (v5) — the minimal end-to-end spine, evidence-gated:**

- **Community detection** over the existing `graph_entities`/`graph_edges` graph — hierarchical
  clustering (Leiden/Louvain), workspace-scoped, persisted in a new plain-pgvector `graph_communities`
  table. No LLM. No Neo4j/AGE.
- **Community report generation** — one LLM summary per community (hierarchical), behind an opt-in
  flag, idempotent (merge-by-community, fitting the M11 sha-dedup), with a token/cost meter and a
  configurable ceiling.
- **Global-query strategy** — `strategy:'global'`: map-reduce over community reports (map: partial
  answer per community at the chosen level → reduce: final synthesis), behind the existing
  `Retriever`/answer port, selectable on `/v1/answers` (+ stream). GATED on an eval win.
- **Eval + observability** — extend the M19 stratified harness's global-sensemaking strata as the
  ruler; report quality/cost/latency; expose runtime metrics (community count, report tokens,
  global-query fan-out) — wiring-triad pillar (c).

**Explicitly out of scope (v5):**

- **Agentic multi-hop orchestration** — routing between global/graph/hybrid, chaining questions, and
  multi-step planning stay with the **consuming Agent** (the blueprint's reserved boundary; reinforces
  "RAG primitive, not orchestrator").
- **A dedicated graph database** (Neo4j / Apache AGE / cypher) — communities and reports live in plain
  pgvector (proven unnecessary; Rule 9; preserves Model-B tenancy).
- **Incremental / DRIFT community maintenance as a must-have** — recomputing communities online on
  every corpus change is deferred to a **gated/stretch** milestone; the base recomputes in
  batch/re-index.
- **A graph/community exploration UI** — theo-rag is headless; visualization is the dashboard's job
  (as the Connectors page was theo-cloud #191, not theo-rag).
- **New providers/connectors and retrieval-SOTA backends (ColBERT, late-interaction, etc.)** — the two
  other candidate themes; deferred to a possible v6.

**Cost boundary (explicit):** no return to per-chunk LLM extraction — the only new LLM cost is
per-community report generation, always behind a flag + meter + ceiling.

## Constraints (inherited, non-negotiable)

- **pgvector-native, workspace-scoped.** Every new table (`graph_communities`, community reports)
  carries `workspace_id` and is queried by the resolved Principal — the Model-B invariant
  (`theo-data/CLAUDE.md`). Idempotent migrations on the M19 schema. No Neo4j/AGE.
- **DIP on the existing `Retriever` port.** `strategy:'global'` plugs in behind
  `packages/core/src/domain/retrievers/types.ts` with zero pipeline rewrite (blueprint D4); composes
  with reranker/filter/recency.
- **Measured, capped LLM cost.** Community-report generation needs an opt-in flag, a per-index
  token/cost counter, and a configurable ceiling. No per-chunk LLM extraction.
- **Injectable `LLMProvider`, deterministic tests.** Summarization uses the existing provider port;
  unit/integration tests use a deterministic fake (real OpenAI only in the live dogfood). Idempotence:
  fixed Leiden seed → stable communities → sha-reusable reports.
- **Evidence gate (Rules 10/11).** No expensive stage ships without the global-sensemaking strata
  proving a win vs baseline — the same trap-door that saved v3 from a speculative GPU-docling service.
- **TS monorepo; no heavy dep without `/deps-audit`.** Leiden/Louvain via a light, mature lib
  (parsimony rung 4) or a minimal implementation; no external Python/GPU clustering service unless the
  eval demands it (then it is its own gated milestone).

## North-star metric

**Global-Query Success Rate (GQSR)** rising release-over-release — the fraction of questions
classified as global/aggregative (by the harness strata classifier) that `strategy:'global'` answers
with an **accepted** answer (dogfood: operator marks it useful; production proxy: absence of
re-ask/fallback + thumbs-up when the integrator reports it). Target floor: **≥ 70% within 2 releases
after ship**. Vector RAG cannot move this metric — global questions are exactly where top-k fails — so
a rising GQSR is causally the global-sensemaking working (construct validity). It is a consumer
metric, not vanity (not "communities detected" or "reports generated"). It closes the loop with the
dogfood total program and prescribes the next iteration: if GQSR stalls, that triggers the gated
DRIFT/incremental milestones.

**Satellite guardrail:** LLM indexing cost per 1k chunks **flat or falling** while GQSR rises — so
global-sensemaking never "wins" by burning money.

## M0 — [ ] Community detection — Leiden/Louvain over the entity graph → `graph_communities` (pgvector)

**Objective:** Cluster the existing `graph_entities`/`graph_edges` graph into a hierarchy of
communities and persist them in a new plain-pgvector `graph_communities` table (workspace-scoped,
level, parent_community_id, member entity ids, `source_chunk_ids[]` rolled up from member edges). No
LLM. This is the cheap, reversible structural foundation — the analogue of M19 for the global layer:
it produces the clustering that M1's summarization consumes, and it is measurable on its own (community
count/size distribution at 1M-chunk scale) before any expensive stage runs.

**Definition of Done:**
- [ ] `graph_communities` migration (idempotent, `workspace_id` scoped, Model-B isolation test proving cross-tenant reads are empty).
- [ ] `detectCommunities()` — hierarchical Leiden/Louvain over the entity graph behind a flag; deterministic (fixed seed → stable assignment); idempotent re-run (merge-by-community).
- [ ] Runs within a measured memory/time budget on a ≥1M-chunk corpus (entity graph ≪ chunks); community count + size distribution reported as a metric.
- [ ] Dep (if any clustering lib) passes `/deps-audit` (CVE + licence); or a minimal in-repo implementation with unit tests.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M19 (`graph_entities`/`graph_edges` store) — shipped.
**milestone_id:** `M0`
**Top risks:** (1) clustering-lib licence/CVE or memory blow-up at scale → minimal impl + measured ceiling; (2) determinism (seed handling) so reports stay sha-reusable.

## M1 — [ ] Community report generation — one LLM summary per community (hierarchical, metered)

**Objective:** Generate a **community report** for each community — an LLM summary (title, summary,
key findings, `source_chunk_ids[]` provenance) — hierarchically (leaf communities first, roll up),
behind an opt-in ingest/index flag, idempotent (merge-by-community, sha-reused when the community is
unchanged), with a **token/cost meter and a configurable ceiling**. This is the expensive, risky
stage — one LLM call *per community* (far fewer than per chunk), gated by cost instrumentation so a
large corpus can never produce a surprise bill.

**Definition of Done:**
- [ ] `graph_community_reports` storage (workspace-scoped; report text + embedding for later selection; provenance `source_chunk_ids[]`).
- [ ] `generateCommunityReports()` via the injectable `LLMProvider` port; deterministic fake in tests (no real OpenAI in unit/integration); idempotent (unchanged community → report reused by sha).
- [ ] Cost meter (tokens in/out, USD) per index run + a configurable ceiling that halts/skips generation when exceeded, surfaced as a metric.
- [ ] No per-chunk LLM extraction reintroduced (guard/assertion); flag defaults `off`.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (communities to summarize).
**milestone_id:** `M1`
**Top risks:** (1) LLM cost at scale → hard ceiling + metric + opt-in; (2) report quality/hallucination → provenance `source_chunk_ids[]` + the M2 eval gate is the real check.

## M2 — [ ] Global-query `strategy:'global'` — map-reduce over community reports (GATED on eval)

**Objective:** Implement `createGlobalRetriever()` / `strategy:'global'` — a **map-reduce global
query**: select community reports at a chosen level (by cosine over report embeddings + level),
**map** a partial answer per report, **reduce** to a final synthesis — behind the existing
`Retriever`/answer port with zero pipeline rewrite (blueprint D4), selectable on `/v1/answers`
(+ stream) exactly like `strategy:'graph'` (reuses M22/M23). **GATED:** ship only if M0/M1 + this
strategy beat the best current baseline on the global-sensemaking strata; otherwise close as a
documented **NO-GO** (flag `off`, code retained) — a valid, evidence-backed completion (like v3
M3/M5).

**Definition of Done:**
- [ ] `strategy:'global'` behind the `Retriever` port; composes with rerank/filter/recency; no pipeline rewrite.
- [ ] Selectable e2e on `/v1/answers` + `/v1/answers/stream` (reuses the M22/M23 selection surface); contract test asserts the strategy routes to the global pipeline.
- [ ] Eval on the M19 harness global-sensemaking strata: `strategy:'global'` win-rate ≥ 60% vs the best of {hybrid+rerank, graph-bounded}; **no regression** on local-fact / multi-hop stratas.
- [ ] Global-query p95 latency within a declared budget; fan-out reported as a metric.
- [ ] If the win-rate gate fails: NO-GO audit at `.claude/knowledge-base/audits/`, flag `off`, code retained. Else: flag ships selectable.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0, M1; M19 harness; M22/M23 strategy-selection surface — shipped.
**milestone_id:** `M2`
**Top risks:** (1) global-sensemaking loses vs baseline on this corpus (arXiv:2506.05690 — GraphRAG often loses outside relational queries) → the gate does its job, NO-GO is honest; (2) map-reduce latency/token blow-up → level selection + p95 budget + fan-out metric.

## M3 — [ ] Live dogfood + GQSR instrumentation — global-sensemaking across API/SDK/MCP

**Objective:** Prove `strategy:'global'` on **real infrastructure** end-to-end (API + SDK + MCP)
with a global-sensemaking dogfood scenario, and wire the **GQSR** north-star: classify global queries,
record accepted/rejected, and emit GQSR + the cost-per-1k-chunks satellite as metrics. This is the
milestone that turns the benchmark win (M2) into a measured production signal and closes the loop with
the dogfood total program (`[[project-dogfood-total-program]]`).

**Definition of Done:**
- [ ] A dogfood scenario `sN-global-sensemaking` (real Postgres + real OpenAI) that ingests a corpus, builds communities+reports, asks a global query via API/SDK/MCP, and records the outcome.
- [ ] GQSR computed from real runs (global-query classified → accepted signal) + emitted as a metric; cost-per-1k-chunks satellite emitted alongside.
- [ ] Evidence file under `knowledge-base/dogfood/evidence/` per the dogfood-run golden rule (frontmatter compliant); parity across the exercised surfaces.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M2 (a shipped, selectable `strategy:'global'`); the dogfood-run harness.
**milestone_id:** `M3`
**Top risks:** (1) GQSR proxy noise (accept signal is soft) → operator-marked useful in dogfood as the anchor, production proxy as secondary; (2) real-OpenAI cost/flakiness in CI → live dogfood is WARN-only (per the dogfood-run golden rule), never a hard gate.

## M4 — [ ] DRIFT / incremental community maintenance — GATED on GQSR stall (stretch)

**Objective:** Recompute affected communities + reports incrementally as the corpus changes (DRIFT-style
update) instead of a full batch re-index — **only if** GQSR stalls or the batch-recompute cost becomes
the bottleneck. GATED: run against the M3 GQSR + cost evidence; if the batch path is cheap enough and
GQSR is healthy, close as an evidence-backed **not-needed-now** (a valid completion, like v3 M3/M5). The
reopen trigger is a documented GQSR/cost signal.

**Definition of Done:**
- [ ] Decision audit at `.claude/knowledge-base/audits/` reading the M3 GQSR + cost-per-1k-chunks evidence: BUILD or NOT-NEEDED-NOW with the reopen trigger stated.
- [ ] If BUILD: incremental `updateCommunities()` (only touched communities recomputed; reports regenerated by sha-diff), idempotent, workspace-scoped, metered; win preserved on the harness; cost-per-update reported.
- [ ] If NOT-NEEDED-NOW: the audit is the deliverable; no speculative code (Rules 10/11).
- [ ] Full gate chain green (when BUILD); `/review` = READY_TO_MERGE.

**Dependencies:** M3 (GQSR + cost evidence to gate on).
**milestone_id:** `M4`
**Top risks:** (1) building incremental maintenance nobody needs (speculative expense) → the gate + audit prevent it; (2) if built, correctness of partial recompute vs full re-index → sha-diff + harness re-run as the check.

---

## References (already cloned — no new SOTA clones needed)

| Peer | Path | Supports |
|---|---|---|
| Microsoft GraphRAG | `.claude/knowledge-base/references/graphrag/` | Canonical community-summarization method: Leiden clustering, hierarchical community reports, map-reduce global search. Primary prior art for M0–M2. |
| LightRAG | `.claude/knowledge-base/references/lightrag/` | Plain-pgvector graph storage (no Neo4j/AGE), dual-level (local/global) retrieval — the proof that global-sensemaking does not require a graph DB. Supports M0–M2. |
| LangGraph | `.claude/knowledge-base/references/langgraph/` | Map-reduce / fan-out orchestration patterns (reference only — orchestration itself stays with the consuming Agent, out of scope). Supports M2's internal map-reduce shape. |
| R2R | `.claude/knowledge-base/references/r2r/` | Ingestion + graph-extraction pipeline patterns already used through M19. Supports M0/M1 wiring. |
| LlamaIndex | `.claude/knowledge-base/references/llama-index/` | Community-summarization / knowledge-graph index patterns for content-shape and report structure. Supports M1. |

## Prior art in this repo (consume, do not re-derive)

- `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (SHIPPABLE 98.2) — the discovery that ratified GO-STAGED and reserved global-sensemaking as the next frontier.
- `.claude/knowledge-base/plans/graphrag-stage1-plan.md` + `graphrag-stage2-plan.md` — the M19/M20 plans; the store, harness, and `Retriever`-port patterns M0–M2 extend.
- `.claude/knowledge-base/audits/graphrag-strategy-e2e-eval-2026-07-11.md` — the M22/M23 strategy-selection eval; the surface M2 reuses for `strategy:'global'`.

## Notes on right-sizing (honesty)

- This is a **strategic successor roadmap** (like v2/v3/v4), authored via the full 7-question inception
  grill because the spine (global-sensemaking) is a genuinely new intent, not a catalogue continuation.
  The grill log is the provenance: `.claude/knowledge-base/grills/graphrag-global-sensemaking-v5-roadmap-grill.md`.
- **Evidence-gated throughout** (the v3 doctrine): M0 is cheap/reversible; M1 is the metered LLM spend;
  M2 is GATED on a harness win (NO-GO is a valid completion); M4 is GATED on a GQSR/cost stall. We will
  not ship community summarization speculatively — the harness decides.
- **Single spine.** New providers and retrieval-SOTA (the two other themes raised) are consciously
  deferred to a possible v6. v5 does one thing: make the primitive answer global questions.
- Milestones are ordered by dependency, not preference: **M0→M1→M2 is the must-have spine**; **M3 wires
  the north-star**; **M4 is gated stretch** — cut or defer on the evidence.
