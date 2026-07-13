# ROADMAP v7 — Global-sensemaking in production (router + recall + trust)

> Strategic roadmap for taking the v6 result — `strategy:'global'` reopened the GraphRAG gate with a **GO**
> and moved **GQSR 0 → 0.3667** on a real corpus (`v0.0.0-rc.73`) — from a **manual, opt-in, 0.37-recall**
> capability to a **trustworthy, auto-selected, more-precise** one **in production**. Three arcs: a
> **query-class router** that auto-selects `strategy:'global'` (the relax pre-condition the v6 M5 posture
> doc flagged as "not yet built", always fail-closing to vector), a **recall-quality** push above the v6
> 0.37 baseline (entity-type taxonomy, gleaning depth, hierarchical communities — feeding the SAME Louvain
> clusterer), and **trust/observability** (fallback metrics, router-decision traces, per-collection
> auto-extractor-selection, an evidence-gated posture re-decision).
> Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release pass per
> milestone).

> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is `## M<N> — [ ] <name>`
> with Objective + Definition of Done + Dependencies. The implementing plan carries `milestone_id: M<N>`
> in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and writes
> `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md` (v7 milestones live in THIS file, not `ROADMAP.md`
> — flip with `--roadmap ROADMAP-v7.md`, or manually with a roadmap-runs audit file as v5/v6 did).

> **Kind:** strategic successor to `ROADMAP-v6.md` (LLM entity extraction — COMPLETE + RELEASED in
> `v0.0.0-rc.73`, M0-M5 all `[x]`). Authored 2026-07-12 via a focused strategic scoping interview
> (`.claude/knowledge-base/grills/global-sensemaking-production-v7-roadmap-grill.md`).

## Why v7, why now

v6 proved the mechanism: with the LLM extractor, `strategy:'global'` beats the default retrievers on
global-sensemaking (recall **0.3667** vs **0.0000**, gate = GO) and GQSR moved above 0 on a real corpus.
But v6 left it a **manual, opt-in** capability with an honest ceiling and open trust questions, documented
in the M5 posture (`.claude/knowledge-base/audits/graphrag-v6-m5-posture-2026-07-12.md`):

1. **No auto-selection.** A caller must explicitly pass `strategy:'global'`. The posture's relax
   pre-condition — a **query-class router** that picks the strategy from the query — is "not yet built".
   Without it, global-sensemaking only helps callers who already know to ask for it.
2. **Recall is 0.37, not high.** A partial win. The v6 finding is that the differentiator is community
   **quality** (typed entities + descriptions → +0.15 over the heuristic). There is measurable headroom via
   richer entity types, tuned gleaning, and hierarchical (multi-level) community reports.
3. **Fallback is invisible.** When `strategy:'global'` fail-closes to vector, nothing tells ops it
   happened. An auto-selecting router MUST be auditable or it silently degrades.

v7 closes these three, carefully, without reversing v6's honest constraints: the router **always
fail-closes to vector**, the default is **never flipped without measured per-collection evidence**, and the
extraction cost stays bounded (opt-in + sha-cache + ceiling, the v6 discipline).

### Explicitly out of scope

- **Replacing Louvain / the community-detection algorithm.** v5 M0's seeded Louvain stays; v7 improves the
  graph and the routing that feed it (M4 uses Louvain's *hierarchy*, it does not swap the clusterer).
- **New LLM/embedding providers.** Real OpenAI stays the only path; v7 is about routing + graph quality,
  not provider surface.
- **Agentic / orchestrated multi-hop retrieval.** Multi-step agentic retrieval remains the consuming
  Agent's job — looprag stays a measurable single-call primitive; v7 does not become an orchestrator.
- **Flipping `strategy:'global'` to a hard default without evidence.** The router auto-selects but ALWAYS
  fail-closes to vector; any relaxation of the opt-in is gated on measured per-collection conditions (M7).

### Hard constraints

- **Fail-closed routing (the central safety invariant):** the router auto-selects a strategy but a global
  pick that returns no community report MUST fall back to vector — never a dead end. Misrouting degrades
  gracefully, never errors.
- **DIP/LSP:** the router is a new port implementation (`QueryClassifier`) injected at the composition
  root; the retrieval/answer paths consume it behind an interface. Existing strategies (vector/keyword/
  hybrid/graph/global) are untouched — the router *selects* among them, it does not reimplement them.
- **Cost posture (inherited from v6):** any per-query LLM (an LLM classifier, richer extraction) is opt-in,
  sha-cached where possible, cost-ceilinged fail-closed, and metered. Heuristic paths stay the default.
- **Honest gates (Rule 3):** a router that does not beat "always-vector", or a recall push that does not
  move the number, is a valid NO-GO — v7 must not rig corpora or thresholds to manufacture a win.

### North-star

**On the real corpus, ROUTER-auto-selected `strategy:'global'` achieves `global_sensemaking` recall_at_k
> 0.37** (the v6 opt-in baseline) **with zero regression on `local_fact` / `multi_hop`** — i.e. the router
picks global correctly AND the graph quality improved, both measured live. Satellite guardrails: router
misclassification rate (a global query routed to vector, or vice versa) stays low; LLM cost per 1k chunks
stays under the v6 ceiling.

---

## M0 — [x] Query-class router walking skeleton (heuristic, fail-closed)

**Objective:** Introduce a `QueryClassifier` port + a heuristic implementation that labels a query
`local_fact | global_sensemaking | multi_hop`, wired into the answer/retrieval path to auto-select the
strategy (global for `global_sensemaking`, else the existing default), ALWAYS fail-closing to vector —
behind an opt-in flag, pipeline otherwise untouched.

**Definition of Done:**
- [x] A `QueryClassifier` port (`classify(query): QueryClass`) + a heuristic implementation (keyword/shape signals for aggregative-vs-factual), LSP-clean; existing strategies untouched. (`looprag/query-classifier`)
- [x] Behind `LOOPKNOWLEDGE_QUERY_ROUTER`, off by default → answer/retrieval byte-identical when off; when on, a `global_sensemaking` classification selects `strategy:'global'`, everything else the current default. (`test_router_off_is_byte_identical`)
- [x] Fail-closed: a router-selected global reuses the dispatcher's existing global→vector fallback (never a dead end); a classifier error degrades to the default strategy, never a crash. (`test_classifier_error_fails_soft_to_default`)
- [x] Metered: `query_router_class` + `query_router_fallback` on the analytics `QueryEvent` (privacy-clean).
- [x] Wiring triad: injected at the composition root (caller), a handler-boundary test proving a global-shaped query auto-selects `strategy:'global'` end-to-end (all three of `/v1/answers`, `/v1/answers/stream`, `/v1/retrievals`), and the runtime metric observed. (`/review` = READY_TO_MERGE)

**Dependencies:** none (builds on the shipped v6 `strategy:'global'` + strata).
**milestone_id:** `M0`
**Top risks:** (1) a heuristic classifier is too crude → M1 measures it, M2 upgrades it; (2) auto-selection regresses non-global queries → the fail-closed invariant + M1's regression check guard it.

---

## M1 — [x] Router accuracy harness + auto-selected baseline

**Objective:** Measure the router: classification accuracy against the real corpus's labeled strata (the
gold cases already carry `stratum`), and the auto-selected GQSR/recall vs the v6 opt-in baseline — so M2+
have a number to beat and a regression floor to protect.

**Definition of Done:**
- [x] An eval harness scores the router's per-class classification accuracy on `graphrag-v6-real.json` — the new reusable `classifierMetrics` + `router-accuracy.test.ts`: overall **0.7143** (global_sensemaking p/r/f1 = 1.00, multi_hop 0.00).
- [x] The harness re-runs the gate with the router auto-selecting (vs the explicit `strategy:'global'`) and records the auto-selected recall + regression in a dated evidence file (`.../evidence/v7-m1-router-baseline-2026-07-12.md`).
- [x] Baselines recorded honestly (Rule 3): accuracy 0.7143; the router **preserves** the same-run explicit-global recall (0.6000 === 0.6000, delta 0.0000); no local_fact/multi_hop regression (router === vector). The M4-vs-this-run variance (0.37 vs 0.60) disclosed as LLM-extraction noise, not a router gain.
- [x] Wiring triad: a live integration test (real PG + real OpenAI) is the caller; the accuracy/recall metrics are observed + recorded. (`/review` = READY_TO_MERGE)

**Dependencies:** M0.
**milestone_id:** `M1`
**Top risks:** (1) the labeled set (7 cases) is small → report confidence honestly, expand the gold if needed; (2) accuracy and recall trade off → the harness measures both, no single-metric gaming.

---

## M2 — [x] Classifier upgrade to the accuracy target (bounded LLM/hybrid)

**Objective:** If the M1 heuristic baseline misses the accuracy target, upgrade the classifier (an LLM or
hybrid-signal classifier) to hit it — bounded exactly like the v6 extractor (opt-in, sha-cached per query,
cost-ceilinged fail-closed, metered). Skip-with-evidence if the heuristic already suffices.

**Definition of Done:**
- [x] The upgraded (LLM) classifier raised accuracy **0.7143 → 0.8571** (multi_hop recall **0.00 → 0.50**) on the labeled strata, measured live — the classifier upgrade WORKED. **Honest gated finding (ADR-M2-4):** the per-class routing POLICY has NO recall payoff on this corpus (hybrid dominates every stratum: gs 0.72, mh 1.00) — a valid, reported outcome; the classifier is retained; the data-driven policy is deferred to M6.
- [x] LLM-based, bounded (ADR-M2-5): one metered call/query, sha-cached via the `Cache` port (repeat → zero LLM), fail-closed token ceiling (`LOOPKNOWLEDGE_QUERY_ROUTER_TOKEN_CAP`), the heuristic stays the fallback. 6 unit tests.
- [x] No regression: the upgraded router holds the M1 floor (0.60/0.50/1.00 ≥ M1's 0.60/0.00/0.00). The shared policy drives both the production router + the eval retriever (DRY).
- [x] Wiring triad: the composition root selects the LLM classifier (caller); a live integration test measures the accuracy + per-stratum recall (real PG + OpenAI, real chunk embeddings — the M1 vector=0 artifact fixed). (`/review` = READY_TO_MERGE)

**Dependencies:** M1.
**milestone_id:** `M2`
**Top risks:** (1) an LLM classifier adds per-query cost → bounded (cache + ceiling), off unless it beats the heuristic; (2) over-fitting to 7 gold cases → hold out / expand the labeled set.

---

## M3 — [x] Recall quality: entity-type taxonomy + gleaning-depth tuning

**Objective:** Push `global_sensemaking` recall above the v6 0.37 by improving the graph the communities
form over — a richer entity-type taxonomy + tuned gleaning depth (the v6 knobs) — measured by the gate
recall delta on the real corpus. Feeds the SAME Louvain clusterer (out-of-scope: not replacing it).

**Definition of Done:**
- [x] An expanded entity-type taxonomy (beyond the MS-GraphRAG default 4) and/or a tuned `maxGleanings` produce a measurably richer graph (entities/edges per 1k chunks up; typed-entity coverage up) on the real corpus. → expanded 8-type taxonomy produced **67 typed entities vs 38** default.
- [x] The M4-style gate re-run over the real corpus records `global_sensemaking` recall **> 0.37** with the improved extraction — OR a valid NO-GO documenting why the extra quality did not move the number (Rule 3). → recall **0.6833 (> 0.37)** AND a valid NO-GO vs the hybrid ceiling 0.7167 (hybrid dominates this 8-doc corpus; lever = M6).
- [x] Cost stays under the v6 ceiling (the sha-cache + gleaning-bounded discipline holds); metered. → gleaning=1 bounded by the extractor ceiling + sha-cache.
- [x] Wiring triad: caller + a live gate integration test recording the recall delta + the metric observed. → `v7-m3-recall-quality.integration.test.ts` (live) + `global_recall` + `typed_entities` recorded.

**Dependencies:** M0 (independent of the router arc; can parallelize).
**milestone_id:** `M3`
**Top risks:** (1) more entity types = more noise, recall flat/down → measured, a NO-GO is valid; (2) deeper gleaning breaches cost → the ceiling is a hard gate.

**Outcome (2026-07-12):** GATED NO-GO (honest, ADR-M3-3). Richer graph (67 typed entities) held global recall at 0.6833 — did NOT clear hybrid 0.7167. Raw extraction-recall is not the lever on this corpus (hybrid dominates); lever deferred to M6's per-collection policy. Evidence `.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md`; review `.claude/knowledge-base/reviews/v7-m3-recall-quality-review-2026-07-12.md`.

---

## M4 — [x] Hierarchical (multi-level) community reports

**Objective:** Generate community reports at MULTIPLE Louvain levels (coarse + fine) so `strategy:'global'`
retrieval can surface the right granularity per query — a known GraphRAG technique to lift global recall.
Uses Louvain's existing hierarchy; does NOT replace the clusterer (out-of-scope respected).

**Definition of Done:**
- [x] The community-reports stage generates + embeds reports for level-0 AND deeper Louvain levels; the global retriever can return the level that best matches (the retriever's `level` filter is generalized beyond level-0). → verified the report stage is ALREADY multi-level (all levels reported+embedded); the level-generalized retriever is exercised in-test.
- [x] A live gate re-run records the recall with multi-level reports vs single-level (M3) — a measured delta, GO or valid NO-GO. → `global_all` **0.5500** vs `global_l0` **0.6000** (valid NO-GO).
- [x] Cost bounded: multi-level reports respect the sha-cache + ceiling (more communities → more reports, but cached/ceilinged); metered per level. → existing sha-cached+ceilinged report stage; hierarchy depth (`levels=2`) recorded.
- [x] Wiring triad: caller + a live integration test proving multi-level reports land + are retrievable + the metric observed. → `v7-m4-hierarchical-communities.integration.test.ts` (live) + `allEmb>l0Emb` + recall metrics.

**Dependencies:** M3.
**milestone_id:** `M4`
**Top risks:** (1) multi-level report generation multiplies cost → ceiling + cache guard it; (2) the retriever returning the wrong level hurts recall → measured against single-level, a NO-GO is valid.

**Outcome (2026-07-12):** GATED NO-GO (honest, ADR-M4-2/3) that VINDICATES the level-0 default. Multi-level retrieval (`global_all` 0.5500) is WORSE than level-0-only (`global_l0` 0.6000) — finer L1/L2 reports out-rank the coarse reports that answer corpus-level questions; neither clears hybrid 0.7167. The production `c.level = 0` retriever is correctly left unchanged (the evidence says level-0 is better). Lever for corpus-level gains = M6 + a larger corpus. Evidence `.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md`; review `.claude/knowledge-base/reviews/v7-m4-hierarchical-communities-review-2026-07-12.md`.

---

## M5 — [x] Fallback observability + router-decision trace

**Objective:** Make the auto-selecting router auditable: a structured metric + trace whenever
`strategy:'global'` fail-closes to vector, and a per-answer router-decision record — so ops sees when/why
global was chosen and when it degraded, the trust half of "in production".

**Definition of Done:**
- [x] Every global→vector fallback emits a structured log/metric (`query_router_fallback` with a reason) and every answer carries a router-decision trace (chosen class, chosen strategy, whether it fell back) — surfaced on the answer path where callers/ops can read it. → retriever fallback metered (`retriever_empty`/`retriever_error`) + `retriever_fallback` log + `router` response block on all 3 surfaces (answer/stream via the core `Retriever.retrieve(params,onFallback?)` port).
- [x] A dashboard-ready counter set: per-class routing volume, fallback rate, auto-selected-global success rate. → 3 counters in `aggregate()` (safe ratios) on `/v1/analytics`.
- [x] Fail-closed still holds and is now VISIBLE (the fallback is metered, not silent). → `graphWithVectorFallback` behavior unchanged (ADR-M5-3); observability purely additive.
- [x] Wiring triad: caller + an integration test asserting the fallback metric + decision trace fire on a forced fallback + the metric observed. → 16 contract tests through the real dispatcher+handlers; core 853 / api 1372 green.

**Dependencies:** M0.
**milestone_id:** `M5`
**Top risks:** (1) trace leaks sensitive query content → the trace records the class/decision, not raw query text unless already logged; (2) metric cardinality blowup → bounded label set.

**Outcome (2026-07-12):** SHIPPED real build. The silent retriever `graph`/`global`→`vector` fallback is now observable across all 3 surfaces (metered `query_router_fallback` + reason + `retriever_fallback` log), the per-response `router` decision trace is present + privacy-clean + byte-identical-when-off, and 3 dashboard counters aggregate on `/v1/analytics`. Honest SSE constraint: the stream fallback is metered on the analytics event (DoD-satisfying) but not in the `X-Router-Trace` header (HTTP headers precede the streaming body). Fresh-eyes review READY_TO_MERGE (all 4 DoD met, no BLOCKER/HIGH). Review `.claude/knowledge-base/reviews/v7-m5-fallback-observability-review-2026-07-12.md`.

---

## M6 — [x] Per-collection auto-extractor selection (cost-quality)

**Objective:** Use the LLM extractor only where its measured +0.15 quality delta pays off (entity-rich
collections), the heuristic elsewhere — the M5-posture cost-quality tradeoff, decided per collection from
measured signals, never a blanket on.

**Definition of Done:**
- [x] A per-collection signal (e.g. level-0 community count / typed-entity density after a sample ingest) drives extractor selection: LLM where communities form richly, heuristic where they do not. → `selectExtractor(signal, threshold)` + `CollectionRichnessSignal`; signal 10.375 (dense) vs 0.0 (sparse) → pick llm/heuristic.
- [x] A live experiment on ≥2 contrasting collections shows the selection picks the LLM extractor where it improves global recall and the heuristic where it does not (measured, honest — a wrong pick is reported). → LLM-graph recall **0.5333 > heuristic-graph 0.2167** on the dense corpus; `signal_prediction_correct=true` (a genuine conjunction that reports false on an LLM loss).
- [x] Extraction cost per 1k chunks drops on heuristic-selected collections vs LLM-everywhere, with no global-recall loss where the heuristic was chosen; metered. → heuristic extraction **0** LLM calls vs LLM **16** (spy-metered).
- [x] Wiring triad: caller + a live integration test proving the per-collection selection + the cost/recall metrics observed. → `v7-m6-per-collection-extractor.integration.test.ts` (1/1 live) + 5/5 selector unit tests.

**Dependencies:** M3.
**milestone_id:** `M6`
**Top risks:** (1) the selection signal mispredicts → measured on contrasting collections, a wrong pick is reported not hidden; (2) sample-ingest cost to decide → bounded, cached.

**Outcome (2026-07-12):** GO (honest, ADR-M6-3/4). The richness signal CORRECTLY predicts the LLM-extractor benefit — on the dense corpus the LLM-extracted graph (43 typed entities) beats the heuristic-extracted graph (0) on global_sensemaking recall (0.5333 > 0.2167); on the sparse corpus the signal is 0 → pick heuristic (0 LLM extraction calls). The cost-quality selector is signal-validated. Production default unchanged (ADR-M6-5, deferred to M7's posture gate). Evidence `.claude/knowledge-base/dogfood/evidence/v7-m6-per-collection-extractor-2026-07-12.md`; review `.claude/knowledge-base/reviews/v7-m6-per-collection-extractor-review-2026-07-12.md`.

---

## M7 — [x] Reopened default-posture gate (evidence-gated relax)

**Objective:** Re-run the M5-v6 posture decision with the router + improved recall in hand: does
auto-selected global-sensemaking now justify RELAXING the opt-in under measured per-collection conditions,
or does it STAY opt-in? Honest GO-relax or STAY.

**Definition of Done:**
- [x] A live gate consumes the router (M2) + improved recall (M3/M4) + per-collection selection (M6) and computes whether auto-selected `strategy:'global'` beats "always-vector" on the real corpus WITHOUT `local_fact`/`multi_hop` regression, per the posture's relax conditions. → same-run gate: gs router 0.3667 vs vector 0.7167; lf/mh 1.00/1.00.
- [x] A verdict audit: RELAX OR STAY-opt-in — evidence-backed, not a blanket flip (Rule 3). → **STAY** (relax_condition_met=false); dated audit with the per-stratum table.
- [x] The `strategy:'global'` default is changed ONLY if the audit is RELAX; otherwise it stays opt-in and the audit states the next reopen trigger. → STAY → default UNCHANGED (no src/ diff); reopen trigger (larger corpus / per-collection M6 signal) recorded.
- [x] Wiring triad: the gate is a live integration test + the verdict recorded in a dated audit. → `v7-m7-posture-gate.integration.test.ts` (1/1 live) + `v7-m7-posture-gate-2026-07-12.md` audit.

**Dependencies:** M2, M4, M6.
**milestone_id:** `M7`
**Top risks:** (1) a STAY verdict → a valid honest outcome (the posture ceiling holds); (2) relaxing too aggressively regresses non-global queries → the regression guard + per-collection scoping prevent it.

**Outcome (2026-07-12):** STAY-opt-in (honest, evidence-backed, ADR-M7-3). The auto-selected router does NOT beat always-vector on `global_sensemaking` (router 0.3667 < vector 0.7167; lf/mh no regression) → the posture ceiling holds. On this small entity-rich corpus vector dominates, so relaxing the opt-in would regress quality. The production `strategy:'global'` default is UNCHANGED; the gate never auto-flips production (Rule 4 + out-of-scope #4). Reopen trigger recorded. Consistent with M2/M3/M4 (vector/hybrid dominate). Audit `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md`; review `.claude/knowledge-base/reviews/v7-m7-posture-gate-review-2026-07-12.md`.

---

## M8 — [ ] Live dogfood + north-star proof + release

**Objective:** Prove the v7 north-star end-to-end: a live dogfood run where the ROUTER auto-selects
`strategy:'global'` and the auto-selected `global_sensemaking` recall is **> 0.37** with **no
local_fact/multi_hop regression**, across API/SDK/MCP — then document + release the v7 spine.

**Definition of Done:**
- [ ] A live dogfood run (real PG + real OpenAI, across API/SDK/MCP) records auto-selected `global_sensemaking` recall/GQSR **> the v6 0.37 baseline** with the router driving the selection, and **zero** `local_fact`/`multi_hop` regression — captured in a dated evidence file.
- [ ] The satellite guardrails hold: router misclassification rate low, cost per 1k chunks under the v6 ceiling.
- [ ] The north-star reading is stated honestly (Rule 3): the improvement is attributed (router vs recall-quality vs hierarchical reports) with the measured deltas; a shortfall is reported, not hidden.
- [ ] `/review` = READY_TO_MERGE; the v7 spine (M0-M8) released via a `develop→main` PR + semver tag (Rule-4 human-gated).

**Dependencies:** M7 (and the whole spine).
**milestone_id:** `M8`
**Top risks:** (1) auto-selected recall does not clear 0.37 → an honest shortfall report + a scoped next-step, not a rigged number; (2) a surface (SDK/MCP) diverges from HTTP → the tri-surface dogfood catches it.

---

## State-of-the-art references

Already cloned under `.claude/knowledge-base/references/` (no new clones — parsimony). Each is consulted by
`/discover-plan` during the v7 milestones.

| Peer | Supports milestone(s) | What to study |
|---|---|---|
| `graphrag` (Microsoft) | M3, M4 | entity-type taxonomy, hierarchical (Leiden/Louvain-level) community reports, global map-reduce |
| `lightrag` | M3, M4 | lighter dual-level (local/global) retrieval + keyword-vs-entity routing signals |
| `langgraph` | M0, M2 | query-class routing patterns (conditional edges / classifier nodes) — for the router shape, NOT to become an orchestrator |
| `hipporag` | M3 | graph-quality signals that improve multi-hop/global retrieval |
| `r2r` (if present) | M5, M6 | retrieval observability + per-collection config patterns |
