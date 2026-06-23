# ROADMAP — RAG Answer Quality (Corrective + Self-Reflective RAG)

> Strategic roadmap for making `@usetheo/rag` answers **trustworthy**: detect & reduce hallucination, correct bad retrievals, and **measure** the win. Grounded in the discovery blueprint `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md` (verdict SHIPPABLE_WITH_CAVEATS 89, 7 ADRs). Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release pass per milestone).
>
> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is `## M<N> — [ ] <name>` with Objective + Definition of Done + Dependencies. The implementing plan carries `milestone_id: M<N>` in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and writes `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.

## Vision

The #1 pain of production RAG is **hallucination** — the model answers confidently from irrelevant or thin retrievals. Today our pipeline (retrieve → rerank → generate) has no critique loop and the `Answer.confidence` field is unset. This roadmap adds a **grading + correction layer** — entirely as injectable pipeline stages behind opt-in flags (no LangGraph, no graph framework — Unbreakable Rule 9), reusing what we already own (cross-encoder reranker = relevance signal; `Answer.confidence` = groundedness target) — and the **evaluation harness** that turns "feels better" into measured proof (Unbreakable Rule 1 — 95% confidence).

## North-star metric

A **faithfulness/groundedness score** (M2 eval harness) measured on a fixed question set, demonstrating that `self_check` + `corrective` raise grounded-answer rate vs the baseline pipeline — at a documented, opt-in latency/cost.

## Sequencing rationale (from blueprint ADR D7)

Lowest-risk / highest-ROI first; each milestone is independently shippable behind a flag. Self-check is the cheapest hallucination defense (zero new deps, reuses `confidence`). Corrective reuses the reranker. Eval measures both. Web fallback is deferred until corpus-miss demand is proven (it is the only milestone needing a NEW runtime dependency).

```
M0 (self-check) ──▶ M1 (corrective) ──▶ M3 (web fallback, Tavily)
       │                  │
       └──────────────────┴──▶ M2 (eval harness — measures M0 + M1)
```

---

## M0 — [ ] Self-RAG groundedness self-check (`self_check` flag → `Answer.confidence`)

**Objective:** Add an opt-in `self_check` flag to `POST /v1/answers` (+ `/v1/answers/stream`) that, after generation, runs an LLM groundedness grader over (answer, retrieved chunks) and maps the verdict to the existing `Answer.confidence` (`high|medium|low`); on a "not grounded" verdict, regenerate once, then flag `confidence: low` if still ungrounded. Introduces the `Grader` port (DIP, stubbable). **Zero new runtime dependencies.**

**Why first:** cheapest, highest-ROI hallucination defense; reuses the unused `confidence` field; introduces the `Grader` port that M1 also needs.

**Definition of Done:**
- [ ] `Grader` port in `@usetheo/rag` (domain) with `gradeGroundedness(answer, docs)` binary grader; LLM-backed impl via the existing `LlmProvider` + zod structured output (`{binary_score: 'yes'|'no'}`); stub impl for tests.
- [ ] Grader prompt adopted verbatim from the blueprint (T3-b hallucination grader).
- [ ] `pipeline.answer`/`answerStream` accept `self_check` (default false); when true: generate → grade groundedness → populate `confidence`; regenerate-once on "not grounded"; bounded (max 1 regen).
- [ ] `confidence` populated on the `Answer` (`high` grounded+answered / `medium` after-regen / `low` ungrounded-at-limit).
- [ ] `self_check` flag wired on `POST /v1/answers` + `/v1/answers/stream` (mirror the `rerank` flag wiring) + the SDK + OpenAPI spec.
- [ ] Unit tests with a **stub grader** assert routing (grounded → confidence high; ungrounded → regenerate → low) deterministically; no real-LLM dependency in unit tests.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** none.
**milestone_id (for the plan):** `M0`
**Blueprint refs:** ADR D1 (Grader port), D3 (prompts), D4 (confidence mapping), D7 (order); Recommendations #1, #2, #4.

---

## M1 — [ ] CRAG relevance-gate + query-rewrite (`corrective` flag)

**Objective:** Add an opt-in `corrective` flag that, before generation, grades retrieved-chunk relevance (default: threshold on the existing cross-encoder `rerank_score`; optional strict LLM relevance grader) and, when too few chunks pass, rewrites the query (LLM) and re-retrieves once internally (NO web). Proceeds with the relevant subset. **Zero new runtime dependencies.**

**Why second:** reuses the reranker relevance signal and the `Grader` port from M0; closes the "bad retrievals flow into generation" gap without external deps.

**Definition of Done:**
- [ ] `Grader.gradeRelevance` (reranker-threshold default + optional LLM binary grader, prompt from blueprint T3-a).
- [ ] Corrective stage in `pipeline.answer`/`answerStream` (default off): grade relevance → if below threshold, `transform_query` (LLM rewrite, blueprint T1) → re-retrieve once → proceed with relevant subset.
- [ ] Bounded (max 1 rewrite+re-retrieve); never loops unbounded.
- [ ] `corrective` flag wired on `POST /v1/answers` + `/v1/answers/stream` + SDK + OpenAPI.
- [ ] Unit tests (stub grader) assert: all-relevant → no rewrite; below-threshold → rewrite + re-retrieve invoked; deterministic.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (the `Grader` port).
**milestone_id:** `M1`
**Blueprint refs:** ADR D1, D2 (stages, no graph), D3, D5 (defer web); T1; Recommendations #3, #5.

---

## M2 — [ ] Evaluation harness (R2.3) — faithfulness / groundedness / recall@k

**Objective:** Build an offline evaluation harness that scores the pipeline on a fixed question/answer set: retrieval **recall@k** + **MRR**, and answer **faithfulness/groundedness**. Run it with `self_check`/`corrective` off vs on to **prove** the quality features raise grounded-answer rate at a documented latency/cost.

**Why third:** companion that measures M0 + M1 — turns "feels better" into evidence (Unbreakable Rule 1). Not a hard prerequisite to ship M0/M1 (the references ship without eval), but the gate that justifies their cost.

**Definition of Done:**
- [ ] `Evaluator` interface + concrete metrics (recall@k, MRR, faithfulness/groundedness) over a small fixture corpus + question set committed to the repo.
- [ ] A reproducible report comparing baseline vs `self_check` vs `corrective` (grounded-answer rate, recall@k, latency, cost delta).
- [ ] Deterministic where possible (retrieval metrics exact; LLM-graded faithfulness documented as the one non-deterministic axis).
- [ ] Wired as a `pnpm` script (e.g. `pnpm --filter @usetheo/rag eval`); documented in README.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (something quality-improving to measure; sequences after M1 by id-order so it can measure both).
**milestone_id:** `M2`
**Blueprint refs:** ADR D6 (eval is companion, not prerequisite); Q6; Recommendation #6.

---

## M3 — [ ] CRAG web-search fallback (Tavily) — DEFERRED until demand proven

**Objective:** Extend the `corrective` flow with a web-search fallback for the CRAG "incorrect" verdict (nothing relevant in the corpus): when re-retrieval still yields no relevant chunks, optionally fall back to a web search (Tavily) behind its own flag + config. **Introduces the only NEW runtime dependency** of this roadmap — gated on its own `/deps-audit` (CVE) + cost/auth review.

**Why last / deferred:** YAGNI until M2 evidence shows corpus-miss is a frequent real failure mode; it adds an external dep + cost + auth + an external-I/O failure surface. Do NOT start until M2 data justifies it.

**Definition of Done:**
- [ ] `/deps-audit` PASS on the web-search dependency (Tavily or chosen provider) — no critical CVE.
- [ ] `WebSearch` port (DIP) behind a `corrective_web_fallback` flag + `THEORAG_TAVILY_API_KEY` config; off by default.
- [ ] Failure scenarios covered (timeout / 5xx / rate-limit) per `cycle-plan` failure-scenarios contract.
- [ ] M2 eval shows web fallback improves grounded-answer rate on corpus-miss questions.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M1 (extends the corrective flow), M2 (evidence to justify the new dep).
**milestone_id:** `M3`
**Blueprint refs:** ADR D5 (deferred web fallback); Q4 (Tavily dep); Recommendation #7.

---

## How to drive this roadmap

- Per milestone: `/auto-plan M<N>` (runs the full discover→plan→implement→review→release chain, persisting `milestone_id: M<N>` in the plan frontmatter) — OR run the cycle skills manually slice by slice.
- `cycle-release` flips the milestone checkbox `[ ] → [x]` post-merge and writes the audit trail at `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.
- The blueprint's `Grader` port (M0) is the keystone — M1 reuses it; M2 measures M0+M1; M3 is gated on M2 evidence.
- **Discovery is already done** (blueprint `crag-self-rag` SHIPPABLE_WITH_CAVEATS 89) — milestones M0/M1 can skip the discover phase and go straight to `/to-plan` citing the blueprint.

## Out of scope (explicit)

- Adopting LangGraph or any graph-orchestration framework (Rule 9 — we implement the technique as pipeline stages).
- Agentic multi-tool RAG beyond the corrective/reflective loop (YAGNI until these land + are measured).
- Self-RAG "retrieve-on-demand" router as a separate feature (the adaptive router is folded into M1's relevance gate; a standalone router is deferred).
