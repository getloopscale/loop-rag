# ROADMAP v6 — LLM entity extraction (GraphRAG global-sensemaking reopen)

> Strategic roadmap for replacing `looprag`'s **heuristic** graph extractor with an **LLM-based**
> one, so `strategy:'global'` (the GraphRAG headline capability shipped in v5) actually forms
> communities over real corpora and the north-star **GQSR** (Global-Query Success Rate) can climb above
> 0. Grounded in the v5 **M2 NO-GO** root cause: `packages/core/src/domain/extraction/graph-extractor.ts`
> extracts entities as maximal runs of capitalized tokens + windowed co-occurrence edges — a graph too
> noisy/sparse over thematic prose for Louvain to form communities, so `strategy:'global'` fail-closes to
> vector and GQSR is structurally pinned at opt-in. The fix is confined by design: a new implementation
> of the existing DIP port `GraphExtractor` (`extract(text): Extraction`) — there is **no LLM extractor
> today** — slotted in behind the port without touching the pipeline (OCP), then a live re-run of the
> gate the v5 M2 milestone already built.
> Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release pass
> per milestone).

> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is `## M<N> — [ ] <name>`
> with Objective + Definition of Done + Dependencies. The implementing plan carries `milestone_id: M<N>`
> in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and writes
> `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md` (v6 milestones live in THIS file, not
> `ROADMAP.md` — flip with `--roadmap ROADMAP-v6.md`, or manually with a roadmap-runs audit file as v5
> did).

> **Kind:** strategic successor to `ROADMAP-v2.md` (multimodal — COMPLETE), `ROADMAP-v3.md` (measured
> quality & scale — COMPLETE), `ROADMAP-v4.md` (connector catalogue — COMPLETE), and `ROADMAP-v5.md`
> (GraphRAG global-sensemaking — RELEASED in `v0.0.0-rc.72`, M0-M4 all `[x]`). Authored via the full
> 7-question inception grill at
> `.claude/knowledge-base/grills/graphrag-llm-extraction-v6-roadmap-grill.md`.

## Why v6, why now

v5 shipped the whole global-sensemaking spine end-to-end: **M0** community detection (seeded Louvain,
no-LLM), **M1** metered community reports (sha-cached), **M2** `strategy:'global'` (map-reduce over
reports), **M3** live dogfood + the **GQSR** north-star, **M4** the DRIFT gate (NOT-NEEDED-NOW). It works
— on an entity-rich corpus (s017) GQSR reads 1.00, **provably-non-fallback**.

But the v5 **M2 gate returned a live NO-GO** on the realistic stage-1 corpus, and the root cause is
upstream of everything v5 built: the **heuristic extractor**. Capitalized-token spans + co-occurrence
produce a graph that is either too sparse (thematic prose with few proper nouns) or too noisy (every
capitalized word is an "entity") for Louvain to find meaningful communities. No communities → no reports
→ `strategy:'global'` returns nothing → GQSR = 0. Every v5 milestone deliberately **avoided per-chunk
LLM calls** (the ~75% indexing-cost driver), which was the right Stage-1 call — but it left the graph
quality bounded by a heuristic that a real corpus defeats.

v6 reverses that one decision, carefully: an `LlmGraphExtractor` that emits **typed entities +
described relationships** (the Microsoft-GraphRAG method), behind the existing port, opt-in, sha-cached,
cost-ceilinged — then re-runs the v5 M2 gate to see if the richer graph finally lets global-sensemaking
**win** on a real corpus. This is the highest-value continuation: it is the documented reopen trigger for
the v5 M2/M4 gates, and it is the only path by which the GQSR north-star moves above 0 outside a
synthetic corpus.

### Explicitly out of scope

- Rewriting the ingest pipeline or the `Retriever`/`GraphExtractor` ports — v6 adds ONE new port
  implementation, nothing else.
- Replacing Louvain community detection (v5 M0 stays as-is — a better graph feeds the same clusterer).
- DRIFT / incremental community maintenance (v5 M4 stays NOT-NEEDED-NOW until its documented reopen
  trigger fires).
- New embedding/LLM providers, multimodal extraction, or schema-guided extraction beyond a basic entity
  type taxonomy.
- Making `strategy:'global'` a hard default for all corpora — it stays opt-in / fail-closes; v6 only
  proves *when* it wins and may relax the gate under documented conditions.

### Hard constraints

- **Cost posture (the central tension):** an LLM call per chunk reverses the anti-per-chunk-LLM stance
  the entire v5 line preserved. Bound it exactly as v5 M1 bounded report generation: **opt-in flag**
  (default off → ingest byte-identical), **sha-keyed extraction cache** (unchanged chunk → zero new LLM
  calls), **per-run cost/token ceiling** that halts **fail-closed**, fully **metered**.
- **DIP/LSP:** the new extractor MUST satisfy the existing `GraphExtractor` port contract exactly —
  `extract(text): Extraction` with `{entities, edges}` — so `extract-stage.ts` and the whole pipeline are
  untouched. The heuristic extractor remains the default.
- **Determinism where possible:** temperature 0 + a fixed seed; extraction is best-effort and fail-soft
  (a malformed LLM response degrades to fewer entities, never a crashed ingest).
- **Workspace-isolated (Model-B), metered, honest gate:** a second NO-GO is a valid outcome — v6 must not
  rig the corpus or the extractor to manufacture a GO (Unbreakable Rule 3).

### North-star

**GQSR moves 0 → >0 on a real (non-synthetic) corpus** where the heuristic extractor produced 0.
Satellite guardrail: **LLM-extraction cost per 1k chunks** stays under an agreed ceiling and flat-or-
falling as the sha-cache warms.

---

## M0 — [x] LLM graph extractor (walking skeleton)

**Objective:** Introduce `LlmGraphExtractor implements GraphExtractor` — a single metered LLM call per
chunk that emits typed entities + described relationships (Microsoft-GraphRAG extraction prompt, ported
like v5 M1's report prompt) — selectable behind a flag, with the pipeline untouched.

**Definition of Done:**
- [ ] `LlmGraphExtractor` satisfies the existing `GraphExtractor` port (`extract(text): Extraction`); the heuristic extractor stays the default (LSP: existing tests pass unchanged).
- [ ] One LLM call per chunk extracts `{entities (name+type), edges (src, dst, description, weight)}`; malformed/failed responses degrade fail-soft (fewer entities, never a crash).
- [ ] Behind a new flag (e.g. `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM`), off by default → ingest byte-identical when off; requires the existing `LOOPKNOWLEDGE_GRAPH_EXTRACTION`.
- [ ] Metered: emits `graph_extraction_llm_entities` / `_edges` / `_tokens`. Temperature 0 + fixed seed.
- [ ] Wiring triad: wired into `extract-stage.ts` via injection (caller), an integration test over real Postgres+OpenAI proving entities+edges land in `graph_entities`/`graph_edges`, and a runtime metric observed.

**Dependencies:** none (builds on the shipped v5 graph store + port).
**milestone_id:** `M0`
**Top risks:** (1) hallucinated / inconsistent entity names inflate the graph → normalization + the M2 gate measure it; (2) cost per chunk → bounded in M1 (cache + ceiling), off-by-default until then.

---

## M1 — [x] Extraction cost control — sha cache + fail-closed ceiling

**Objective:** Make LLM extraction affordable and re-ingest-safe: a sha-keyed extraction cache so an
unchanged chunk costs zero new LLM calls, plus a per-run cost/token ceiling that halts fail-closed —
mirroring the v5 M1 report-cache pattern that already works.

**Definition of Done:**
- [ ] `extraction_sha` over the chunk's stable inputs keys a cache; a sha hit REUSES the cached extraction (zero LLM), a miss extracts + caches. Cache survives re-ingest of unchanged chunks.
- [ ] Per-run token/cost ceiling (`LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP`) halts generation **fail-closed** (parsed fail-fast at boot; 0 allowed = disabled explicitly, never silently).
- [ ] Metrics: `graph_extraction_llm_generated` / `_reused` / `_tokens`; `cost_per_1k_chunks` for extraction reported (satellite north-star).
- [ ] Wiring triad; an integration test proves a second ingest of an unchanged corpus makes zero new extraction LLM calls (`_reused` == chunk count, `_generated` == 0).

**Dependencies:** M0.
**milestone_id:** `M1`
**Top risks:** (1) sha computed over unstable inputs → cache never hits (mirror M1-reports' sorted-input sha); (2) ceiling too low silently truncates the graph → metered + surfaced, off-by-default.

---

## M2 — [x] Extraction quality — gleaning + typed entities + relationship descriptions

**Objective:** Maximize graph density/quality so communities actually form: multi-round **gleaning**
("keep extracting until no new entities", à la MS-GraphRAG), an entity-type taxonomy, and described
(not just co-occurrence) relationships — the layer that turns a single-pass extraction into a graph
Louvain can cluster.

**Definition of Done:**
- [ ] Multi-round gleaning with a bounded max-rounds; each round adds only new entities/edges (idempotent, deterministic given temperature 0 + seed).
- [ ] Entity normalization/dedup across gleaning rounds and within a scope (same entity from two chunks → one node); relationship descriptions persisted on edges.
- [ ] A measurable density improvement over M0 single-pass on a fixture corpus (entities/edges per 1k chunks up; graph connectivity up) — unit + integration asserted.
- [ ] Gleaning respects the M1 cost ceiling (rounds stop when the cap is hit, fail-closed); metered per round.

**Dependencies:** M0, M1.
**milestone_id:** `M2`
**Top risks:** (1) gleaning runs away on cost → bounded rounds + the M1 ceiling; (2) over-merging distinct entities in normalization → conservative normalization + the gate measures downstream quality.

---

## M3 — [x] Real eval corpus + gold global-sensemaking questions

**Objective:** Curate a small **real, entity-rich** corpus (real technical/report docs with recurring
entities) + gold global-sensemaking questions, wired into the v5 eval harness (`global_sensemaking`
stratum) and a dogfood scenario — the measurement substrate the reopened gate needs (the v5 gate failed
on *synthetic* thematic prose; this proves the value under realistic conditions).

**Definition of Done:**
- [x] A committed real corpus (license-clean, small) + a gold set of global-sensemaking questions with expected-answer signals, in the eval harness `global_sensemaking` stratum.
- [x] A dogfood scenario (`s018`-style) exercises `strategy:'global'` over the real corpus across API/SDK/MCP and reports GQSR with the provably-non-fallback accept signal (reuse the v5 M3 `community_id`-tagged-report check).
- [x] The corpus is documented (provenance, why entity-rich, license) so the gate verdict is reproducible and honest (not cherry-picked to force a GO).

**Dependencies:** none (can parallelize with M1/M2); consumed by M4.
**milestone_id:** `M3`
**Top risks:** (1) corpus cherry-picked to guarantee a GO → document provenance + keep it representative, not adversarially easy; (2) license contamination → license-gate the sources.

---

## M4 — [x] Reopen the global-sensemaking gate (GO / NO-GO) with the LLM extractor

**Objective:** Re-run the v5 M2 live gate — `strategy:'global'` vs the baseline {hybrid+rerank,
graph-bounded} on the `global_sensemaking` stratum — but now with the **LLM extractor** over the **real
corpus**, and emit an honest GO or NO-GO.

**Definition of Done:**
- [x] The live multi-config gate (real OpenAI embeddings + M0→M2 LLM extraction → v5 M0 detection → v5 M1 reports → 3-config eval) runs over the M3 corpus and writes a verdict audit at `.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md`.
- [x] Verdict computed by the existing `computeGateVerdict` (GO iff `strategy:'global'` strictly beats the best baseline on `global_sensemaking` recall AND no `local_fact` regression AND multi-hop OK) — **GO** (global 0.3667 > baselines 0.0000).
- [x] **GO**: proceed to M5. (NO-GO path unused; the audit records the reopen story + config anyway.)
- [x] No rigging: the corpus + extractor config are the committed M3/M2 artifacts (single-pass `maxGleanings=0`), not tuned per-run (Rule 3); baselines' 0.00 empirically confirmed a genuine miss (errored=0).

**Dependencies:** M2, M3.
**milestone_id:** `M4`
**Top risks:** (1) another NO-GO → valid outcome, but the audit must diagnose WHY (extraction quality vs retrieval vs corpus) so v7 has a target; (2) stub/heuristic contamination invalidating the semantic verdict → live-only, real embeddings + real reports (the v5 M2 discipline).

---

## M5 — [x] GQSR proof — 0 → >0 on the real corpus (north-star payoff)

**Objective:** If M4 is GO, prove the north-star: **GQSR climbs from 0 to >0** on the real corpus where
the heuristic extractor read 0, via the dogfood harness — and document the corpus conditions under which
`strategy:'global'` is trustworthy enough to relax its opt-in gate.

**Definition of Done:**
- [x] A live run over the M3 real corpus records **GQSR > 0** (provably-non-fallback) with the LLM extractor — the DEFAULT retrievals (hybrid/graph) score 0.00, `strategy:'global'`+LLM scores **0.3667** → GQSR 0→>0, captured in a dated evidence file. **Honest refinement (Rule 3):** the "heuristic records GQSR = 0" sub-hypothesis was REFUTED by measurement (heuristic = 0.2167 — it forms communities over entity-rich prose); the v6 differentiator is community QUALITY (+0.1500 recall), not binary formation. The north-star (0.00 default → 0.3667 global+LLM) stands.
- [x] The cost satellite is reported (`.../evidence/graphrag-v6-m5-gqsr-2026-07-12.md`): heuristic extraction is 0-LLM; reports LLM-generated in both configs; M1 sha-cache makes re-runs zero-LLM. Guardrail recorded, never traded (ADR-M5-4).
- [x] A documented `strategy:'global'` posture recommendation (`.../audits/graphrag-v6-m5-posture-2026-07-12.md`) — STAYS opt-in (0.37 partial + corpus-conditional + cost), with concrete evidence-gated relax conditions. Not a blanket flip.
- [x] `/review` = READY_TO_MERGE (`.../reviews/graphrag-v6-m5-gqsr-review-2026-07-12.md`). The v6 spine (M0-M5) is DELIVERED on `develop`; the develop→main release merge + tag is the Rule-4 human-gated step.

**Dependencies:** M4 (GO path). If M4 is NO-GO, M5 is closed as NOT-APPLICABLE with the M4 audit as the deliverable (a valid gated completion — no GQSR proof to show, honestly).
**milestone_id:** `M5`
**Top risks:** (1) GQSR still 0 despite GO on recall (retrieval wins but the answer path doesn't accept) → the M3 accept signal + the answer path are re-examined; (2) cost ceiling breached to hit the number → the guardrail is a hard gate, not negotiable.

---

## State-of-the-art references

Already cloned under `.claude/knowledge-base/references/` (no new clones — parsimony). Each is consulted
by `/discover-plan` during the v6 milestones.

| Peer | License | Why it's here | Supports milestone(s) | What to study |
|---|---|---|---|---|
| `graphrag` (Microsoft) | MIT | The canonical LLM entity+relationship extraction + gleaning method v6 ports | M0, M2, M4 | `graphrag/index/operations/extract_graph` prompt + gleaning loop; entity/relationship schema |
| `lightrag` | MIT | Lighter dual-level extraction + graph build; a cheaper-extraction counterpoint | M0, M2 | Extraction prompt economy; entity dedup/merge across chunks |
| `hipporag` | MIT | PPR over an LLM-built graph; alternative graph-quality signal | M2, M4 | How graph quality affects downstream retrieval; entity linking |
| `r2r` | MIT | Production RAG with graph extraction as a pipeline stage | M0, M1 | Extraction stage cost control + caching in a real system |

> References were seeded across prior roadmaps (`_catalog.md`); v6 adds no new peers — the LLM-extraction
> SOTA set is already present.
