# ROADMAP v8 — Corpus-scale global-sensemaking (prove it, or kill it honestly)

> Strategic roadmap that answers the question v5→v7 kept deferring: **does GraphRAG global-sensemaking
> actually beat vector retrieval — at corpus SCALE?** Every v5/v6/v7 measurement ran on the same small
> (~8-doc) entity-rich corpus, where vector/hybrid DOMINATE (v7-M7 posture = STAY: router `global`
> **0.3667** < vector **0.7167**; v7-M3/M4 recall arc GATED NO-GO). The v7 audits recorded the single
> reopen trigger, verbatim and repeatedly: *"a LARGER corpus where community reports beat vector for
> corpus-level questions."* v8 is the experiment that fires that trigger — a hypothesis test on a **public,
> reproducible, scale corpus** — and is willing to conclude **FUNDAMENTAL_RETHINK** if scale does NOT flip
> the result. Prove-first, productize-thin.
> Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release pass per
> milestone).

> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is `## M<N> — [ ] <name>`
> with Objective + Definition of Done + Dependencies. The implementing plan carries `milestone_id: M<N>`
> in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and writes
> `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md` (v8 milestones live in THIS file, not `ROADMAP.md`
> — flip with `--roadmap ROADMAP-v8.md`, or manually with a roadmap-runs audit file as v5/v6/v7 did).

> **Kind:** strategic successor to `ROADMAP-v7.md` (Global-sensemaking in production — COMPLETE + RELEASED
> in `v0.0.0-rc.74`, M0-M8 all `[x]`). Authored 2026-07-13 via a focused strategic scoping interview
> (`.claude/knowledge-base/grills/corpus-scale-global-sensemaking-v8-roadmap-grill.md`).

## Why v8, why now

v7 shipped the machinery to make `strategy:'global'` trustworthy and auto-selected (the router, fallback
observability, per-collection extractor selection) and MET its north-star **on aggregate** (mean 0.4708 >
0.37). But it did so with brutal honesty about a ceiling it could not break on the corpus it had:

1. **The corpus is too small to decide the question.** With ~8 docs, vector's top-k already covers the
   whole corpus, so a community-report summary has nothing to add — vector wins by construction (v7-M7:
   vector `global` 0.7167). Every recall lever v7 pulled (typed entities, gleaning, hierarchical reports)
   gated NO-GO **on this corpus** (v7-M3/M4). The GraphRAG paper's entire claim is about **large** corpora
   where no top-k window covers the corpus and a global summary is the only way to answer "what are the
   overarching themes?" — a regime v5/v6/v7 never actually tested.
2. **The posture is STAY only because the reopen trigger was never fired.** v7-M7 explicitly left the
   production `strategy:'global'` default UNCHANGED and recorded the trigger to reopen: a larger corpus
   (or a per-collection M6 signal) where auto-selected global measurably beats vector. Nobody has run that.
3. **We owe an honest verdict, not perpetual deferral.** Three roadmaps have said "vector wins here, but
   maybe at scale…". v8 stops deferring: it builds the scale corpus, runs the test, and either proves the
   value (→ a thin productionization + an evidence-backed posture relax) or falsifies it (→ a documented
   FUNDAMENTAL_RETHINK that de-emphasizes global to an honest opt-in and points at the real v9 win).

v8 changes nothing about the v5-v7 honesty discipline: no rigged corpus, no rigged thresholds, fail-closed
routing stays, the production default is never flipped without measured per-collection evidence, and a
NO-GO at scale is a **valid, shippable outcome** — the whole point of the experiment.

### Explicitly out of scope

- **Rigging the corpus or the question set to manufacture a GO.** The corpus is PUBLIC and the global
  question set + gold are committed, so the measurement is third-party reproducible. A NO-GO at scale is a
  first-class result, not a failure to avoid (Rule 3). This is the load-bearing out-of-scope for v8.
- **Full horizontal scale-out / distributed ingest.** v8 productionization is THIN — bound the extraction
  cost + wall-clock and make extraction concurrency-safe. A distributed ingest tier, sharded index, or
  multi-worker orchestration is v9+, and only if v8 proves GO.
- **Replacing Louvain / the community-detection algorithm.** Inherited from v5-v7: the seeded Louvain stays;
  v8 tests it at scale, it does not swap the clusterer.
- **New LLM/embedding providers.** Real OpenAI stays the only path; v8 is about the corpus-scale question,
  not provider surface.
- **Agentic / orchestrated multi-hop retrieval.** theo-rag stays a measurable single-call primitive; v8
  does not become an orchestrator.
- **Flipping `strategy:'global'` to a hard default.** Even on a GO, any relaxation is per-collection /
  corpus-size-gated and fail-closed (M6) — never a blanket global default.

### Hard constraints

- **Reproducibility (the central v8 invariant):** the eval corpus is a PUBLIC dataset and the
  global-sensemaking question set + graded gold are committed to the repo, so the global-vs-vector verdict
  can be independently reproduced. An unreproducible measurement is not evidence (mirrors `analysis-golden-rule` PhD-rigor).
- **Honest gates (Rule 3):** global that does not beat vector even at scale is a valid NO-GO → FUNDAMENTAL_RETHINK,
  documented with the evidence, not buried. v8 must not rig corpora or thresholds.
- **Statistical rigor:** every recall verdict is mean ± std dev over ≥ 3 runs (the LLM graph extractor has
  real run-to-run variance — v7-M8 saw 0.32–0.60 on the small corpus); a single run is never the claim.
- **Cost posture (inherited from v6/v7, critical at scale):** LLM extraction stays opt-in, sha-cached,
  cost-ceilinged fail-closed, and metered. Corpus scale multiplies the cost — M4 bounds it explicitly.
- **Fail-closed routing:** the v7 router invariant holds — a global pick that returns no community report
  falls back to vector, never a dead end.

### North-star

**On a public scale corpus (≥ T documents, T determined empirically by M2), ROUTER-auto-selected
`strategy:'global'` achieves `global_sensemaking` recall_at_k MEANINGFULLY ABOVE always-vector** (the
loser on every small-corpus run to date) **with zero regression on `local_fact` / `multi_hop`** — i.e. the
corpus-scale regime where a community-report summary beats a top-k window is proven to exist and is
reachable in production. **OR** the honest falsification: global does not beat vector even at scale, stated
with the evidence and the reopen conditions closed → FUNDAMENTAL_RETHINK. Satellite guardrails: extraction
cost per 1k chunks at scale stays under a declared ceiling; community-build wall-clock stays bounded.

---

## M0 — [x] Corpus-scale eval harness (walking skeleton)

**Objective:** Stand up the thinnest end-to-end slice that lets us measure global-vs-vector at scale: pick
a PUBLIC scale corpus (candidate: the GraphRAG podcast/news dataset, MultiHop-RAG, or a bounded
Wikipedia-domain subset, ~300–1000 docs), ingest it into a dedicated eval collection with LLM extraction +
community build, author a global-sensemaking question set (corpus-level "overarching themes" questions with
graded gold), and produce ONE repeatable measurement run.

**Definition of Done:**
- [ ] A committed, PUBLIC corpus (license-checked) under the eval datasets dir with a provenance note (source URL, doc count, token count) — reproducible, not rigged.
- [ ] A committed global-sensemaking question set (≥ 15 corpus-level questions) with graded gold answers + the strata labels (`global_sensemaking` / `local_fact` / `multi_hop`), mirroring the existing eval-harness schema.
- [ ] The corpus ingests into a dedicated eval collection (LLM extractor + Louvain communities + reports) within a declared cost/time budget; chunk + community counts recorded.
- [ ] A repeatable measurement script emits per-stratum recall for `strategy:'global'` AND always-vector on the same questions (the apples-to-apples harness M1 consumes).
- [ ] Wiring triad: the harness runs from a single documented command; the measurement output is a committed artifact; the ingest cost/count metrics are observed.

**Dependencies:** none (builds on the shipped v7 router + strata + eval-harness).
**milestone_id:** `M0`
**Top risks:** (1) corpus too small/large → M2's size-law makes the choice empirical; (2) question set accidentally rigged toward global → the public gold + review guard it.

---

## M1 — [x] The hypothesis test: global vs vector at scale (GO/NO-GO)

**Objective:** Run the experiment v5-v7 deferred — measure ROUTER-auto-selected `strategy:'global'` recall
vs always-vector on the `global_sensemaking` stratum of the scale corpus, with the `local_fact` /
`multi_hop` regression guard, mean ± std dev over ≥ 3 runs. Emit the decisive GO/NO-GO: does global beat
vector at scale?

**Definition of Done:**
- [ ] A per-stratum table (`global_sensemaking` / `local_fact` / `multi_hop`) with mean ± std dev over ≥ 3 runs for router-global vs always-vector, on the M0 scale corpus.
- [ ] The GO/NO-GO verdict: GO iff router-global `global_sensemaking` recall exceeds always-vector by a pre-declared margin WITH zero `local_fact`/`multi_hop` regression; else NO-GO — stated honestly either way (Rule 3).
- [ ] The classifier-accuracy guardrail reported (router picks global on the global stratum; does not misroute factual/multi-hop).
- [ ] A dated audit under `.claude/knowledge-base/audits/` with the full table + methodology + reproduction command.
- [ ] Wiring triad: the verdict is computed by the M0 harness (not hand-tallied); the audit cites the committed measurement artifact; the run is reproducible.

**Dependencies:** M0.
**milestone_id:** `M1`
**Top risks:** (1) high LLM-extraction variance muddies the verdict → ≥3 runs + std dev; (2) the margin is ambiguous (borderline) → M2's size-law resolves whether more scale would decide it.

---

## M2 — [x] Scale-law diagnostic: global-advantage vs corpus size

**Objective:** Turn the v7 reopen trigger ("a larger corpus") from a hunch into a measured threshold.
`/analysis`-grade: measure the router-global-minus-vector `global_sensemaking` advantage as a function of
corpus size (sub-corpora at N/2N/4N drawn from the M0 corpus), curve-fit, and find the inflection point —
the corpus size (if any) at which global overtakes vector.

**Definition of Done:**
- [ ] The global-advantage (router-global recall − vector recall on the global stratum) measured at ≥ 3 corpus sizes (N / 2N / 4N), each mean ± std dev over ≥ 3 runs.
- [ ] A curve (advantage vs corpus size) with the fit + R², and the identified crossover threshold T (or an honest "no crossover observed up to the max size tested — global does not overtake vector in this range").
- [ ] The result feeds M3's fork: T (if found) becomes the corpus-size gate for a per-collection posture relax (M6); no crossover strengthens the NO-GO.
- [ ] A dated audit with the data points, the curve, and the reproduction command (`analysis-golden-rule` PhD-rigor: numbers with units + methodology + baseline).
- [ ] Wiring triad: sizes are sub-sampled deterministically (seeded) from the committed corpus; the curve is a committed artifact; reproducible.

**Dependencies:** M0, M1.
**milestone_id:** `M2`
**Top risks:** (1) 4N is still too small to reach the crossover → report it honestly as "crossover beyond tested range"; (2) OpenAI cost of many ingests → the sub-corpora reuse cached extraction (sha-cache) where possible; cost is metered + bounded.

---

## M3 — [x] Verdict fork: productionize (GO) or FUNDAMENTAL_RETHINK (NO-GO)

**Objective:** Consolidate M1 + M2 into the v8 decision, with an ADR. This milestone ALWAYS executes and
ALWAYS produces the decision document; it is the explicit fork the roadmap branches on. GO → global beats
vector above corpus-size threshold T → M4–M6 productionize thin + relax posture. NO-GO → global does not
beat vector even at scale → the FUNDAMENTAL_RETHINK path (M4 records scale cost as rethink input; M5/M6
record STAY + the de-emphasis).

**Definition of Done:**
- [ ] An ADR under `.claude/knowledge-base/adrs/` stating the v8 verdict (GO / NO-GO) with the M1+M2 evidence, the crossover threshold T (or its absence), and the branch taken.
- [ ] On GO: a one-page thin-productionization scope (what M4–M6 build) + the per-collection / corpus-size relax condition (the exact gate for M6).
- [ ] On NO-GO: the FUNDAMENTAL_RETHINK statement — global-sensemaking stays a documented opt-in (production default unchanged, as v7 left it), the falsification evidence, and the recommended v9 pivot (what IS the corpus-scale RAG win if not global — e.g. hybrid/rerank quality at scale).
- [ ] The branch is recorded in this ROADMAP file's M4–M6 objectives (annotated GO-path vs NO-GO-path outcome) so the audit trail is unambiguous.

**Dependencies:** M1, M2.
**milestone_id:** `M3`
**Top risks:** (1) a borderline verdict → M3 declares the honest "inconclusive in tested range" branch and scopes the minimal additional measurement, not a coin-flip; (2) confirmation bias toward GO → the ADR must state the disconfirming evidence first.

---

## M4 — [x] Corpus-scale ingest throughput + cost bound

**Objective (GO-gated; NO-GO records cost as rethink input):** Make corpus-scale ingest feasible and
bounded — concurrency-safe LLM extraction (the v8-dogfood lesson: a per-job usage sink, never a shared
last-write sink under `batchSize>1`, per `extract-stage.ts`), extraction sha-cache reuse, and a measured
cost/wall-clock envelope for ingesting T documents. THIN: bound and parallelize the existing worker, do not
build a distributed tier.

> **v8 branch (M3 D1): CONDITIONAL GO** — M4 EXECUTES on the thin GO-path (bound the corpus-scale extraction cost + wall-clock; concurrency-safe worker). Valuable regardless of the final answer-quality verdict. See `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md`.

**Definition of Done:**
- [ ] Corpus-scale ingest (T docs) completes within a declared cost ceiling (USD per 1k chunks) and wall-clock budget, both measured + committed.
- [ ] The production ingest worker's LLM extraction is concurrency-safe under `batchSize>1` (per-job extractor + usage sink — closes the contract `extract-stage.ts` documents; the v8 dogfood runner already proved the pattern).
- [ ] Extraction sha-cache hit-rate reported (re-ingest / overlapping corpora reuse cached extractions).
- [ ] On NO-GO: this milestone still reports the scale cost/time (the "what would it have cost" input to the M3 rethink ADR) and is marked complete with that honest outcome.
- [ ] Wiring triad: a caller path ingests at scale; an integration test exercises concurrent extraction with isolated usage sinks; cost/throughput metrics observed.

**Dependencies:** M3 (verdict + scope).
**milestone_id:** `M4`
**Top risks:** (1) OpenAI rate limits under parallel extraction → bounded concurrency + token-bucket + retry; (2) cost blows the ceiling → fail-closed cap + the honest "too expensive at scale" input to M3.

---

## M5 — [x] Community-report quality at scale (hierarchical revisited)

**Objective (GO-gated):** Revisit the v7-M4 hierarchical-communities NO-GO — which found multi-level
reports WORSE than level-0 on the SMALL corpus (finer L1/L2 reports out-rank the coarse reports that answer
corpus-level questions). At scale the calculus may flip: a big corpus may need the mid-level reports to
summarize sub-themes a single level-0 report cannot. Measure whether multi-level community reports beat
level-0-only for global-sensemaking AT SCALE, feeding the same Louvain hierarchy.

> **v8 branch (M3 D1): CONDITIONAL GO** — M5 EXECUTES on the thin GO-path (revisit hierarchical community-report quality at scale; production `c.level` policy changes ONLY on evidence, v7-M4 discipline). See `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md`.

**Definition of Done:**
- [ ] Per-level retrieval (`global_l0` vs `global_all` / multi-level) measured on the scale corpus's global stratum, mean ± std dev over ≥ 3 runs.
- [ ] The verdict: does multi-level beat level-0 at scale (reversing the v7-M4 small-corpus finding), or does level-0 still win? Production retriever's `c.level` policy changed ONLY if the evidence says so (v7-M4 discipline).
- [ ] On NO-GO (level-0 still wins, or global itself NO-GO from M3): recorded honestly; production unchanged.
- [ ] A dated audit with the per-level table + the corpus-size context.
- [ ] Wiring triad: the level policy is measured behind the existing retriever seam; no clusterer swap; reproducible.

**Dependencies:** M3 (GO branch), M4 (scale corpus ingested).
**milestone_id:** `M5`
**Top risks:** (1) multi-level helps but costs more report-build → weigh against the M4 ceiling; (2) still NO-GO → a valid honest outcome consistent with v7-M4, strengthens the level-0 default.

---

## M6 — [x] Posture RELAX at scale (per-collection / size-gated, evidence-backed)

**Objective (GO-gated; STAY if NO-GO):** Re-run the v7-M7 posture gate at scale — auto-selected router-global
vs always-vector — and, if global wins above the M2 threshold T, RELAX the opt-in via a per-collection /
corpus-size-gated default (a collection whose size ≥ T and whose measured global-advantage > 0 gets global
auto-selected by default), never a blanket flip, always fail-closed. If NO-GO, STAY (as v7-M7 did) with the
scale evidence recorded.

> **v8 branch (M3 D1): CONDITIONAL GO** — M6 is the relax GATE, and it stays FAIL-CLOSED / per-collection / size + measured-advantage-gated, AND additionally gated on M8's answer-quality validation at scale not contradicting the community-hit proxy (the ADR's INCONCLUSIVE-on-answer-quality condition). Never a blanket global default. See `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md`.

**Definition of Done:**
- [x] A verdict audit at scale: RELAX or STAY, evidence-backed, with the per-stratum + per-corpus-size table (not a blanket flip — Rule 3 + Rule 4). — **STAY** (`.claude/knowledge-base/audits/v8-m6-posture-2026-07-15.md`).
- [x] On RELAX: the production default changes ONLY for collections meeting the measured gate (size ≥ T AND global-advantage > 0); per-collection, fail-closed, regression-guarded. — N/A (STAY); the gate is built + boundary-tested for the future RELAX per-collection.
- [x] On STAY: the `strategy:'global'` default is UNCHANGED (no `src/` diff), the scale evidence + the reopen trigger (M8 answer-quality) recorded. — git-verified empty diff over api/src + query-classifier + retrievers.
- [x] The router NEVER auto-flips production without the gate; a mis-gated global still fail-closes to vector. — `computePostureGate` fail-closed + existing `graphWithVectorFallback`.
- [x] Wiring triad: the gate is a composition-root policy; a handler-boundary test proves a ≥T collection auto-selects global while a small collection does not; the decision is metered. — `v8-m6-posture.integration.test.ts` (8 tests).

**Dependencies:** M3 (GO branch), M2 (threshold T).
**milestone_id:** `M6`
**Top risks:** (1) relaxing regresses non-global queries → the per-collection gate + regression guard prevent it; (2) the gate is over-fit to one corpus → M6 states the generalization caveat honestly.

---

## M7 — [x] Live dogfood at scale + scale observability

**Objective:** Dogfood the corpus-scale capability (whichever verdict) through the real surfaces
(HTTP + SDK + MCP), and add the observability the scale regime needs: extraction cost, community-build
wall-clock, per-collection corpus size + global-advantage signal, and (on RELAX) the auto-default decision
trace. Extend the dogfood catalog with a scale scenario.

**Definition of Done:**
- [x] A new dogfood scenario ingests a bounded scale corpus + asks a global-sensemaking question end-to-end through the real surfaces (real HTTP + Postgres + OpenAI), asserting the M6 posture behavior (global auto-selected on a ≥T collection OR the STAY behavior). — `s021-scale-observability` DOGFOOD_PASS 8/8 ×2 runs (router auto-selects global; global fail-closes safely).
- [x] Scale observability metrics exposed on `/v1/analytics` (or the existing analytics surface): extraction cost per collection, community count/level, corpus-size signal. — `GET /v1/analytics?collection_id=X` `scale` section: `extraction.tokens` (SUM graph_extraction_cache), `communities` count/level, `corpus` docs/chunks. All from persisted columns.
- [x] The dogfood evidence file committed; the scale scenario added to the catalog. — `.claude/knowledge-base/dogfood/v8-m7-scale-observability-2026-07-15.md`; scenario in the runner glob.
- [x] Wiring triad: the scenario runs in the catalog; the metrics are observed non-zero; evidence persisted. — LIVE communities 6–21, chunks 4, extraction.tokens 7280–10041; evidence committed.

**Dependencies:** M4 (scale ingest), M6 (posture decision).
**milestone_id:** `M7`
**Top risks:** (1) scale dogfood is slow/expensive → a bounded sub-corpus + the extraction cache keep it tractable; (2) the DB-accumulation flake (#110) → resolve or scope the scenario to avoid the first-page assumption.

---

## M8 — [x] North-star proof + release

**Objective:** Aggregate the v8 corpus-scale evidence into the north-star verdict and release. State plainly:
did global beat vector at scale (GO — with the threshold T and the productionized posture), or not (honest
falsification → FUNDAMENTAL_RETHINK, the v9 pivot recommended). Cut the release; close the v8 audit trail.

**Definition of Done:**
- [x] The north-star verdict: router-auto-selected `global_sensemaking` recall vs vector at scale, with the corpus size + margin + regression status — MET (global proven at scale) or an honest falsification with the evidence. — **NORTH_STAR_INCONCLUSIVE** (`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md`): proxy grows with scale but coverage-not-quality (M5) + gold favors vector (v7-M7) + not true scale.
- [x] The v8 story consolidated (M0–M7 outcomes) into a release CHANGELOG section + a dated summary audit. — CHANGELOG `[0.0.0-rc.80]` + the M8 north-star audit.
- [x] On GO: the productionized posture documented. On NO-GO: the FUNDAMENTAL_RETHINK ADR + v9 pivot. — INCONCLUSIVE (ADR 0006 CONDITIONAL GO): thin-GO-path (M4 ingest + M6 fail-closed gate + M7 observability) documented as shipped; v9 answer-quality-at-scale eval recommended.
- [x] Release cut (`cycle-release`): tag + GitHub release; ROADMAP-v8 M8 flipped `[x]` → v8 COMPLETE. — PR #116 merged (dea3167); tag `v0.0.0-rc.80`; release published; M8 flipped.
- [x] Wiring triad: the north-star is computed from the committed harness (not hand-tallied); the release traces to a READY_TO_MERGE review; reproducible. — `computeNorthStarVerdict` + `eval:v8-m8`; review `v8-m8-northstar-review-2026-07-15.md`.

**Dependencies:** M7 (dogfood), and the branch-relevant milestones (M4–M6 on GO / M3+M4 evidence on NO-GO).
**milestone_id:** `M8`
**Top risks:** (1) an honest NO-GO feels like "failure" → it is the highest-value scientific outcome (three roadmaps of deferral resolved); frame it as such; (2) over-claiming a GO from one corpus → the reproducibility + generalization caveats stay in the claim.

---

## State-of-the-art references

Already cloned under `.claude/knowledge-base/references/` (from v5-v7); v8 reuses them — no fresh SOTA pass
needed. Mapped to the milestones that draw from them:

| Peer | What to study for v8 | Supports milestone(s) |
|---|---|---|
| `graphrag` (Microsoft) | The canonical global-sensemaking-at-scale thesis + the evaluation methodology (global questions, corpus scale, community reports vs vector). The reference v8 is testing. | M0, M1, M2, M5 |
| `hipporag` | Alternative graph-RAG retrieval + its scale evaluation; a second lens on when graph beats vector. | M1, M2 |
| `lightrag` | Lightweight graph RAG + its cost posture at scale (extraction/index cost). | M4, M5 |
| `r2r` | Production RAG serving + scale/ingest engineering patterns. | M4, M7 |
| `llama-index` | Retrieval baselines + community/summary-index patterns; the vector/hybrid baselines v8 measures against. | M1, M6 |

---

## Milestone dependency graph

```
M0 (eval harness)
 └─> M1 (hypothesis test: global vs vector @ scale)
      └─> M2 (scale-law: advantage vs corpus size)
           └─> M3 (verdict FORK: GO=productionize / NO-GO=rethink)
                ├─[GO]─> M4 (scale ingest + cost bound) ──> M5 (hierarchical @ scale)
                │                                    └──> M6 (posture RELAX @ scale)
                └─[NO-GO]─> M4 (record scale cost) + M6 (STAY) + M3 rethink ADR
                                                        └─> M7 (dogfood + scale observability)
                                                             └─> M8 (north-star + release)
```
