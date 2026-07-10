# RAG maturity gap analysis — theo-rag vs. the field (2026-07-10)

**Question:** perfect our system — do we have gaps? Assessed against three sources:
- **[A]** arXiv:2506.18027 "PDF Retrieval Augmented Question Answering" — multimodal PDF (text/
  images/diagrams/graphs/tables) integration into RAG.
- **[B]** Manzke, "Your RAG works on 10,000 docs, here's why it dies at 30 million" — scale + maturity.
- **[C]** Unstract, "PDF hell and practical RAG" — 12 concrete PDF-parsing failure modes.

Grounded in a capability audit of the actual codebase (file:line), not marketing.

## Verdict in one paragraph

theo-rag is **genuinely mature on the axes that are hard and that most systems skip** — metadata
**pre-filter before the vector search** (the exact "partitioning, not retrieval" fix [B] prescribes),
hybrid vector+keyword, reranking, Self-RAG/CRAG answer quality, and **edge Model-B tenancy + per-verb
scopes** (the permission-aware retrieval [B] says 89% ship without). It has **real, honest gaps** on:
(1) **proven scale** past ~1M docs, (2) a **formal evaluation harness** (golden sets + per-stage
tracking), (3) **chunking heterogeneity**, (4) **PDF-layout intelligence** ([A]+[C]), and (5)
**ingest-time content enrichment**. The highest-leverage next move is **not** PDF or scale — it is
**evaluation**, because without it we cannot know which of the other gaps actually costs us recall on
our corpus (and [B]'s #1 lesson is "teams optimize on gut feeling instead of evidence").

## Capability audit — what we actually have (file:line)

| Capability | Status | Evidence |
|---|---|---|
| Metadata **pre-filter before ANN** (search-space reduction) | ✅ **have** | `retrievers/index.ts` ("PRE-FILTER metadata via Mongo→SQL"); `_internal/build-retrieve-sql.ts` `composeWhere` |
| Hybrid retrieval (vector + keyword) | ✅ have | `retrievers/hybrid-retriever.ts`, `keyword-retriever.ts` |
| Reranking | ✅ have | `providers/reranker-selection.ts` |
| Modality filter (`content_type $eq/$in/$ne/$nin/$not`) | ✅ have (M0/M10) | `_internal/content-type.ts`, filter-composer |
| Multi-tenant isolation + per-verb scopes + edge Model-B (CWE-441) | ✅ **have (strong)** | `theo-rag/CLAUDE.md § Level-2`, ADR 0005 |
| Collections as tenant/partition primitive | ✅ have | `contract/collection/collection.ts` |
| Self-RAG / CRAG / web-fallback (answer quality) | ✅ have (v1) | R2/R3 answer-quality core |
| Chunkers | ⚠️ 2 only (recursive-char + heading-aware) | `chunkers/*.ts` |
| Element extraction at ingest | ⚠️ partial | `ingest/element-ingest.ts` (r4-api-elements) |
| Eval harness | ⚠️ partial (infra, not formal golden set) | `packages/core/eval/`, `scripts/dogfood-retrieval.sh` |
| PDF layout / reading order / tables / scanned | ❌ gap | `unpdf-loader.ts` = `extractText` only; PDF tables deferred (M3 D5) |
| Proven scale > ~1M docs | ❌ unproven | single Postgres/pgvector HNSW; no sharding/quantization/hot-cold |
| Entity/classification/geo/temporal enrichment | ❌ gap | not present |
| Query decomposition / multi-hop | ⛔ out of scope (by design) | primitive, not orchestrator ([[project-rag-primitive-not-orchestrator]]) |

## Gap-by-gap against each source

### [B] Scale — "dies at 30 million"
| [B] failure mode | theo-rag | Assessment |
|---|---|---|
| Vector precision collapses at scale (points equidistant) → **filter before vector search** | ✅ we pre-filter (collection + metadata WHERE before ANN) | **Ahead** — the exact fix is already our architecture. |
| Permission-aware retrieval / RBAC / audit (89% lack it) | ✅ workspace isolation + per-verb scopes + edge mint | **Ahead** — a genuine moat. |
| ANN recall / index build / memory at 30M; sharding; quantization; hot/cold | ❌ single pgvector HNSW, untested at scale | **Real gap** — we are a "works at 10k–~1M" system; 10s of millions is unproven (no sharding, no PQ, no tiering). |
| Chunking heterogeneity (no single strategy across doc types) | ⚠️ 2 chunkers, loader-keyed not doc-type-classified | **Partial gap** — no per-doc-type pipeline selection. |
| Evaluation / golden datasets (< 30% have it) | ⚠️ eval infra + dogfood, no formal ≥200-q expert set + per-stage tracking | **Gap in maturity** — highest leverage (see below). |
| Content enrichment (classification, entity, geo/temporal) | ❌ only element extraction | **Real gap.** |
| Ingestion throughput at scale | ⚠️ pg-boss worker; unproven at 30M ingest | **Partial gap.** |
| Query decomposition non-determinism | ⛔ we are single-call by design | **Non-gap** (scoped out; the consuming Agent decomposes). |

### [A] + [C] PDF multimodal / "PDF hell"
| PDF failure mode ([A]/[C]) | theo-rag | Assessment |
|---|---|---|
| PDF **table structure** (merged cells, spanning) | ❌ deferred (M3 D5) | Gap (the docling blueprint sits ready but was demand-gated). |
| **Multi-column reading order** | ❌ pdfjs glyph order | Gap — multi-column PDFs linearize wrong. |
| **Scanned / image PDFs** (full-page OCR pipeline) | ⚠️ OCR embedded images only, not full-page scanned pipeline | Gap for scanned corpora. |
| Headers/footers/page-number **noise removal** | ❌ we keep them | Gap — repeated noise pollutes chunks/embeddings (cheap to fix). |
| Searchable-PDF double-OCR, rotation, curves-as-text, watermarks, handwriting | ❌ none | Gap — only clean digital-text PDFs work well today. |
| Embedded images → OCR → `content_type='image'` | ✅ have (M3) | Ahead of many. |
| Office (docx/pptx/xlsx) tables + images | ✅ have (M3, deterministic AST) | Ahead. |

**Honest read of PDF:** our PDF path is "clean digital-text PDF, no layout intelligence." Everything
[C] calls "PDF hell" (columns, scanned, noise, forms, rotation) is unaddressed. Whether this is a
priority depends entirely on **what our corpus actually contains** — which is exactly what the
evaluation gap below prevents us from knowing.

## Why EVALUATION is the #1 gap to close first (parsimony-aligned)

[B]'s central lesson: *"Less than 30% of RAG deployments included systematic evaluation from day one…
teams optimize based on gut feeling instead of evidence."* We are currently in that trap for the
gaps above: **we cannot say whether PDF-layout, scale, or chunking is our biggest recall loss** —
because we have no golden-set, per-stage failure harness measuring it.

- Building evaluation is **cheap** (no new service, no GPU — the opposite of the docling debate).
- It is **high-leverage**: it converts every subsequent gap decision (PDF? scale? chunking?) from a
  guess into an evidence-backed call — including whether the demand-gated docling backend is ever
  worth it.
- It matches our own Unbreakable Rules (Rule 1 — 95% confidence; Rule 7 — tests prove behavior) and
  our north-star ("measurable single-call primitive").

**This is the YAGNI-correct sequencing:** measure first, then let the evidence pick the next milestone
— instead of speculatively building a GPU ML service or a sharded index for a scale/PDF problem we
have not proven we have.

## Recommendations (prioritized, honest)

1. **Build a formal evaluation harness first (ROADMAP-v3 M0 candidate).** A ≥200-question golden set
   with human reference answers over a representative corpus, per-stage metrics (retrieval hit-rate,
   rerank gain, groundedness, end-to-end), and regression tracking. Cheap, no new infra, highest
   leverage. It tells us which of the gaps below actually matters.
2. **Cheap PDF wins regardless (low effort, no service):** strip repeated headers/footers/page-numbers
   in `unpdf-loader.ts` (noise removal, [C] #4) and add a multi-column reading-order heuristic for
   digital PDFs (pdfjs gives text + coordinates). These are pure-TS, zero-service, and close the most
   common [C] gaps without the docling debate.
3. **Scale readiness — measure before building.** Load-test pgvector HNSW recall/latency at 1M / 5M /
   10M synthetic chunks (an `/analysis` benchmark). Only if it degrades do we invest in sharding /
   quantization / hot-cold — do NOT pre-build a distributed index (YAGNI).
4. **Chunking heterogeneity — gated on eval.** If the golden set shows a doc-type where our 2 chunkers
   lose recall, add a targeted chunker; do not build "multiple pipelines" speculatively.
5. **PDF-layout / docling — stays demand-gated** (per the docling deferral decision). The eval harness
   is what surfaces the demand signal.
6. **Ingest enrichment (classification / entity / temporal)** — a later milestone, gated on a concrete
   filtering/routing need surfaced by real usage.

## Bottom line

We are **not behind on the hard, differentiating axes** (pre-filter, hybrid, rerank, answer quality,
tenancy) — several of these are exactly what [B] says most systems lack. Our honest gaps are **proven
scale, formal evaluation, chunking heterogeneity, and PDF-layout intelligence**. The disciplined,
parsimony-aligned move is to **build evaluation first** — it is cheap, it is our own Rule-1/Rule-7
discipline, and it turns every other "do we have a gap?" question into an evidence-backed decision
instead of a speculative build.

## Sources

- [arXiv:2506.18027 — PDF Retrieval Augmented Question Answering](https://arxiv.org/abs/2506.18027)
- [Manzke — Your RAG works on 10,000 documents, here's why it dies at 30 million](https://medium.com/@danielmanzke/your-rag-system-works-on-10-000-documents-heres-why-it-dies-at-30-million-529171cd30c0)
- [Unstract — PDF hell and practical RAG applications](https://unstract.com/blog/pdf-hell-and-practical-rag-applications/)
