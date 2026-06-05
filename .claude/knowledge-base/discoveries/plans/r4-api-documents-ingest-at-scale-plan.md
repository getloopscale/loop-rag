# Discovery Plan: r4-api-documents-ingest-at-scale

**Version:** 1.2
**Slug:** `r4-api-documents-ingest-at-scale`

> **v1.1 (2026-06-05)** — Post-clone path verification corrected 3 fabricated citations from v1.0: (a) r2r ingestion lives at `py/core/providers/ingestion/r2r/` (provider-shape) NOT `py/core/main/services/ingestion/service.py` (services-shape — R2R refactored); (b) pg-boss source files are `.ts` NOT `.js` (project ported to TypeScript); (c) BullMQ has NO dedicated `src/classes/rate-limiter.ts` — rate-limit logic is inline in `worker.ts` + `queue.ts` + `scripts.ts` plus canonical docs at `docs/gitbook/guide/rate-limiting.md`. All 13 paths now verified to resolve post `--depth=1` clone. Prerequisites operator-step (6 clones + allowlist seed) COMPLETED 2026-06-05.
>
> **v1.2 (2026-06-05)** — Absorbed 2 MUST FIX from `/discover-edge-cases` review at `.claude/knowledge-base/reviews/r4-api-documents-ingest-at-scale-edge-cases-2026-06-05.md`: **EC-1** llama-index clone documented as **828MB unavoidable with checkout** (initial v1.2 attempt with `--filter=blob:none` did NOT reduce on-disk because `git clone` checks out blobs immediately; real reduction requires `--no-checkout` + sparse-checkout which adds operational friction). Honest disposition: keep `--depth=1` plain; document 828MB as Accepted Risk for disk-constrained operators; sparse-checkout instruction available below as opt-in. **EC-2** `osv.dev` added to allowlist (cleaner CVE JSON API; supplements GitHub Advisories HTML). Plus 5 SHOULD TEST items added to `## Halt-loop checkpoints` + 5 DOCUMENT items surfaced as caveats the blueprint executor MUST emit per RQ.
**Owner:** paulohenriquevn
**Date:** 2026-06-05
**Cycle:** [`cycle-discover`](../../../rules/cycle-discover.md) Phase 1
**Downstream gate:** `/discover-plan-confidence` (this plan) → `/discover-execute` → `/discover-confidence` (blueprint)
**Triggered by:** `/grill-me r4-api-documents` halted at Q2 with verdict NEEDS_DISCOVERY ([grill log](../../grills/r4-api-documents-grill.md)). User flagged thousands-of-users scale + asked "temos referências para entender como implementam?" Answer: zero local refs + zero blueprints on RAG ingest-at-scale.

## Context

R4.1.3 (Documents endpoints) is the next slice per `packages/api/ROADMAP.md` post-R4.1.2 close-out. The slice introduces:

- POST `/v1/documents/raw` + POST `/v1/documents/url` consuming `@usetheo/rag`'s `pipeline.ingest(input): Promise<IngestResult>` (single awaitable: parse → chunk → embed → insert)
- GET `/v1/documents/{id}` with 4-state `status` polling (`pending | processing | ready | failed`)
- PATCH (raw / url / metadata) + DELETE cascade chunks+embeddings (schema R0.2 already has FK ON DELETE CASCADE)
- First slice with real OpenAI cost ($embedding calls per chunk × N docs/day)

At thousands-of-users scale the design space materially changes:

| Concern | Why scale matters |
|---|---|
| Throughput | 10k users × 50 docs/day = ~60 jobs/s sustained. pg-boss ~100/s/worker → multi-worker mandatory. |
| OpenAI rate limits | tier 1 = 500 RPM embedding; without token-bucket backpressure → 429 storms. |
| Multi-tenancy isolation | collection_id = tenant boundary; need per-collection quotas + fair-share scheduling. |
| Idempotency | same `external_id` re-POST: upsert vs noop vs 409? Reference precedent uncertain. |
| Partial failure recovery | parse OK + embed fails halfway → rollback strategy + DLQ pattern. |
| Observability per-document | cost tracking, token counters, latency, error classification. |

`/grill-me` Q1+Q2 recommended pg-boss + separate worker process. Those are educated guesses — NOT 95%-confident calls per Unbreakable Rule 1. This discovery plan exists to ground the architecture decisions in real prior art before locking via `/to-plan`.

## Inventory (what is already known)

- **CLAUDE.md § Projetos Recomendados** cites r2r and AnythingLLM conceptually but they are NOT cloned local. The lib's R1.4.x.2 + R1.5.x plans reference r2r as "service+workflow split rejected per KISS + Rule 11" — that's a single pre-emptive rejection, not a documented analysis.
- **packages/rag/src/pipeline/{types,ingest,index}.ts** — `pipeline.ingest(input): Promise<IngestResult>` signature; transaction wrap pattern; `IngestInput.collection_id` REQUIRED per F-arch-2 (R1.5.x).
- **packages/rag/src/core/document/{document,create-document-params,document-status,mode}.ts** — Zod contract surface: `DocumentSchema`, `DocumentStatus` 4-state enum, `CreateDocumentRawParams` + `CreateDocumentFromUrlParams`, `Mode` schema (fast/hi_res/agentic_ocr; lib only implements `fast` per EC-23).
- **packages/rag/src/vectorstore/schema.ts** — `documents` table with `status text notNull`, `current_step text`, `errors text[] notNull default ARRAY[]::text[]`, FK ON DELETE CASCADE to chunks/embeddings.
- **packages/rag/src/core/webhook/event-type.ts** — schema already defines `document.created | document.status_changed | document.deleted` events; webhook DELIVERY is R4.1.6 (separate slice).
- **`.claude/rules/architecture.md` § DIP** — pool injection at composition root; lib stays stateless.
- **`.claude/rules/testing.md` § 2** — unit / integration / E2E pyramid + flake intolerance.
- **`.claude/rules/cycle-dogfood-run.md`** — anchor scenario evolves per slice; s002 will land for documents.

What is NOT documented:
- Async ingest architecture pattern (in-process bg / process pool / managed service / hybrid)
- Backpressure choreography with OpenAI rate limits
- Multi-tenancy quota enforcement
- Idempotency + dedupe semantics
- Partial failure rollback boundary
- Dead-letter + retry policy
- Worker observability stack

## Objective

> "Produce a technical blueprint at `.claude/knowledge-base/discoveries/blueprints/r4-api-documents-ingest-at-scale-blueprint.md` that, for each of the 7 research questions below, cites ≥ 2 independent references with file:line OR URL evidence + emits a `Recommended pattern` per question that a `/to-plan` invocation can lock as ADR. Measured by `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS + 100% coverage matrix + zero fabricated citations."

## In-scope / Out-of-scope (per reference project)

### Reference projects to investigate

All MUST be cloned under `.claude/knowledge-base/references/{slug}/` before `/discover-execute` runs (see ADR D1 prerequisites).

| Project | Source | Why | In-scope subdirs | Out-of-scope |
|---|---|---|---|---|
| **r2r** | https://github.com/SciPhi-AI/R2R | Production RAG framework; widely-cited pipeline architecture; Python ref for service+workflow split | `py/core/main/orchestration/`, `py/core/providers/ingestion/`, `py/core/providers/orchestration/`, `py/core/providers/embeddings/` (verified post-clone — note: R2R uses provider-shape, not services/ingestion/service.py shape) | UI/frontend, marketing docs, examples/ except 1 minimal |
| **AnythingLLM** | https://github.com/Mintplex-Labs/anything-llm | Production multi-tenant RAG OSS; Node-stack closer to ours; document upload + worker | `server/utils/files/`, `server/utils/EmbeddingEngines/`, `server/jobs/`, `collector/` | electron desktop app, `frontend/`, docker variants beyond core |
| **pg-boss** | https://github.com/timgit/pg-boss | Q1+Q2 candidate worker queue; need to verify FAANG-grade fit at 60 jobs/s sustained | `src/manager.ts`, `src/boss.ts`, `src/contractor.ts`, `src/migrationStore.ts`, `test/` (verified .ts not .js post-clone) | docs site, examples, plugins |
| **BullMQ** | https://github.com/taskforcesh/bullmq | Redis-backed alternative; compare to pg-boss on backpressure + rate-limit primitives | `src/classes/queue.ts`, `src/classes/worker.ts`, `src/classes/scripts.ts` (rate-limit inline in worker+scripts; no dedicated rate-limiter.ts file — verified post-clone), `tests/rate_limiter.test.ts`, `docs/gitbook/guide/rate-limiting.md` | UI dashboard, browser tests |
| **inngest-js** | https://github.com/inngest/inngest-js | Managed-service alternative; compare ops/SaaS lock-in trade-off | `packages/inngest/src/components/InngestFunction.ts`, `packages/inngest/src/components/RetryAfterError.ts`, examples relevant to RAG | landing-page, SDK-bridges-non-Node |
| **llama_index** | https://github.com/run-llama/llama_index | Python ref but `IngestionPipeline` pattern transferable | `llama-index-core/llama_index/core/ingestion/pipeline.py`, `llama-index-core/llama_index/core/ingestion/cache.py`, integration tests in `tests/ingestion/` | LLM provider integrations, demo apps |

### Web docs (require allowlist entries; see ADR D2)

- https://platform.openai.com/docs/api-reference/vector-stores (async upload + processing polling pattern in managed service)
- https://platform.openai.com/docs/api-reference/embeddings (rate limits + batch endpoints)
- https://docs.cohere.com/reference/embed-jobs (batch embedding pattern at scale)
- https://docs.pinecone.io/guides/data/upsert-data (managed async ingest pattern)
- https://github.com/timgit/pg-boss/blob/master/docs/readme.md (pg-boss canonical docs)
- https://docs.bullmq.io/ (BullMQ canonical docs)
- https://www.inngest.com/docs (Inngest canonical docs)

### Out-of-scope (explicit)

- Migration scripts for any reference project (we're learning patterns, not migrating)
- Frontend / UI / web dashboards in any reference project
- Build tooling beyond test runners (no need to study webpack configs)
- Performance benchmarks beyond what authors document (we'll measure ours via dogfood scenario)
- Auth / OAuth flows in references (R4.1.x-auth-baseline is separate slice)
- LLM provider integrations not relevant to embedding (chat completion, fine-tuning, etc)

## ADRs

### D1 — References MUST be cloned under `.claude/knowledge-base/references/` before `/discover-execute` runs

**Decision:** Six git clones land under `.claude/knowledge-base/references/{slug}/`:

```bash
mkdir -p .claude/knowledge-base/references && cd .claude/knowledge-base/references
git clone --depth=1 https://github.com/SciPhi-AI/R2R r2r
git clone --depth=1 https://github.com/Mintplex-Labs/anything-llm anythingllm
git clone --depth=1 https://github.com/timgit/pg-boss pg-boss
git clone --depth=1 https://github.com/taskforcesh/bullmq bullmq
git clone --depth=1 https://github.com/inngest/inngest-js inngest-js
git clone --depth=1 https://github.com/run-llama/llama_index llama-index   # 828MB on-disk
```

**Rationale:** Per `cycle-discover.md`, `/discover-execute` reads exclusively from `.claude/knowledge-base/references/` (enforced by `hooks/boundary-check.sh`). Without clones, the execute phase falls back to WebFetch only — slower, less reproducible, and limited by URL allowlist coverage. `--depth=1` keeps history shallow but llama-index's monorepo packs core + integrations + docs into the working tree (~828MB unavoidable with default checkout). EC-1 v1.2 attempted `--filter=blob:none` to reduce size — verified empirically this does NOT help with default checkout (blobs are fetched immediately to populate working tree). Disk-constrained operators may use the opt-in `sparse-checkout` sequence in the Prerequisites checklist below (reduces llama-index to <100MB by restricting checkout to `llama-index-core/llama_index/core/ingestion/` only). Operator runs the clones; this discovery plan declares them as prerequisite.

**Alternatives considered:**
- (a) WebFetch-only via GitHub blob URLs — rejected: GitHub UI HTML is parser-unfriendly; ast-grep/grep work on local files only; reproducibility suffers.
- (b) Sparse-checkout only the in-scope subdirs — rejected: marginal disk savings (most refs are <100MB total); sparse-checkout adds operational friction without clear payoff.
- (c) Submodules instead of clones — rejected: submodules pollute git history of this repo; we want refs to be operator-managed snapshots, not vendored.

**Consequences:** Operator runs ~6 git commands (~5min total) before `/discover-execute`. `/discover-execute` halt-loop fails-fast if any expected path doesn't resolve. `.claude/knowledge-base/references/` already in `.gitignore` (per cycle-discover.md convention; verify in T0 below).

### D2 — Web allowlist MUST be seeded BEFORE `/discover-execute` runs

**Decision:** `.claude/rules/discover-web-allowlist.txt` gains these domain entries:

```
github.com
raw.githubusercontent.com
platform.openai.com
docs.cohere.com
docs.pinecone.io
www.inngest.com
docs.bullmq.io
osv.dev                # EC-2 absorbed: cleaner CVE JSON API; supplements GitHub Advisories HTML for RQ6
```

**Rationale:** Web docs complement local clones (managed-service pattern docs aren't on disk). Allowlist scope intentionally narrow per `cycle-discover.md`. Operator adds entries before `/discover-execute`; the skill fails-fast if a fetched URL's domain isn't allowlisted.

**Alternatives considered:**
- (a) Skip web docs entirely; rely on clones only — rejected: managed-service patterns (OpenAI Vector Stores, Cohere Embed Jobs, Pinecone) aren't open-source; their docs are the only authoritative source.
- (b) Wildcard `*.github.com` — rejected: allowlist is explicit by design (narrow attack surface, prevent random-blog citations).

**Consequences:** Operator edits 1 file (1 line per domain). Web citations get URL evidence with retrieval timestamp.

### D3 — Investigation depth: 4h per major ref (r2r, AnythingLLM, llama_index); 2h per minor (pg-boss, BullMQ, inngest-js); 1h for web docs

**Decision:** Per-project time budget enforced by halt-loop checkpoint:

| Project | Budget | Rationale |
|---|---|---|
| r2r | 4h | Large Python codebase; service+workflow split most-cited; backpressure pattern unknown |
| AnythingLLM | 4h | Production multi-tenant; Node closer to our stack; idempotency pattern of interest |
| llama_index | 4h | IngestionPipeline + cache pattern; transferable but Python idioms add parse cost |
| pg-boss | 2h | Smaller codebase; need queue depth + rate-limit primitives |
| BullMQ | 2h | Comparable size; rate-limiter is the key file |
| inngest-js | 2h | SDK-focused; ergonomics of managed-service approach |
| Web docs (5 URLs) | 1h | Read managed-service async-upload + rate-limit docs |
| **Total** | **23h** | Realistic; `/discover-execute` halt-loop budget MUST honor this |

**Rationale:** Time-boxing prevents rabbit-hole drift. The execute phase halt-loop pauses + asks operator if a project exceeds its budget without producing answer-evidence.

**Alternatives considered:** Smaller total (~10h) would force corner-cutting on r2r/AnythingLLM where the most insight lives.

### D4 — Phase D skipped per cycle-discover.md? NO — this IS phase D for R4.1.3

This discovery plan IS the discovery phase for R4.1.3. The trigger came from `/grill-me` escalation, not from a pre-plan instinct to skip. ADR D-skip-discovery does NOT apply here. Recording explicitly to forestall confusion.

## Research Questions

Total: 6 questions across 4 corners. Per-corner cap (max 3) respected post v1.2 consolidation: RQ1+RQ4 merged into Q1 (architecture + partial-failure are jointly load-bearing for worker contract design).

| # | Question | Corner | Source path(s) | Fase A (ast-grep map) | Fase B (deep — Read) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does **r2r** structure async ingest (HTTP ↔ workflow) AND how does **llama_index** `IngestionPipeline` handle partial failure (parse OK + embed fails midway)? Joint analysis: architecture shape + resilience pattern of two reference impls. | techniques | `.claude/knowledge-base/references/r2r/py/core/main/orchestration/`, `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/r2r/`, `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py`, `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/cache.py` | `ast-grep run --pattern 'async def ingest($$$)' --lang python .claude/knowledge-base/references/r2r/py/core/` to enumerate r2r entry points + `ast-grep run --pattern 'class IngestionPipeline($$$)' --lang python .claude/knowledge-base/references/llama-index/` for llama_index class shape | Read r2r orchestration directory (after CKPT-1 file-selection criterion); read llama_index pipeline.py + cache.py end-to-end; grep `workflow\|Workflow` in r2r orchestration; grep `rollback\|partial\|recover` in llama_index ingestion | Diagram of r2r ingest flow (HTTP → workflow → status transitions) + state-machine table for llama_index partial failure (per-stage checkpoint → resumability). CAV-1 + CAV-3 normalization sub-section. |
| Q2 | How does **AnythingLLM** enforce multi-tenancy quotas AND idempotency for document upload? Two sub-concerns mandatory per CKPT-2. | techniques | `.claude/knowledge-base/references/anythingllm/server/utils/files/`, `.claude/knowledge-base/references/anythingllm/server/utils/EmbeddingEngines/`, `.claude/knowledge-base/references/anythingllm/server/` (broader for tenant/duplicate grep) | `ast-grep run --pattern 'workspaceId' --lang javascript .claude/knowledge-base/references/anythingllm/server/` to map tenant boundary call sites | Read server/utils/files/ end-to-end; grep `tenant\|quota\|workspaceId` for tenant boundary enforcement; grep `duplicate\|idempotent\|external_id\|sha` for dedupe semantics | Blueprint section with TWO sub-headings (Multi-tenancy + Idempotency), each ≥1 file:line citation. CAV-2 transferability sub-section per finding (high/medium/low). |
| Q3 | How do **pg-boss**, **BullMQ**, **Inngest** implement backpressure / rate-limit for downstream API calls (OpenAI-like quotas)? CKPT-3 relaxes convergence assumption. | techniques | `.claude/knowledge-base/references/pg-boss/src/manager.ts`, `.claude/knowledge-base/references/pg-boss/src/boss.ts`, `.claude/knowledge-base/references/bullmq/src/classes/queue.ts`, `.claude/knowledge-base/references/bullmq/src/classes/worker.ts`, `.claude/knowledge-base/references/bullmq/src/classes/scripts.ts`, `.claude/knowledge-base/references/bullmq/docs/gitbook/guide/rate-limiting.md`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts` | `ast-grep run --pattern 'rateLimit' --lang typescript .claude/knowledge-base/references/bullmq/src/classes/` to find rate-limit call sites + same in inngest-js | Read pg-boss manager.ts + boss.ts (concurrency control); read BullMQ rate-limit doc; read InngestFunction.ts. CKPT-4: if SDK doesn't expose pattern, WebFetch `www.inngest.com/docs/functions/concurrency` + `/throttling` | Side-by-side table comparing primitive shape per lib (concurrency-cap / token-bucket / cloud-throttled / none-native). Cell `not native — must layer externally` acceptable. Backoff on 429 + per-tenant isolation columns. |
| Q4 | How do **r2r** + **AnythingLLM** test the async ingest end-to-end (real DB, real or stubbed embeddings)? CKPT-5 mandates conftest/docker-compose.test.yml capture. | tests | `.claude/knowledge-base/references/r2r/` (find test_ingestion / integration patterns), `.claude/knowledge-base/references/anythingllm/server/` (find *.test.js path *files*) | `ast-grep run --pattern 'test_$_($$$)' --lang python .claude/knowledge-base/references/r2r/` + `find .claude/knowledge-base/references/r2r -name 'test_ingestion*' -o -name '*integration*'` + `find .claude/knowledge-base/references/anythingllm/server -name '*.test.js' -path '*files*'` | Read top-3 matching test files per project. Per CKPT-5: also read pytest `conftest.py` (r2r) + `docker-compose.test.yml` if exists. Capture services boot + embedding mocking + async assertion + wall-clock cost | Test-harness comparison: docker-compose vs in-process vs testcontainer; embedding mock pattern (real OpenAI vs stub provider); async assertion (poll vs await-helper vs deterministic fixture); flake-mitigation strategies |
| Q5 | Which queue+rate-limit deps + versions do r2r/AnythingLLM/pg-boss/BullMQ pull in, and what are their CVE histories? CAV-4: osv.dev primary, GitHub Advisories confirmation. | deps | `.claude/knowledge-base/references/r2r/py/pyproject.toml`, `.claude/knowledge-base/references/anythingllm/server/package.json`, `.claude/knowledge-base/references/pg-boss/package.json`, `.claude/knowledge-base/references/bullmq/package.json` | SKIP (D3 — text-shape: manifest files small enough for direct Read) | Read 4 manifest files; cross-reference queue lib (BullMQ? Celery? pg-boss?) used by each consumer. WebFetch `osv.dev/list?q={lib}` for each of pg-boss + bullmq + inngest (JSON-friendly); WebFetch `github.com/advisories?query={lib}` as HTML confirmation | Table per lib: queue choice / version pin / known CVEs (osv.dev + GitHub Advisories cross-check) / maintenance signal (last commit date, monthly download count) |
| Q6 | What's the local-dev + CI shape for async ingest in **AnythingLLM** (Node stack closest to ours)? | tools | `.claude/knowledge-base/references/anythingllm/docker/docker-compose.yml` (if exists), `.claude/knowledge-base/references/anythingllm/.github/workflows/`, `.claude/knowledge-base/references/anythingllm/` (find Dockerfile*) | `find .claude/knowledge-base/references/anythingllm -name 'docker-compose*.yml' -o -name 'Dockerfile*'` | Read docker-compose.yml + each Dockerfile + workflow YAML files. Capture services running (DB + worker + API?); CI test job exercising async ingest; graceful drain pattern for worker process | Diagram of services + 3-step dev bootstrap + CI test job summary + graceful-drain pattern with file:line per claim |

## Coverage Matrix

100% mandatory; every Q → ≥ 1 corner.

| Corner | Questions | Status |
|---|---|---|
| Techniques | Q1, Q2, Q3 | Covered (3/3 max) |
| Integration tests | Q4 | Covered (1/3, satisfies min 1) |
| Dependencies | Q5 | Covered (1/3, satisfies min 1) |
| Tools | Q6 | Covered (1/3, satisfies min 1) |

**Coverage: 4/4 corners covered (100%)**

Question budget: 6 total questions (within 5-10 range). Per-corner respected: min 1, max 3. ✓

Time budget mapping per question (within D3 23h total):

| # | Time allocation | Within project budget |
|---|---|---|
| Q1 | 6h (r2r 4h + llama_index 2h spent on cache+pipeline only) | r2r 4h ✓, llama_index 4h ✓ |
| Q2 | 4h (AnythingLLM only) | AnythingLLM 4h ✓ |
| Q3 | 4h (pg-boss 2h + BullMQ 2h + inngest within 2h) | pg-boss 2h ✓, BullMQ 2h ✓ |
| Q4 | 2h (split r2r + AnythingLLM tests) | within above |
| Q5 | 2h (4 manifests + 4 osv.dev queries + 4 GitHub advisories) | dedicated 2h |
| Q6 | 2h (AnythingLLM docker-compose + workflows + Dockerfiles) | within AnythingLLM budget |
| **Total** | **20h** (within 23h D3 budget) |

## Halt-loop checkpoints (for `/discover-execute`)

Each sub-task transitions through these states:

| State | Predicate |
|---|---|
| `pending` | Sub-task not started |
| `in_progress` | Reading / fetching evidence |
| `evidence_collected` | ≥ 2 independent references cited (file:line OR URL) |
| `pattern_extracted` | Recommended pattern written for the RQ |
| `done` | Sub-task summary committed to blueprint with cross-references |

Halt-loop pauses + asks operator if:
- Sub-task exceeds its time budget without reaching `evidence_collected`
- A reference path doesn't resolve (clone missing OR subdir not in scope)
- A fetched URL's domain isn't allowlisted

### EC-absorbed SHOULD TEST checkpoints (v1.2)

5 additional checkpoints from `/discover-edge-cases` review:

| Checkpoint | RQ | Trigger |
|---|---|---|
| **CKPT-1 (EC-3)** Before iterating into individual r2r orchestration files | RQ1 | Run `ls .claude/knowledge-base/references/r2r/py/core/main/orchestration/` + select top-3 by import-frequency OR file size; log selection criterion in iteration record |
| **CKPT-2 (EC-4)** Before marking RQ2 done | RQ2 | Blueprint section must have TWO sub-headings (Multi-tenancy + Idempotency) each with ≥1 file:line citation; if only one, RQ2 stays in_progress |
| **CKPT-3 (EC-5)** RQ3 expected-answer table | RQ3 | Table headers: "primitive shape per lib" (concurrency-cap / token-bucket / cloud-throttled / none-native) — NOT assume convergence. Cell `not native — must layer externally` is acceptable |
| **CKPT-4 (EC-6)** Inngest backpressure fallback | RQ3 | If `Read inngest-js/packages/inngest/src/components/InngestFunction.ts` doesn't surface backpressure pattern, fall back to `WebFetch www.inngest.com/docs/functions/concurrency` + `/throttling` |
| **CKPT-5 (EC-7)** r2r/AnythingLLM test orchestration cost | RQ5 | After reading top-3 test files per project, ALSO read `conftest.py` (r2r) + `docker-compose.test.yml` (if exists); capture services boot + embeddings stub strategy + wall-clock cost |

### EC-absorbed DOCUMENT caveats (v1.2) — blueprint executor MUST emit per RQ

5 caveats to surface as "Transferability" sub-section in blueprint answers:

| Caveat | RQ | Note |
|---|---|---|
| **CAV-1 (EC-8)** | RQ1 | r2r may use Hatchet managed workflow service — normalize answer to "without managed workflow service" for our Node+Postgres stack |
| **CAV-2 (EC-9)** | RQ2 | AnythingLLM tenancy is workspace-level (single-team), NOT collection-level (multi-customer SaaS) like ours — emit transferability score per finding (high/medium/low) |
| **CAV-3 (EC-10)** | RQ4 | llama_index is library-style in-process iterator NOT distributed worker — emit normalization step ("how would this look in a worker context?") |
| **CAV-4 (EC-11)** | RQ6 | osv.dev is PRIMARY source for CVE; GitHub Advisories HTML scraping is CONFIRMATION only (HTML parse fragile) |
| **CAV-5 (EC-12)** | All | `--depth=1` clones are floating-HEAD snapshots; if maintainer pushes refactor between v1.2 and execute, paths may go stale — halt-loop verifies each Read pre-execution |

## Acceptance Criteria

- [ ] All 7 RQs answered with ≥ 2 independent references (file:line or URL) per RQ
- [ ] Recommended pattern emitted for each RQ
- [ ] Blueprint at `.claude/knowledge-base/discoveries/blueprints/r4-api-documents-ingest-at-scale-blueprint.md` covers the 4 coverage corners
- [ ] Zero fabricated citations (every cited path resolves via `Path.exists()`)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Comparison table covering pg-boss vs BullMQ vs Inngest vs r2r-orchestration emitted
- [ ] ADR drafts for `/to-plan` to lock: (a) worker pattern; (b) backpressure primitive; (c) multi-tenancy enforcement; (d) idempotency semantics; (e) partial-failure recovery
- [ ] Prerequisites verified: refs cloned + allowlist seeded BEFORE `/discover-execute` starts

## Global Definition of Done

- [ ] Coverage Matrix 100% (this file)
- [ ] `/discover-plan-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS for THIS plan (M2 deterministic score)
- [ ] `/discover-edge-cases` runs and any MUST FIX absorbed
- [ ] `/discover-execute` produces blueprint
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS for the blueprint
- [ ] Re-invoke `/grill-me r4-api-documents` with blueprint in hand to resolve remaining 11+ decision-tree branches (per grill log)
- [ ] Then `/to-plan r4-api-documents` reads grill output + blueprint

## Prerequisites checklist (operator-driven; MUST complete before `/discover-execute`)

```bash
# 1. Verify references dir is gitignored (avoid bloating this repo)
grep -E '\.claude/knowledge-base/references' .gitignore || echo "MUST ADD: .claude/knowledge-base/references/" >> .gitignore

# 2. Clone the 6 references (~5min)
mkdir -p .claude/knowledge-base/references && cd .claude/knowledge-base/references
git clone --depth=1 https://github.com/SciPhi-AI/R2R r2r
git clone --depth=1 https://github.com/Mintplex-Labs/anything-llm anythingllm
git clone --depth=1 https://github.com/timgit/pg-boss pg-boss
git clone --depth=1 https://github.com/taskforcesh/bullmq bullmq
git clone --depth=1 https://github.com/inngest/inngest-js inngest-js
git clone --depth=1 https://github.com/run-llama/llama_index llama-index   # 828MB; opt-in sparse-checkout below for disk-constrained operators
cd -

# OPT-IN (only if disk-constrained): re-clone llama-index sparse to <100MB
# rm -rf .claude/knowledge-base/references/llama-index
# git clone --depth=1 --filter=blob:none --no-checkout https://github.com/run-llama/llama_index .claude/knowledge-base/references/llama-index
# cd .claude/knowledge-base/references/llama-index
# git sparse-checkout init --cone
# git sparse-checkout set llama-index-core/llama_index/core/ingestion
# git checkout
# cd -

# 3. Seed web allowlist (1 line per domain)
cat >> .claude/rules/discover-web-allowlist.txt <<'EOF'
github.com
raw.githubusercontent.com
platform.openai.com
docs.cohere.com
docs.pinecone.io
www.inngest.com
docs.bullmq.io
osv.dev
EOF
```

After prerequisites: `/discover-edge-cases r4-api-documents-ingest-at-scale` → `/discover-plan-confidence r4-api-documents-ingest-at-scale` → `/discover-execute r4-api-documents-ingest-at-scale`.
