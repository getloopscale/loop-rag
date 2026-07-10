# Implementation summary: graphrag-stage1 (M19)

**Verdict:** IMPLEMENTATION_COMPLETE
**Plan:** `.claude/knowledge-base/plans/graphrag-stage1-plan.md` (SHIPPABLE 92.8)
**Commits:** fe72c43 (T1.1), 47a1d41 (T1.2), 5bfc968 (T2.1), 564a2f0 (T2.2), 2200187 (T3.1), 5102f81 (T3.2+T4.1)

## What shipped

GraphRAG Stage 1 — the measurement + storage foundation that gates M20 (blueprint `graphrag-sota`, GO-STAGED). No graph retriever (that is M20); this stage produces the store, the extraction that populates it, and the stratified baseline M20 must beat. Bounded retrieval-quality only — not multi-hop orchestration.

## Tasks + wiring triad

| Task | Deliverable | Wiring (a) caller · (b) integration test · (c) observable |
|---|---|---|
| T1.1 | `graph_entities` + `graph_edges` schema + migration `0018_graph_store.sql` | (a) referenced by GraphStore · (b) schema introspection unit test · (c) migration file |
| T1.2 | `GraphStore` port + pgvector upsert (idempotent, race-safe) | (a) extract-stage · (b) real-PG isolation+idempotency+**concurrency race** test (6/6) · (c) countByWorkspace |
| T2.1 | dependency-free heuristic `GraphExtractor` | (a) extract-stage · (b) 6 unit tests (incl. negative/cap/no-self-edge) · (c) deterministic output |
| T2.2 | `extractStage` wired into `ingestImpl` (flag-gated, best-effort) | (a) ingestImpl · (b) 3 real-PG tests (flag-on populates, flag-off empty, failure non-aborting) · (c) console.warn on degrade |
| T3.1 | stratified `EvalCase.stratum` + `ConfigReport.by_stratum` | (a) evaluator · (b) 2 unit tests + existing eval suite green · (c) by_stratum report |
| T3.2 | stratified dataset + recorded per-stratum hybrid baseline | (a) runGraphragBaseline · (b) real-PG baseline test (2/2) · (c) committed baseline JSON |
| T4.1 | evidence guard + full-chain validation | (a) test · (b) evidence test (3/3) · (c) gate results |

## Key decisions (as built)

- **No Neo4j / no AGE** (ADR D1): plain pgvector tables; entity `embedding` nullable (Stage 1 stores entities cheaply, M20 populates). Undirected edges canonicalized (src ≤ dst), ON CONFLICT accumulates mention_count/weight + unions source_chunk_ids.
- **No per-chunk LLM, no new dep** (ADR D2): heuristic extractor = gap-aware capitalized-span detection (strips leading/trailing stopwords) + windowed co-occurrence. `git diff package.json` = no new dependency (guarded by T4.1).
- **Extend M2, don't replace** (ADR D3): by_stratum is optional + additive; stratum-less datasets bucket under `all` (backward-compat; existing eval suite unchanged). Baseline reuses `run-live.ts writeBaseline`.

## Gates (final)

- Unit: **940 passed** | 117 skipped (core). typecheck **0** (core + api). lint **0**.
- Integration (serial, real PG): graph-store isolation + extract-stage + baseline + eval-live + store-stage + workspace-isolation = **20/20**.
- `/code-quality`: **PASS**, `hard_caps_triggered: []`.
- Recorded baseline `eval/baselines/graphrag-stage1-baseline.json` has per-stratum recall for all 3 strata.

## Notes for reviewers / M20

- The committed baseline uses a deterministic stub embedder on a tiny 6-doc corpus (all strata recall 1.0) — reproducible without OpenAI. On a real corpus the per-stratum baseline will spread; M20 re-runs the identical harness with the graph retriever and compares.
- Test-DB provisioning caveat: `drizzle-kit push --force` drops the manually-migrated `text_search` column (not in schema.ts). Provision the test DB via migrations, or restore `text_search` after a push. The graph tables come from migration `0018`.
