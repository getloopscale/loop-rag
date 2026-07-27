# ADR 0009 — Remove the GraphRAG retrieval substrate on carrying-cost grounds

**Status:** Accepted (2026-07-26)
**Milestone:** ROADMAP-v9 M2 (excise the GraphRAG retrieval substrate)
**Deciders:** theo-rag maintainers (subject to owner override at PR review)
**Supersedes:** `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` (CONDITIONAL GO, 2026-07-14)
**Executed by:** plan `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md` tasks T0.1 … T3.3

## Context

ADR 0006 recorded **CONDITIONAL GO** on GraphRAG global-sensemaking on 2026-07-14. It authorised a
thin productionisation path (v8 M4–M6) on the strength of a gold-free community-hit *proxy*, while
declaring the core question — "does global beat vector on **answer quality** at **true** scale?" —
open, and binding v8-M8 to answer it.

The thin path was built. It was never operated. Four roadmaps after the substrate landed:

- `THEORAG_GRAPH_EXTRACTION` — the flag that makes the substrate non-empty — is set in **zero
  deployments and zero CI jobs** (`ROADMAP-v9.md:199`). The gate never opens.
- Consequently `strategy:'graph'` and `strategy:'global'` reach `graphWithVectorFallback`
  (`packages/api/src/server/providers/retriever-selection.ts:75-99`), which catches the empty result
  and silently re-issues the query as `strategy:'vector'`. The public contract advertises five
  retrieval strategies; three of them do anything.
- The unexecuted capability nonetheless carries: **9 environment flags** (7 × `THEORAG_GRAPH_*`,
  2 × `THEORAG_QUERY_ROUTER*`), **6 database tables**, **4 declared dependencies**
  (`graphology`, `graphology-communities-louvain`, `seedrandom`, `@types/seedrandom`), roughly
  **2,100 lines** of unreachable production code, an eval family, and six live dogfood scenarios.
- The only answer-shaped metric ever taken still favours vector: v7-M7 `recall_at_k` measured
  always-vector **0.7167** against router-global **0.3667** (ADR 0006 § Disconfirming #2).
- The query router that selects those strategies was measured at **50.0%** classification accuracy
  (ADR 0006 § Disconfirming #4) — a coin flip.

ROADMAP-v9 is a remediation roadmap: it pays measured debt rather than adding capability. Its
§ "Por que v9, por que agora" item 5 names this defect precisely — two of five public retrieval
strategies are a silent no-op. M2 is the subtraction.

## Decision

**Remove the GraphRAG retrieval substrate.** Concretely: the `graph` and `global` strategy values
and every dispatch path that could answer them; the two retrievers; the LLM extractors and the
per-collection extractor selector; the community store, community detection and community reports;
the query router; the three GraphRAG ingest stages; the nine flags; the four dependencies; and the
two `/v1/collections/{id}/communities*` routes.

**The basis of this decision is carrying cost, not evidence against GraphRAG.** The option value of
an unexecuted capability no longer justifies the flags, tables, dependencies, dead code and public
contract surface it obliges us to carry and to keep honest.

## Why this is NOT a falsification

ADR 0006's revisability clause is specific: the verdict downgrades *"if M8's answer-quality
measurement at scale CONTRADICTS the proxy"* (`0006-v8-corpus-scale-global-verdict.md:123-125`).

**M8 did not contradict it.** It returned **`NORTH_STAR_INCONCLUSIVE`**
(`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3`) and named a definitive
answer-quality-at-scale eval as *the v9 follow-up* (`:17`). The clause never fired, because the
measurement that would fire it was never taken.

**That eval is hereby DECLINED, not completed.** This milestone deletes the substrate the eval
would have measured, and it does so without running the eval. No claim is made, here or anywhere
else in this record, that evidence disproved GraphRAG. The evidence is silent on the core question
and remains silent. What changed is not the science — it is our willingness to keep paying for an
open question nobody is working to close.

Stating this plainly is the point of the record. Asserting a scientific result we did not obtain,
in order to make a subtraction look better justified than it is, would be fabrication (Unbreakable
Rule 3) and would corrupt the audit trail that ADR 0006 exists to protect.

## Alternatives considered

- **Run the answer-quality-at-scale eval first, then decide.** REJECTED — genuinely defensible, and
  the honest reason for rejecting it is cost, not merit. The eval needs a working extraction
  pipeline at scale; the substrate's gate has never been opened in any deployment, so running it
  means first operationalising a capability nothing consumes, purely to earn the right to delete it.
  The measurement would cost more than the answer is currently worth to us. The reopen condition in
  `## Verification` is what keeps this alternative available rather than foreclosed.
- **Claim the evidence disproved GraphRAG and downgrade 0006 to NO-GO.** REJECTED as fabrication.
  M8 was inconclusive; the proxy signal it reported was real and grew with corpus size. Recording a
  refutation we never obtained would be a Rule 3 violation and would poison every downstream reader
  of this decision.
- **Keep the substrate, gated, and revisit later.** REJECTED — this is the status quo, and the
  status quo is precisely what this ADR prices. Four roadmaps of "revisit later" produced zero
  executions and a public contract that lies about what two of its five strategy values do.
- **Delete the code silently and leave ADR 0006 Accepted.** REJECTED — a reversal without a
  superseding record breaks the audit trail, which is the one thing `ROADMAP-v9.md:202` makes a
  closing condition of this milestone.
- **Keep the tokens as members that parse and then raise a bespoke error.** REJECTED — it adds a
  permanent special case to the contract module for a consumer base measured at zero on npm, when
  the already-declared validator produces a typed field-level rejection for free.

## Consequences

### Removed

- The `graph` and `global` values from the public retrieval strategy enum, at all seven declaration
  sites (the canonical `z.enum` plus six hand-duplicated literals in the OpenAPI defs, the MCP tool
  schemas and the SDK's hand-written union). A request carrying `strategy:'graph'` now receives a
  typed **422** whose message names the removal and the replacement — never a silent vector result.
- `graphWithVectorFallback` and the two dispatch branches; the graph and global retrievers; the LLM
  extractors and `select-extractor`; `community-store`, `community-detection`, `community-report`;
  the `extract` / `communities` / `community-reports` ingest stages; the query router end to end.
- The `./query-classifier` public subpath export from `@usetheo/rag` — a published-surface removal.
- `GET /v1/collections/{id}/communities` and `GET /v1/collections/{id}/communities/{key}/report`.
- Nine environment flags, four declared dependencies, the v8 eval family, six dogfood scenarios.
- **(Review round, 2026-07-27.)** Nine modules under `packages/core/src/domain/eval/` —
  `gate-verdict`, `m1-verdict`, `m5-verdict`, `scale-curve`, `posture-gate`, `northstar-verdict`,
  `aggregate-runs`, `classifier-metrics`, `community-hit` — and the **34 symbols** they published (15 values + 19 type aliases, measured from the barrel diff)
  on the `@usetheo/rag/eval` subpath. Each had exactly one consumer at `13f33e61`, a
  `packages/core/eval/run-v8-*.ts` runner this milestone deleted, and none afterwards. They are
  **not** retained as a rebuild seam: `## Verification` asks for *measurements*, and it is the six
  undropped tables — not these scoring functions — that keep a rebuild cheap. A rebuilt gate would
  be written against whatever hypothesis fires the reopen condition, not against the v8 verdicts.
  `gate-verdict` also published `GLOBAL_CONFIG = 'global'`, the exact literal this milestone turned
  into a 422 — a published constant contradicting the contract that rejects it.
  `metrics`, `evaluator`, `baseline`, `curve-fit` and `types` are kept: each still has a live
  consumer (`eval/run-fixtures.ts`, `eval/run-live.ts`, `eval/scale-bench.ts`, or a core
  integration test).
- **(Review round, 2026-07-27.)** The `router` block of `GET /v1/analytics`, the `RouterCounters`
  port type and the three `QueryEvent.query_router_*` write fields; and `PipelineDeps.graphStore`.
  Both were surfaces this milestone left standing after deleting every producer that fed them —
  the same defect class the milestone exists to remove, one layer down. See the CHANGELOG entries
  for the measurement behind each. The `query_events` columns are NOT dropped (see § Deferred).

### Kept — deliberately, against the roadmap's own amended list

- **`domain/rerankers` in full.** The roadmap's 2026-07-26 amendment lists it for removal; the
  measurement contradicts the roadmap. `rerank` / `rerank_top_n` are shipped public parameters on
  three endpoints, reranking runs *after* retrieval and composes with any strategy, and
  `retriever-selection.ts` contains no reranking code at all. Deleting it would remove live product.
  The roadmap text is wrong on this item and should be corrected.
- **`createHeuristicExtractor` and the `Extraction` types.** Called live at
  `packages/api/src/server/handlers/documents.ts:240` in the OKF wiki materialisation path;
  `wiki/okf-producer.ts:56` types its only parameter as `Extraction`.
- **`domain/graph-store`, with its port narrowed to three members** (`upsertEntities`, `upsertEdges`,
  `listGraph`). The always-on wiki link-graph stage writes through it ungated
  (`wiki-link-stage.ts:67,87`); deleting it would stop all ingest.
- **`GET /v1/collections/{id}/graph`.** `listGraph` applies no `type` filter and the wiki feed writes
  `type='wiki_page'` rows into the same table, so this endpoint returns real data in any wiki-using
  deployment. Its documentation is rewritten to say what it now serves. Its `level` query parameter
  is retained but **inert** — nothing writes community levels any more — and the OpenAPI description
  says so verbatim, because an undocumented inert parameter would recreate one layer down exactly
  the silent-no-op defect this milestone removes.

### Deferred — declared, not hidden

- **The six graph tables are NOT dropped.** `graph_entities` and `graph_edges` carry the wiki's rows
  commingled with GraphRAG's, and the wiki owns no tables of its own, so a DROP would silently kill
  the wiki link graph (the failure is swallowed non-fatally at `worker-stage-executor.ts:317-319`).
  The prerequisite is a wiki-owned store, which `ROADMAP-v9.md § Restrições rígidas` forbids bundling
  into this milestone. Four tables become permanently unwritten; `graph_extraction_cache` loses its
  writer. Row counts are captured before merge as the deferred slice's baseline.
- **The wiki stays coupled to a module and to tables named for a deleted feature.** This is a real
  residual leak under `.claude/rules/architecture.md § 6`. It is closed by the same deferred slice.
- **`GET /v1/analytics?collection_id=` keeps `scale.communities` and `scale.extraction.tokens`
  fields that are now permanently zero.** They are honest zeros, not wrong values; removing them is
  a further public-surface narrowing that belongs to a later slice.

### Blast radius

Measured 2026-07-26: `@usetheo/rag`, `@usetheo/rag-api`, `@usetheo/rag-mcp` and `@usetheo/rag-sdk`
all return HTTP 404 on the npm registry and sit at `0.0.0-rc.0`. **The npm blast radius is
zero-measured.** The `/v1/rag/*` edge surface is a different matter: theo-rag is a live Level-2
capability, so a client with `strategy:'graph'` in a stored configuration will start receiving 422.
That radius is **unmeasured**, and this record does not claim it is zero. The 422 message names the
removal and the replacement so the failure is self-diagnosing. The change is therefore semver-major
on the contract — **structurally**, not because a measured consumer breaks.

## Declined proposals

The milestone's Definition of Done asks for "two ADR drafts to retire". They were never written:
TRD-2 and TRD-15 are *suggestions* recorded at `.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`,
not files on disk. The honest discharge is a declination here rather than the retirement of drafts
that do not exist.

- **TRD-2** — DECLINED. Never written; moot, because the substrate it would have governed is removed
  by this decision.
- **TRD-15** — DECLINED. Never written; moot for the same reason.

## Verification

This decision is reopenable. It rests on carrying cost, and carrying cost is a judgement about
present value — not a finding about GraphRAG's merit. The following evidence would justify
rebuilding the substrate, and none of it is foreclosed by this milestone:

1. **A definitive answer-quality-at-scale measurement favouring global.** Concretely: on a corpus of
   ≥ 200 documents, a gold-answer or LLM-judge metric (not the gold-free community-hit proxy) showing
   global-sensemaking retrieval beating always-vector by a margin exceeding the run-to-run standard
   deviation over ≥ 3 runs. The v7-M7 `recall_at_k` result (vector 0.7167 vs global 0.3667) is the
   number such a measurement must overturn.
2. **A concrete consumer requirement** that vector, keyword and hybrid provably cannot serve — a
   named query class, with examples, where corpus-wide synthesis is the requirement rather than
   top-k passage retrieval.
3. **A query classifier materially better than a coin flip.** Any rebuilt auto-selection path needs
   accuracy well clear of the 50.0% measured in v8-M1; below that, routing to a specialised strategy
   costs more than it returns.

The data survives this milestone. The six tables are deliberately **not** dropped (see § Deferred),
so a rebuild starts from existing extracted rows rather than from zero — which is what keeps this
decision cheap to reverse if any of the three conditions above is met.

Reopening requires a new ADR superseding this one, citing which condition fired and with what
measurement.

## References

- Superseded decision: `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md`
- The inconclusive north-star: `.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md`
- Executing plan: `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md`
- Discovery blueprint: `.claude/knowledge-base/discoveries/blueprints/v9-m2-graphrag-excision-blueprint.md`
- Roadmap: `ROADMAP-v9.md § M2` (objective, Definition of Done, and its two 2026-07-26 amendments)
- The audit suggestions declined above: `.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`
- ADR shape precedent: `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md`
