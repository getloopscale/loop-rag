# Docling vs theo-rag — preparedness analysis (2026-07-10)

**Question asked:** docling solves several document problems — is theo-rag prepared for those problems?

**Source:** https://github.com/docling-project/docling (IBM, MIT), README + Docling Technical
Report (`arXiv:2408.09869`), Pipeline Options docs, 2026 OCR comparisons.

## TL;DR verdict

- **On document-understanding DEPTH: theo-rag is NOT prepared to match docling.** Docling is a
  SOTA, ML-driven document-AI toolkit (layout model + TableFormer + OCR ensemble + VLM). theo-rag's
  M0–M4 ingestion is a lightweight, deterministic, zero-ML extractor. Docling wins decisively on
  the HARD problems: PDF table structure, layout/reading order, scanned PDFs, formulas, code,
  charts.
- **On ARCHITECTURE to ADOPT docling: theo-rag IS prepared.** The M4 `ingest_mode` (fast/hi_res)
  tier + the DIP loader seam (`MIME_TO_LOADER` + the worker replay path) is the EXACT plug point
  where a docling-class extractor slots in as the heavy `hi_res` backend — without a rewrite.
- **They are different LAYERS, not direct competitors.** Docling = document-parsing library
  (upstream). theo-rag = RAG primitive (ingest → retrieve → answer with Self-RAG/CRAG + edge
  multi-tenancy). Our own reference `llama-index` even ships a `node-parser-docling` — docling is
  designed to be *consumed by* RAG stacks like ours. **The strategic move is to CONSUME docling for
  hi_res, not to reinvent TableFormer in TypeScript (Rule 9).**

## What docling solves (the problems)

| Capability | Docling | How |
|---|---|---|
| PDF layout + reading order | ✅ | RT-DETR layout model trained on DocLayNet (bounding-box + class per page element) |
| **PDF table structure** | ✅ **(headline)** | **TableFormer** ML model — partial/no borders, empty cells, cell spans, header hierarchy, inconsistent alignment; FAST/ACCURATE modes; matches back to PDF cells (language-agnostic) |
| Scanned-PDF / image OCR | ✅ | OCR ensemble: EasyOCR (default), Tesseract, RapidOCR, macOS Vision, KServe/Triton |
| Formulas, code, charts | ✅ | formula recognition, code detection, chart comprehension (bar/pie/line → tables) |
| Image classification | ✅ | figure/image classification |
| VLM understanding | ✅ | GraniteDocling 258M VLM |
| Audio (ASR) | ✅ (local) | local ASR for WAV/MP3/WebVTT |
| Formats | PDF, DOCX, PPTX, XLSX, HTML, EPUB, LaTeX, ODF, XBRL, email, images, audio | — |
| Output | Markdown, HTML, lossless JSON (DoclingDocument), DocTags, WebVTT | unified `DoclingDocument` |
| Deployment | local (CPU/GPU), CLI, Python lib, **docling-serve REST API**, MCP server | — |
| Cost | ~481 ms/page (L4 GPU), ~3.1 s/page (x86 CPU); OCR is the dominant cost (~13 s/page CPU) | ML models, GPU-friendly |
| Stack / license | Python 3.10+, Pydantic v2, MIT | — |

## theo-rag today (M0–M4, verified file:line)

| Capability | theo-rag state | Evidence |
|---|---|---|
| PDF text | pdfjs text-per-page (`unpdf.extractText`) — **no layout model, pdfjs reading order** | `packages/core/src/domain/loaders/unpdf-loader.ts:60` |
| **PDF tables** | **DEFERRED entirely** (ADR D5) — no PDF table extraction at all | hi-res-extraction blueprint § D5 |
| PDF embedded images | operator-list → raw pixels → stdlib BMP → OCR | `pdf-images.ts` |
| Office tables (docx/pptx/xlsx) | **deterministic** OOXML AST walk (`table`/`row`/`cell`) → markdown grid + row/col meta | `office-loader.ts`, `office-table.ts` |
| OCR | **tesseract.js only** (single engine) | `ocr-loader.ts:24` |
| Complex tables (merged cells, no borders) | **flattened** — rectangular markdown grid only | `office-table.ts` (padded grid) |
| Formulas / code / charts / image classification | **none** | grep: only an "OCR-only, no vision-captioning" note (`video-loader.ts:11`) |
| VLM | **none** | — |
| Audio | OpenAI Whisper (**cloud, BYOK** — not local ASR) | `transcription/` (M1) |
| Video | ffmpeg frames + Whisper | `video-loader.ts` (M2) |
| Tiers | `fast` (text-only) / `hi_res` (M3 tables+images) routing | `documents.ts` `resolveIngestMode` (M4) |
| Stack | TypeScript/Node, zero-ML, deterministic | — |
| Beyond parsing | retrieve + Self-RAG/CRAG answer quality + edge Model-B tenancy (CWE-441) | (docling has none of this) |

## Gap matrix — are we prepared?

| Problem docling solves | theo-rag prepared? | Assessment |
|---|---|---|
| **PDF table structure** | ❌ **NO** | Our biggest gap. We *deferred* PDF tables (D5); docling's TableFormer is its headline strength. A table-heavy financial PDF — a case our own ROADMAP-v2 vision names — we do NOT extract as tables today. |
| PDF layout / reading order | ❌ NO | We use pdfjs glyph order → wrong for multi-column / complex layouts. Docling has a DL layout model. |
| Scanned-PDF OCR pipeline | ⚠️ PARTIAL | We OCR *embedded images*, not a full scanned-page pipeline; single engine (tesseract.js), no EasyOCR/RapidOCR quality tier. |
| Complex tables (spans, no borders) | ❌ NO | We flatten to a rectangular grid; merged cells / heading hierarchy lost. |
| Formulas / code / charts | ❌ NO | None. |
| VLM-based understanding | ❌ NO | None (deliberate — YAGNI to date). |
| Local ASR (air-gapped audio) | ⚠️ PARTIAL | We use cloud Whisper (BYOK); no local ASR for air-gapped tenants. |
| **Well-formed OOXML tables** | ✅ **YES / arguably ahead** | Our AST-based office tables are deterministic + zero-ML — for well-formed docx/pptx/xlsx this is MORE reliable and far cheaper than running TableFormer on a rendered image. |
| Multi-tenant RAG + answer quality | ✅ **N/A to docling** | docling is a parser; it has no retrieval, no Self-RAG/CRAG, no edge tenancy. Different layer. |

## Why this is a positioning question, not just a feature gap

Docling is **upstream of RAG** — a parser that emits `DoclingDocument` (markdown/JSON) for a RAG
stack to chunk + embed. Our own reference `llama-index` ships `llama-index-node-parser-docling`
(confirmed in `references/llama-index/CHANGELOG.md`). So docling is not a competitor to theo-rag's
RAG+tenancy layer — it's a candidate **extraction backend** for it.

The cost model matches the tier we already shipped: docling is heavy (ML models, ~3 s/page CPU,
GPU-friendly, OCR dominates). That is precisely what `ingest_mode=hi_res` is *for* — the opt-in,
slower/costlier/better path. **M4 built the seam; docling is the natural thing to plug into it.**

## Recommendations (prioritized)

1. **Adopt, don't reinvent (Rule 9).** Do NOT build a TableFormer/layout model in TypeScript. Wire
   **docling-serve** (its REST API) OR a Python sidecar as an OPTIONAL `hi_res` extraction backend
   behind the existing loader seam. `hi_res` already means "heavier, better" — a docling backend is
   the honest way to deliver PDF tables + layout + formulas without a TS ML stack.
   - Plug point: `packages/api/src/server/ingest/file-to-text.ts` (`MIME_TO_LOADER` / `fileToChunks`)
     → a `createDoclingLoader()` that calls docling-serve and maps `DoclingDocument` → our
     `LoadedChunk[]` (text/table/image with `content_type`). The M3 replay-loader path already
     carries structured chunks to the worker.
2. **Close the PDF-tables gap first** (highest-value): it's the one ROADMAP-v2 explicitly deferred
   (D5) and the one docling most obviously beats us on. A docling-serve `hi_res` PDF path delivers
   it without the geometry heuristic we rejected in M3.
3. **Keep the deterministic OOXML path as the `fast`/default** — for well-formed office docs it's
   cheaper and more reliable than ML; only route to docling for PDF hi_res + scanned + complex
   tables. This preserves our zero-ML default and our latency story.
4. **Preserve our moat** — retrieval + Self-RAG/CRAG + edge Model-B tenancy. Docling has none of
   this; it makes theo-rag a *better* consumer of docling, not a competitor.
5. **Air-gapped ASR** — if air-gapped tenants matter, docling's local ASR (or a local Whisper) is a
   separate, smaller gap to weigh vs the cloud-Whisper default.

## Honest bottom line

- **Are we prepared to MATCH docling's parsing depth today?** No — we deferred PDF tables, have no
  layout/formula/VLM models, single OCR engine. On raw document-understanding we are a lightweight
  extractor and docling is SOTA.
- **Are we prepared to ADOPT docling and turn its strengths into ours?** Yes — the M4 tier + loader
  seam is exactly the integration point, and our RAG+tenancy layer is the value docling lacks.
- **The right response is a discovery/plan cycle to wire docling-serve as an optional `hi_res`
  backend** — not a scramble to reimplement TableFormer in TypeScript.

## Sources

- [docling — GitHub](https://github.com/docling-project/docling)
- [Docling Technical Report — arXiv:2408.09869](https://arxiv.org/html/2408.09869v4)
- [Docling — Pipeline options (TableFormer FAST/ACCURATE, OCR engines)](https://docling-project.github.io/docling/reference/pipeline_options/)
- [Docling — Model Catalog](https://docling-project.github.io/docling/usage/model_catalog/)
- [Best Open Source OCR Tools 2026 (TableFormer table preservation)](https://imagetotable.ai/blog/best-open-source-ocr-tools-2026)
