---
slug: doc-formats
generated_by: roadmap-feature
new_milestone_id: M8
date: 2026-06-24
status: completed
---

# Roadmap feature grill — doc-formats (M8)

## Q1 — What & why now?

Add loaders behind the existing `Loader` port for docx, pptx, xlsx, csv, and images (OCR), so
enterprise content beyond txt/md/html/pdf can be ingested → chunked → embedded → retrieved.
**Why now:** ingestion is limited to txt/md/html/pdf; real enterprise content is heavily Office +
scans — a direct adoption blocker. `Loader` interface already exists (additive adapters). Surfaced
by the RAG gap analysis (2026-06-24, Tier 2).

## Q2 — Dependencies

Builds on the existing ingest path (most recent `[x]` = M6). Independent of M7. Related backlog:
`r4-api-elements-pdf-bbox-ingest-unpdf-worker` (PDF bbox in ingest) may be revisited here.

## Q3 — Definition of Done

See ROADMAP.md § M8 (5 bullets): docx/pptx/xlsx/csv loaders via mature libs (Rule 9); image/OCR
loader (best-effort); each format e2e through chunk/embed/retrieve + table extraction; content-type
routing with typed 4xx for unknown; integration tests per format + `/deps-audit` PASS + `pnpm -r`
green + CHANGELOG + `/review` READY_TO_MERGE.

## Q4 — Top 2 NEW risks

1. OCR adds a heavy dep (Tesseract/model) + latency/quality variance → isolate behind the Loader
   port, async ingest on the existing pg-boss worker, document OCR as best-effort.
2. Format-parsing libs pull deep transitive trees (CVE surface) → `/deps-audit` + pinned +
   maintained parsers, never hand-roll (Rule 9).

## Decisions captured

- Format scope: **docx + pptx + xlsx + csv + images/OCR** (max coverage; user choice 2026-06-24).
- No out-of-scope overlap.
