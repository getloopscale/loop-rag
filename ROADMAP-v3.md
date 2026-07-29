# ROADMAP v3 — Measured quality & scale (evidence-first)

> Strategic roadmap for turning `@usetheo/rag` from "works on a demo corpus" into a **measured,
> scale-aware** RAG primitive. Grounded in the maturity gap analysis
> `.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md` (theo-rag vs. the
> field: RAG-at-scale + PDF-parsing failure modes). Driven by `cycle-roadmap` → `cycle-auto-plan`
> (one full discover→plan→implement→review→release pass per milestone).
>
> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is
> `## M<N> — [ ] <name>` with Objective + Definition of Done + Dependencies. The implementing plan
> carries `milestone_id: M<N>` in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and
> writes `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.

> **Progress (2026-07-10): ROADMAP-v3 COMPLETE.** M0 shipped (`rc.62`). M1 (PDF header/column cleanup)
> + M2 (HNSW scale-bench harness + real recall/latency curve) reached READY_TO_MERGE and ride release
> PR #89 (`rc.63` + `rc.64`). M3/M4/M5 are **GATED** milestones: run against the M0/M1/M2 evidence, none
> surfaced a build-triggering signal, so all three **closed as evidence-backed "not needed (now)"** —
> the roadmap's own valid ROADMAP_COMPLETE path (see
> `.claude/knowledge-base/audits/m3-m4-m5-evidence-gate-2026-07-10.md` for the reopen triggers). Honest
> bottom line: we built the measurement (M0) + the cheap-and-certain wins (M1/M2) and did NOT
> speculatively build a GPU docling service or a sharded index for problems we have not measured — which
> is exactly what M0 exists to prevent (Rules 10/11).

## Why v3, why now

v1 closed the answer-quality core (Self-RAG/CRAG/web-fallback) + the connector catalogue; v2 closed
the multimodal-ingestion gap (audio/video/tables/images + the fast/hi_res tier). With those frontiers
closed, the gap analysis against three field sources (arXiv:2506.18027 multimodal PDF QA; Manzke
"dies at 30 million" scale failure modes; Unstract "PDF hell") named the honest remaining gaps:

- **We are ahead where it is hard** — metadata **pre-filter before the vector search** (the exact
  "partitioning, not retrieval" fix Manzke prescribes), permission-aware retrieval (edge Model-B +
  per-verb scopes — Manzke says 89% of systems ship without it), hybrid + rerank + Self-RAG.
- **Our real gaps are: (1) proven scale past ~1M docs, (2) formal evaluation [now M0, done],
  (3) chunking heterogeneity, (4) PDF-layout intelligence, (5) ingest enrichment.**

The disciplined move — the gap analysis's core recommendation — is **measure first, then let the
evidence pick the work**. That is why M0 (evaluation) shipped first, and why M1–M5 are ordered by
"cheap + certain" before "expensive + gated on a demand signal".

## Vision

A user asks "is our retrieval getting better or worse?" and gets a **number** — a golden-set recall /
NDCG delta, run against real Postgres, that gates every quality change. A team ingesting a
multi-column, header-noisy PDF gets clean chunks (no repeated running-headers polluting embeddings).
An operator projecting growth to 10M+ chunks has an **empirical** HNSW recall/latency curve — not a
hope. Every heavier investment (a doc-type chunker, a docling hi_res backend) is **gated on the eval
harness surfacing the demand**, never built speculatively (Unbreakable Rules 10/11 — KISS/YAGNI).

## North-star metric

**No quality or scale claim ships without a golden-set number.** Concretely: a fixed labeled corpus
scored by M0's harness (recall@k / hit-rate@k / NDCG@k / MRR) against real pgvector, with a persisted
regression baseline — so every M1–M5 change is accepted or rejected on a measured delta, and the
scale story (M2) is an empirical curve at 1M/5M/10M, not an estimate.

## Baseline Context — what v1+v2 already left (verified file:line)

- **Retrieval:** metadata **pre-filter before ANN** (`packages/core/src/domain/retrievers/index.ts`,
  `_internal/build-retrieve-sql.ts` `composeWhere`), hybrid (`hybrid-retriever.ts`), rerank
  (`packages/api/src/server/providers/reranker-selection.ts`) — the hard, differentiating parts exist.
- **Tenancy:** edge Model-B + per-verb scopes (`theo-rag/CLAUDE.md § Level-2`, ADR 0005) — the
  permission-aware retrieval Manzke says most lack.
- **Eval (M0, shipped rc.62):** `@usetheo/rag/eval` — `metrics.ts` (recall/MRR/precision/hit-rate/NDCG,
  pure), `baseline.ts` (`compareToBaseline`), `eval/run-live.ts` (`eval:live` runner).
- **PDF today:** `packages/core/src/domain/loaders/unpdf-loader.ts` = digital text only — no
  header/footer noise removal, no multi-column reading order, PDF tables deferred (M3-v2 D5).
- **Chunkers:** 2 (`recursive-character-chunker.ts`, `heading-aware-chunker.ts`), loader-keyed, not
  doc-type-classified.
- **Scale:** single pgvector HNSW; recall/latency past ~1M chunks unproven; no sharding/quantization.

## Prior Art & Related Work

- Gap analysis: `.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`.
- Eval blueprint (M0 source): `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md`.
- Docling hi_res backend (M4, on-shelf, demand-gated):
  `.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md` +
  `.claude/knowledge-base/competitive/docling-analysis-2026-07-10.md`.

## Sequencing rationale

Cheap + certain first; expensive + gated last. **M0 (eval)** is done — it is the measurement that
makes the rest evidence-driven. **M1 (PDF noise/columns)** and **M2 (scale validation)** are concrete,
low-risk, high-certainty next steps (pure-TS, or measurement-only). **M3 (chunking)**, **M4 (docling
hi_res)**, and **M5 (enrichment)** are **gated**: each proceeds only when M0's harness (or real usage)
produces a signal that the gap actually costs us. This prevents speculatively building a GPU ML service
or a sharded index for a problem we have not proven we have.

## M0 — [x] Evaluation harness — golden-set metrics + regression baseline + live wiring

**Objective:** Measure retrieval quality with a golden set so every later change is evidence-backed.

**Definition of done:** `@usetheo/rag/eval` reports recall@k / hit-rate@k / NDCG@k / MRR (pure,
deterministic), diffs a per-run baseline against a threshold, and wires the evaluator to the real
`createVectorRetriever`. **Shipped `v0.0.0-rc.62`.**

> **Correção do texto — 2026-07-29 (#183, entregue pelo M10 do `ROADMAP-v9.md`).**
>
> Este DoD afirmava, até hoje, que o wiring estava *"proven against real pgvector"* sobre um
> *labeled corpus*. **A afirmação não se sustentava.** Medição: os três corpora de eval-live
> tinham 2 casos cada e **todos os gold IDs eram template `<...>`** — o `_note` do próprio
> arquivo instruía o operador a substituí-los por IDs do banco dele. A prova, se aconteceu,
> foi uma execução local não registrada: não era reprodutível por terceiro, não estava no
> repositório e não podia rodar em CI. E o **M1 abaixo declara herdar essa prova**.
>
> O que de fato existia e continua valendo: as métricas puras e a comparação de baseline.
> O que não existia: o corpus rotulado. O M10 do v9 entregou o golden set auto-contido
> (45 documentos, 24 perguntas, 2 casos negativos) com o gold ID nascendo no arquivo.
>
> O texto foi corrigido em vez de o checkbox ser revertido porque a maior parte do M0
> **foi** entregue; reverter apagaria trabalho real. Registrar a distância entre o que foi
> afirmado e o que foi feito é mais útil que fingir que uma das duas não aconteceu.

**Dependencies:** none (extends the v1 groundedness-harness discipline).

## M1 — [x] Cheap PDF quality wins — header/footer noise removal + multi-column reading order

**Objective:** Close the two most common "PDF hell" gaps (Unstract #4 running-header noise, #2
multi-column reading order) in the digital-PDF path — pure-TS, zero new service, zero new dependency.

**Definition of done:** `unpdf-loader.ts` (a) strips repeated running headers/footers/page-numbers
(detected by cross-page repetition) so they stop polluting chunks/embeddings, and (b) linearizes
multi-column pages in human reading order using pdfjs text + coordinates. Proven by unit tests for the
noise-detection + column-ordering heuristics. Zero new deps.

> **Correção do texto — 2026-07-29 (#183).** Este DoD afirmava que a prova vinha do harness do M0,
> sobre *"a labeled multi-column / header-noisy PDF corpus"* com **delta de recall@k não-negativo**.
> Medição: `packages/core/eval/fixtures/pdf-corpus/labeled-corpus.json` tem **2 casos, ambos com
> gold ID em template** (`<uber_2021-document-id>`) — não havia corpus rotulado com que calcular
> delta algum. Os testes unitários das heurísticas **existem e passam**; é neles que a entrega se
> sustenta. A afirmação sobre o delta de recall@k foi removida em vez de mantida com ressalva,
> porque uma prova que não pode ser reproduzida não é uma prova mais fraca — é outra coisa.

**Dependencies:** M0 (the harness proves the gain).

## M2 — [x] Scale validation — empirical HNSW recall/latency at 1M / 5M / 10M

**Objective:** Replace the "works at ~1M" hope with an **empirical** pgvector HNSW recall + latency
curve at 1M/5M/10M synthetic chunks, so the decision to invest in sharding/quantization is
evidence-driven (Manzke #1), not speculative.

**Definition of done:** an `/analysis`-style benchmark seeds 1M/5M/10M chunks and reports recall@k
(vs. an exact-KNN ground truth) + p50/p95 latency + index build time + memory, with mean ± std dev over
≥ 3 runs and a committed baseline. A written verdict: does HNSW hold recall/latency at target scale, or
is sharding/quantization warranted? **No sharding is built in this milestone** — it only measures and
recommends (YAGNI).

**Dependencies:** M0 (recall metric feeds the measurement).

## M3 — [x] Chunking heterogeneity — doc-type-aware chunker selection (GATED — CLOSED: not needed, evidence-gate)

**Objective:** Add a targeted chunker only where M0's harness shows a specific doc-type losing recall
under the current 2 chunkers (Manzke #3) — not a speculative "multiple pipelines" build.

**Definition of done:** GATED — proceed only when M1/M2 evidence (or real usage) shows a doc-type with
measurably worse recall. Then: a doc-type→chunker selection seam + the one targeted chunker, accepted on
a **positive recall@k delta** for that doc-type with no regression elsewhere. If no doc-type shows a
loss, this milestone closes as "not needed — evidence shows the 2 chunkers suffice" (a valid outcome).

**Dependencies:** M0, M1.

## M4 — [x] PDF-layout hi_res backend (docling) — SHIPPED v0.0.0-rc.65 (two-tier: pure-TS geometry default + docling opt-in escalation)

**Objective:** Deliver PDF table structure + layout + scanned-page understanding via the on-shelf
docling hi_res backend blueprint — only when a demand signal justifies the GPU/service cost.

**Definition of done:** DEMAND-GATED — proceed only when the eval harness (or a real customer corpus)
shows table/layout/scanned PDFs materially losing recall AND there is a concrete need. Then: wire
docling-serve as the `hi_res` backend behind the M4-v2 loader seam per the blueprint, accepted on a
recall@k delta for a table/scanned-PDF corpus. Until the signal exists, this stays a documented,
un-built option (the blueprint is SHIPPABLE and on-shelf).

**Dependencies:** M0, M1.

## M5 — [x] Ingest enrichment — entity / classification / temporal tagging (GATED — CLOSED: not needed, evidence-gate)

**Objective:** Add ingest-time enrichment (classification, entity, geo/temporal tags) to power richer
metadata filtering/routing (Manzke #6) — gated on a concrete filtering need.

**Definition of done:** GATED — proceed only when a real filtering/routing use case needs an enrichment
the current metadata does not carry. Then: an enrichment seam producing typed metadata that the
existing filter engine can query, accepted on a filter-precision improvement. No speculative enrichment.

**Dependencies:** M0.

## Drawbacks & Risks

| Risk | Severity | Mitigation |
|---|---|---|
| The golden corpus is small/hand-curated → metrics are illustrative, not statistically robust (Manzke #5). | MEDIUM | Grow the corpus toward 200+ human-validated questions before treating deltas as authoritative; the M0 harness is designed to grow the set without code change. |
| Scale benchmark (M2) is synthetic — real corpora may behave differently. | MEDIUM | Report the synthetic caveat explicitly; use real embeddings + realistic metadata distributions; treat the curve as a directional signal, not a guarantee. |
| Gated milestones (M3–M5) could become "never done" excuses to skip real gaps. | LOW | The gate is a measured signal, not vibes: M0's harness is what surfaces the signal, so "not needed" is an evidence-backed outcome, not avoidance. |
| Building sharding/docling speculatively (violating the evidence-first order). | MEDIUM | The sequencing rationale + the GATED markers are the contract; a plan that builds M3/M4/M5 without the M0 signal is a review BLOCKER. |

## Unresolved Questions

- The golden corpus contents (which documents/questions) — to be defined when M1 needs a labeled
  multi-column/header-noisy PDF set; grown incrementally per milestone.
- Whether the M2 scale verdict triggers a v3.1 sharding/quantization milestone or is deferred — decided
  by the empirical curve, not now.
- V3 completion criterion: M0–M2 delivered + M3–M5 each either delivered or closed as evidence-backed
  "not needed". (M3–M5 closing as "not needed" is a valid ROADMAP_COMPLETE path.)
