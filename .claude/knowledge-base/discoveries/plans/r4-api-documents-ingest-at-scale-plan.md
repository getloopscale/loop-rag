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

## Research questions

Numbered list; each maps to exactly one coverage corner. Total: 7 questions across 4 corners.

### RQ1: [Techniques] How does **r2r** structure its document ingestion pipeline (sync HTTP layer ↔ async worker layer)?

- **Coverage corner**: Techniques
- **Method**: `Read .claude/knowledge-base/references/r2r/py/core/main/orchestration/` directory tree + `Read .claude/knowledge-base/references/r2r/py/core/providers/ingestion/r2r/` (R2R's own ingestion provider) + `Grep "async def ingest" .claude/knowledge-base/references/r2r/py/core/` for entry points + `Grep "workflow\|Workflow" .claude/knowledge-base/references/r2r/py/core/main/orchestration/` (workflow engine selection: Hatchet vs in-process).
- **Expected answer shape**: A diagram + 2-3 paragraph description of: (a) HTTP request handler signature + return shape; (b) workflow/orchestration layer (Hatchet? Celery? in-process?); (c) where status transitions are persisted; (d) what triggers `status: 'ready'` vs `'failed'`.
- **Reference precedent**: cited in our R1.5.x plan rejection (Rule 11 "service+workflow split YAGNI") — but never analyzed in detail. This RQ closes that gap.

### RQ2: [Techniques] How does **AnythingLLM** enforce multi-tenancy quotas + idempotency for document upload?

- **Coverage corner**: Techniques
- **Method**: `Read .claude/knowledge-base/references/anythingllm/server/utils/files/` + `Grep "workspaceId\|tenant\|quota" .claude/knowledge-base/references/anythingllm/server/` + `Grep "duplicate\|idempotent\|external_id" .claude/knowledge-base/references/anythingllm/server/`.
- **Expected answer shape**: Concrete pattern for: (a) tenant boundary enforcement on upload; (b) duplicate detection (content hash? external_id?); (c) per-tenant quota persistence + check.

### RQ3: [Techniques] How do **pg-boss**, **BullMQ**, and **Inngest** implement backpressure / rate-limit for downstream API calls (OpenAI-like quotas)?

- **Coverage corner**: Techniques
- **Method**: `Read .claude/knowledge-base/references/pg-boss/src/manager.ts` + `src/boss.ts` (concurrency control) + `Grep "rateLimit\|RateLimit" .claude/knowledge-base/references/bullmq/src/classes/` (rate-limit is inline in worker.ts/queue.ts/scripts.ts; no dedicated rate-limiter.ts) + `Read .claude/knowledge-base/references/bullmq/docs/gitbook/guide/rate-limiting.md` + `Read .claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts` (`onFailure` + `retries`). WebFetch `https://docs.bullmq.io/guide/rate-limiting` for canonical semantics.
- **Expected answer shape**: Side-by-side table comparing: (a) primitive (worker concurrency vs token-bucket vs leaky-bucket); (b) backoff on 429 (immediate retry vs delay-retry); (c) per-tenant rate-limit isolation (does any of them expose this primitive natively?).

### RQ4: [Techniques] How does **llama_index** `IngestionPipeline` handle partial failure (parse OK + embed fails midway)?

- **Coverage corner**: Techniques
- **Method**: `Read .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py` + `Read .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/cache.py` + `Grep "rollback\|partial\|recover" .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/`.
- **Expected answer shape**: Pattern for: (a) checkpointing per-stage output; (b) resumability (replay from last good stage vs full restart); (c) state-machine of partial failure.

### RQ5: [Integration tests] How do **r2r** and **AnythingLLM** test the async ingest end-to-end (real DB, real or stubbed embeddings)?

- **Coverage corner**: Integration tests
- **Method**: `find .claude/knowledge-base/references/r2r -name "test_ingestion*" -o -name "*integration*"` + `find .claude/knowledge-base/references/anythingllm/server -name "*.test.js" -path "*files*"`. Read top 3 matching files per project.
- **Expected answer shape**: Pattern for: (a) integration test harness shape (docker-compose vs in-process vs testcontainer); (b) embedding mocking (real OpenAI vs stub provider); (c) async assertion (poll vs await-helper vs deterministic fixture); (d) flake-mitigation if any.

### RQ6: [Dependencies] Which specific deps + versions do r2r/AnythingLLM/pg-boss/BullMQ pull in for queue+rate-limit, and what are their CVE histories?

- **Coverage corner**: Dependencies
- **Method**: `Read .claude/knowledge-base/references/r2r/py/pyproject.toml` + `Read .claude/knowledge-base/references/anythingllm/server/package.json` + `Read .claude/knowledge-base/references/pg-boss/package.json` + `Read .claude/knowledge-base/references/bullmq/package.json`. WebFetch `https://github.com/advisories?query=pg-boss` + same for bullmq.
- **Expected answer shape**: Table of: (a) queue lib used by each; (b) version pin; (c) any known CVEs in past 18 months; (d) maintenance signal (last commit date, monthly download count).

### RQ7: [Tools] What's the local-dev + CI shape for async ingest in AnythingLLM (closest to our Node stack)?

- **Coverage corner**: Tools
- **Method**: `Read .claude/knowledge-base/references/anythingllm/docker-compose.yml` + `Read .claude/knowledge-base/references/anythingllm/.github/workflows/` directory + `find .claude/knowledge-base/references/anythingllm -name "Dockerfile*"`.
- **Expected answer shape**: Diagram of: (a) services running in docker-compose (DB + worker + API?); (b) CI test job that exercises async ingest; (c) graceful drain pattern for worker process.

## Coverage Matrix

100% mandatory; every RQ → ≥ 1 method.

| RQ | Coverage corner | Method declared | Time budget allocation |
|---|---|---|---|
| RQ1 r2r ingest pipeline architecture | Techniques | Read service.py + orchestration/ + Grep ingest entry | 3h (within r2r 4h) |
| RQ2 AnythingLLM multi-tenancy + idempotency | Techniques | Read server/utils/files/ + Grep tenant/duplicate | 3h (within AnythingLLM 4h) |
| RQ3 backpressure cross-lib comparison | Techniques | Read 3 lib sources + WebFetch BullMQ docs | 4h (pg-boss 2h + BullMQ 2h, inngest within its 2h) |
| RQ4 llama_index partial-failure | Techniques | Read pipeline.py + cache.py + Grep rollback | 3h (within llama_index 4h) |
| RQ5 integration test patterns | Integration tests | find + Read top 3 test files per project | 2h (split r2r + AnythingLLM) |
| RQ6 deps + CVE audit | Dependencies | Read manifest files + WebFetch GitHub advisories | 2h |
| RQ7 dev/CI shape | Tools | Read docker-compose + Dockerfile + .github/workflows | 2h |
| **Total** | | | **19h** (within 23h D3 budget) |

Coverage corners coverage:
- Techniques: 4 questions (RQ1, RQ2, RQ3, RQ4) ✓ (≤ 3 per corner rule violated — see ADR D5)
- Integration tests: 1 question (RQ5) ✓
- Dependencies: 1 question (RQ6) ✓
- Tools: 1 question (RQ7) ✓

### D5 — Techniques corner exceeds 3-question cap per corner; rationale documented

**Decision:** Techniques corner has 4 questions (RQ1+RQ2+RQ3+RQ4) vs the 3-max guideline in `discover-plan` SKILL § Step 3. Accepted.

**Rationale:** This discovery is fundamentally about PATTERN choice — the techniques corner is load-bearing. RQ1+RQ4 are deeply orthogonal (architecture shape vs partial-failure recovery); RQ2 covers a separate concern (multi-tenancy); RQ3 spans 3 libraries comparatively. Combining any pair would conflate distinct decisions. Spliting into a follow-up discovery would force premature commitment between architecture and multi-tenancy without joint evaluation.

**Alternatives considered:** (a) Drop RQ4 (defer partial-failure to /edge-case-plan) — rejected: partial-failure pattern affects worker contract design; can't defer. (b) Merge RQ1+RQ2 — rejected: r2r is Python service-oriented; AnythingLLM is Node session-oriented; merging the question makes the answer mush.

**Consequences:** `/discover-plan-confidence` may flag 70-cap soft cap; accepted per ADR-deferral path documented here.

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
