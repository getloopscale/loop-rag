# Backlog

Items that are referenced in documentation but not yet implemented. Each item lists where it is referenced and the trigger for promoting it to active work.

Anything listed here MUST also have a hedge in its source reference (e.g., "(when/if implemented)") so a reader does not interpret it as a working feature.

## Skills / commands

### `/audit-rotate`

- **Type:** skill or shell command (TBD).
- **Source reference:** `rules/audit-trail-rotation.md` § Rotation triggers.
- **What it would do:** automate the manual sweep described in `audit-trail-rotation.md` — move merged `agents/{review,implement}-*` dirs older than 30 days into `agents/archive/`, summarize implementation iter logs, prune `.compaction-snapshots/` beyond the rolling-10 window.
- **Promotion trigger:** when `agents/` and `knowledge-base/implementations/` cross 50 dirs combined, manual sweep becomes painful enough to justify automation.
- **Open questions:** dry-run mode default? CI vs interactive? per-cycle policy override?

## Hooks

(none currently)

## Cycles / rules

(none currently)

## R4.1.3 (`r4-api-documents`) follow-ups

These slices were surfaced during `/review r4-api-documents-review-2026-06-06.md`
absorption. They are honest deferrals — each documented with its trigger,
acceptance criterion, and the review-finding ID that birthed it.

### `r4-api-worker-pipeline-wiring` — **DONE 2026-06-06**

- **Status:** DONE (rc.12 commit c18f381).
- **Trigger:** F-arch-1 + F-xval-4 + F-dom-8 — replaced the `executeStage` placeholder in `worker.ts` with real `looprag` per-stage closures (parseStage / chunkStage / embedStage / storeStage).
- **Acceptance criteria delivered:**
  - (a) raw SELECT documents+chunks+embeddings counts > 0 after async ingest — MET at integration-test level (T5.1 worker-pipeline.integration.test.ts, 4 files / 27 tests GREEN against real pgvector); DOGFOOD-level closure deferred to `r4-api-dogfood-worker-subprocess` (the dogfood runner does not yet spawn a worker subprocess).
  - (b) Embedder AbortSignal — wired (the lib `Embedder.EmbedOptions.signal` already existed since R1.3; T3.2 threads worker's per-job AbortController.signal through embedStage to embedder.embedBatch).
  - (c) token-bucket consume BEFORE embedding — relocated INTO embedStage (Q3 / T3.3) so the consume happens at the actual OpenAI call site rather than at stage-iteration boundary.
- **Resolved boot gate:** `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER=1` REMOVED (T4.1). Operators no longer opt in to the placeholder fail-closed.
- **Resolved R4.1.3 plan Risks:** Risk 7 (placeholder fake-ready) RESOLVED; Risk 10 (Goal renegotiation) PARTIALLY RESOLVED (integration-level YES, dogfood-level deferred per above).

### `r4-api-documents-dns-rebind-pin`

- **Trigger:** F-dom-3 — DNS rebinding TOCTOU between `assertPublicUrl` and downstream `fetch`.
- **Acceptance criteria:** introduce `undici.Agent` with `connect.lookup` callback that pins the validated IP. Wiring scaffold (`DnsResolver` injection + `documentsDnsResolver` thread-through in `CreateAppOptions`) already in place from batch 4 F-arch-10.
- **Until then:** operator MUST deploy behind an egress firewall that blocks private-range egress at L3 (e.g., AWS VPC endpoint policy).

### `r4-api-documents-tenancy-and-authz`

- **Trigger:** F-dom-5 — no authentication on `/v1/documents` endpoints; multitenant-unsafe by design.
- **Acceptance criteria:** (a) `AuthVerifier` interface in `createApp()` (slot already reserved as `authVerifier?: never`); (b) per-handler IDOR check (`assertCallerOwns(collection_id, principal)`); (c) tenancy scoping on `list/get/patch/delete`.
- **Honesty note:** until this ships, `LOOPKNOWLEDGE_ACK_NO_AUTH=1` is required to boot the API server (fail-closed at deploy boundary per OWASP A01:2021).

### `r4-api-parsing-retry-once-only`

- **Trigger:** F-pipe-13 — EC-15 permissive clause "parsing-stage failures may use retryLimit:1" cannot be expressed via pg-boss v10 SendOption (whole-job semantics).
- **Acceptance criteria:** in-worker retry-on-throw for the parsing branch only (~15 LoC + 2 unit tests). HARD PRE-REQUISITE for the pipeline-wiring slice — once real PDFs hit the parsing stage, transient unpdf hiccups (industry baseline 0.5-2%) force manual POST /retry without this.

### `r4-api-collection-quotas-enforcement`

- **Trigger:** F-xval-3 + F-arch-11 — `collection_quotas` table shipped in T1.2 schema but NO handler reads it; ADR D6 mandates "Quota check before SHA256 compute (cheap fail-fast)".
- **Acceptance criteria:** `monthly_doc_count_limit` / `monthly_storage_gb_limit` / `monthly_embed_usd_limit` enforced in `createOrReturnCached` BEFORE SHA256 compute. Returns `429 quota_exceeded` with the axis name. Test surface: 3 contract tests (one per axis) + 1 integration test against real quotas row.

### `r4-api-documents-transactional-enqueue`

- **Trigger:** F-dom-9 — `repository.create` + `enqueueIngestJob` are two separate writes. If the job send fails, the doc row exists with `status=pending` forever (orphan).
- **Acceptance criteria:** wrap both writes in a single Drizzle transaction using pg-boss's `client` injection path (per [pg-boss docs](https://github.com/timgit/pg-boss/blob/master/docs/usage.md) — "send within an external transaction"). Atomicity guaranteed.

### `r4-api-worker-horizontal-scale`

- **Trigger:** EC-4 absorbed (MVP single-worker cap) + F-pipe-2 + F-pipe-8 + F-pipe-10 — the in-process token-bucket is per-process and `docker-compose.yaml`'s `replicas: 1` is advisory in plain compose.
- **Acceptance criteria:** Postgres-backed `rate_buckets` table with `SELECT FOR UPDATE` consume path; optional advisory-lock or env-gated singleton enforcement (F-pipe-10); audit `setupWorker`'s sequential batch loop (F-pipe-2) for whether batched concurrency is desirable once the real `executeStage` ships.

### `r4-api-sha256-backfill`

- **Trigger:** F-db-5 — legacy R1.5 ingest rows have `sha256_hash = ''` sentinel and are excluded from the partial unique idx. Users who mix old and new paths can end up with two rows for the same content.
- **Acceptance criteria:** backfill script that reads chunks for legacy docs, computes `sha256(concat(chunks))`, and updates `sha256_hash`. Documented honestly in `[Unreleased] § Changed` of CHANGELOG.

### `r4-api-error-handling`

- **Trigger:** F-dom-12 + H3 LSP divergence — 422 error shapes differ across `invalid_collection_id` / `invalid_content` / `invalid_url`; mapping of 23505/23503/40001 to typed handler errors.
- **Acceptance criteria:** uniform `{error, code, axis, detail?}` error envelope across all 4xx responses; tests pin the contract.

### `r4-api-dogfood-worker-subprocess`

- **Trigger:** F-wire-3 + s002 deferred — dogfood scenarios don't yet boot the worker subprocess + send real SIGTERM to verify pg-boss drain end-to-end. Batch 5 added an in-process integration test (`worker-drain.integration.test.ts`) that proves the wiring without subprocess flakiness; this slice would close the subprocess+OS-signal gap.
- **Closure mechanism for `r4-api-worker-pipeline-wiring` Goal (v1.2 renegotiation, 2026-06-06):** the parent slice's Goal at DOGFOOD level (`worker_pipeline_full_loop_observed === true` + `openai_cost_usd > 0` in evidence) is structurally unreachable while `packages/api/dogfood/_helpers/pg-bound-slugs.ts:31` injects a fake queue for the parent slug. This slice MUST: (a) spawn `node packages/api/dist/worker.js` (or equivalent) as a child process from `runner.ts` for slices in a new `WORKER_SUBPROCESS_SLUGS` set; (b) wait on PORT readiness via `pg_isready`-style probe on a queue health endpoint; (c) deliver SIGTERM at scenario teardown; (d) assert real OpenAI cost > 0 in the emitted evidence file. Expected: ~120 LoC of runner scaffolding + 1 new scenario sub-case. Closure of this slice → parent Goal at v1.0 production-ready level.

### `r4-api-embedder-swap-matryoshka`

- **Trigger:** F-dom-pipe-PASS2-2 (re-review pass-2 2026-06-07) — the v1.4 `EMBEDDINGS_DIM=1536` parity guard at `worker-stage-executor.ts:188-194` has zero unit test coverage and is currently unreachable in production (stub embedder hardcodes 1536; OpenAI text-embedding-3-small default 1536). The injectable-embedder slot needed to make the guard testable does not yet exist — `buildDefaultStageExecutor` constructs the embedder internally per `OPENAI_API_KEY` presence. Matryoshka embeddings (where text-embedding-3-large supports `dimensions` parameter to return arbitrary cuts — 256, 512, 1024, 1536, 3072) would require: (a) injectable embedder slot in `BuildDefaultStageExecutorDeps`, (b) per-collection dim override in `documents.metadata`, (c) pgvector schema migration to support variable-dim columns OR a separate `embeddings_large` table, (d) dim-aware retrieval routing.
- **Acceptance criteria:** add `embedder?: Embedder` slot to `BuildDefaultStageExecutorDeps`; promote `F-dom-pipe-PASS2-2 — EMBEDDINGS_DIM=1536 parity guard fires on wrong-dim embedder` from `it.todo` to a real unit test that injects a wrong-dim stub embedder and asserts the guard throws; document the schema implications (variable-dim vs separate-table) as an ADR; cite the OpenAI text-embedding-3-large Matryoshka docs for dim values and quality trade-offs.
- **Estimated scope:** ~3 LoC core (slot + default fallback) + 1 test promotion + ADR + optional schema work; <2 hours for the embedder slot alone.

### `r4-api-worker-pipeline-ctx-typed-envelopes`

- **Trigger:** F-arch-07 (re-review 2026-06-07) — `PipelineCtx` in `packages/api/src/worker.ts:101` types `parsed/chunked/embedded/stored` as `unknown`, forcing two `as ChunkedDoc` / `as EmbeddedDoc` casts at the composition root in `packages/api/src/worker-stage-executor.ts:153,169`. The casts bypass TS narrowing — a future stage that puts the wrong shape in `ctx` would crash at runtime instead of failing typecheck. v1.3 accepted with rationale (keeps `worker.ts` decoupled from lib types); v1.4 re-review re-classified to require explicit backlog tracking rather than silent acceptance.
- **Acceptance criteria:** narrow `PipelineCtx.parsed` to `ParsedDoc | undefined`, `.chunked` to `ChunkedDoc | undefined`, `.embedded` to `EmbeddedDoc | undefined`, `.stored` to `StoreResult | undefined` by importing the 4 envelope types from `looprag/pipeline`; remove the 2 casts at `worker-stage-executor.ts:153,169`; update test mocks in `worker-pipeline-abort.integration.test.ts` + `worker.test.ts` to satisfy narrower returns (or assert TypeScript flexibility patterns); ensure no DIP regression (composition root may depend on inner layers per architecture.md § 1).
- **Estimated scope:** ~10 LoC core change + 4-6 test updates; <2 hours.

### `r4-api-worker-handler-boot-split`

- **Trigger:** F-arch-06 (re-review 2026-06-07) — `packages/api/src/worker.ts` is 515 LoC, exceeding the plan's ≤ 500 LoC budget after v1.2/v1.3/v1.4 absorption added F-inf-2 catch lane, F-inf-5 re-entrancy guard, F-dom-inf-2026-06-07-2 entry-transition wrap, terminology cleanup. Plan v1.4 accepted with rationale (same as F-xval-5 for ingest.ts) but the file is approaching multi-responsibility: handler factory + boot factory + helpers + 3 exported interfaces.
- **Acceptance criteria:** split into `worker.ts` (handler factory + 3 exported interfaces) + `worker-boot.ts` (bootWorker + setupWorker + redactCredentialKeys helper); preserve all public exports; the dynamic-import circular hazard documented in F-arch-08 resolves naturally as part of the split (becomes a regular static import). Defer split until `worker.ts` exceeds 600 LoC (current is 515; budget for v1.5+ absorption ~85 LoC headroom).
- **Estimated scope:** ~50 LoC of moves + test relocation; <2 hours.

### `r4-api-documents-mode-hi-res`

- **Trigger:** F-tests-4 + ADR D9 — Coverage Matrix #9 "mode validation" 422 path was implemented in batch 2 (handler returns `422 mode_not_supported`); this slice would actually IMPLEMENT a non-`fast` mode (e.g., `hi_res` via unpdf OCR fallback).

### `r4-api-documents-pg-errors-deeper-cause-chain`

- **Trigger:** F-arch-13 + F-dom-11 — `unwrapPgError` caps at depth 5; sensible default but no test pins post-Drizzle-upgrade wrapping changes. Batch 1 added `pg-errors.test.ts` with 11 tests including depth-5 cap; this backlog tracks the policy revisit if Drizzle ever ships >5-level wrapping.

### `r4-api-documents-userinfo-strip-already-done-but-track`

- **Trigger:** F-dom-10 — Batch 2 already strips `safeUrl.username` + `safeUrl.password` BEFORE storing into `documents.source_uri`. This backlog tracks ongoing monitoring — if future code re-introduces userinfo persistence by accident (e.g., via custom fetcher seam wiring), regression here is a CVE-class leak.

## Promotion process

1. Open a `/grill-me {item-slug}` to surface constraints.
2. Run `/to-plan` once requirements are precise.
3. When the item ships, remove its entry from this file and update the source reference to remove the "(when/if implemented)" hedge.
