# Edge Case Review — r4-api-documents (implementation plan v1.0)

Date: 2026-06-05
Plan analyzed: `.claude/knowledge-base/plans/r4-api-documents-plan.md` (v1.0)
Tasks analyzed: 15 (T0.1 + T1.1 + T1.2 + T2.1-T2.4 + T3.1-T3.3 + T4.1-T4.3 + T5.1-T5.3 + T6.1+T6.2) across 6 phases + Integration Validation
Edge cases found: 15 (MUST FIX: 6, SHOULD TEST: 6, DOCUMENT: 3)

## MUST FIX

### EC-1: POST `/v1/documents/url` permite SSRF — handler `fetch` sem validação de target

- **Affected task:** T4.2 (handlers/documents.ts POST /url)
- **Family:** Permission / Input
- **Scenario:** Plan T4.2 implementa POST `/v1/documents/url` que faz `fetch(body.url)` para baixar o documento. Sem validação de URL, operator/attacker manda `url: "http://127.0.0.1:5432"` (Postgres metadata exposure), `url: "http://169.254.169.254/latest/meta-data/iam"` (cloud IAM exfiltration), `url: "http://localhost:8787/v1/collections"` (intra-service privilege escalation).
- **Impact:** **Server-Side Request Forgery (OWASP A10).** Cloud creds leak, internal-service abuse, port scanning via timing.
- **Suggested fix:** Pre-fetch validation: reject if URL hostname resolves to private/link-local/loopback range OR if scheme not in `{https, http}` (https preferred per public-copy). Add helper `assertPublicUrl(url)` em `lib/url-safety.ts` (NEW file in T2.x) using `node:dns.resolve4()` + RFC 1918 check. Add to plan as T2.5.

### EC-2: Concurrent POST same content + collection → race on SHA256 idempotency check leads to 23505 (UNIQUE violation 500)

- **Affected task:** T4.2 (handler idempotency check) + T5.1 scenario 12
- **Family:** State / Concurrency
- **Scenario:** Handler T4.2 logic: (a) compute SHA256, (b) `SELECT documents WHERE sha256_hash=? AND collection_id=?`, (c) if missing INSERT new doc. Two simultaneous POSTs with identical content + collection both pass step (b) → both attempt INSERT → second fails with 23505 (UNIQUE on `(collection_id, sha256_hash)` per ADR D4).
- **Impact:** Second request returns 500 (uncaught DB error) instead of 200 X-Idempotent:cached. Idempotency contract broken under race. T5.1 scenario 12 mentioned this but plan T4.2 doesn't specify the catch-23505 path.
- **Suggested fix:** Handler T4.2 wraps INSERT in try/catch; on 23505 → re-query + return existing id with `X-Idempotent: cached-via-race-recovery` header. ≤5 LoC. Test as T5.1 scenario 12 (already declared).

### EC-3: DELETE while ingest job in-flight → FK CASCADE deletes chunks/embeddings concurrently with worker INSERTs → 23503 OR orphan rows

- **Affected task:** T4.2 (DELETE handler) + T4.1 (worker)
- **Family:** State / Concurrency
- **Scenario:** Plan T4.2 implements `DELETE /v1/documents/:id` that triggers schema R0.2's `ON DELETE CASCADE` for chunks + embeddings. If worker is mid-ingest (status=processing, current_step=storing) and DELETE fires, two outcomes both bad: (a) DELETE removes the document while worker's chunk INSERTs still pending → FK violation 23503 on chunks; (b) DELETE removes chunks AFTER worker INSERTed them but BEFORE worker writes status='ready' → orphan rows + status mismatch.
- **Impact:** Data corruption. Worker logs error but doc gone; caller already got 204. Race window = job execution duration (seconds for TXT, minutes for PDF).
- **Suggested fix:** DELETE handler T4.2 first cancels pg-boss job (`boss.cancel(jobId)` — pg-boss native API), waits ack, THEN runs DELETE. If job is mid-execution, mark doc `status='deleting'` (NEW state in D3 enum) + let worker check status at next checkpoint write. Add state to state-machine T2.4.

### EC-4: Multi-worker → in-process token-bucket per worker = OpenAI rate limit ÷ N (math broken at horizontal scale)

- **Affected task:** T2.2 (token-bucket lib) + T5.3 (docker compose worker)
- **Family:** Concurrency / Resource
- **Scenario:** Plan ADR D5: "in-process LRU-backed Map keyed by (provider, model)". Each worker process has its OWN bucket. With 2 workers + tier-1 (500 RPM ceiling per ADR), each worker thinks it has 500 RPM → collectively 1000 RPM → OpenAI 429 storms. Plan ADR D5 mentions "per-collection isolation via pg-boss group tiers" but the OpenAI ceiling is GLOBAL across all collections AND workers.
- **Impact:** OpenAI 429 storms at >1 worker. Plan claims to ship multi-worker (T5.3 docker compose adds worker service that operator can scale to N replicas). Token-bucket primitive must be cross-worker OR plan must declare single-worker limit.
- **Suggested fix:** Either (a) move token-bucket state to Postgres (`SELECT FOR UPDATE` on `rate_buckets(provider, model, tokens, last_refill)` row; bear lock cost) OR (b) explicitly cap deployment to 1 worker process in ADR D5 + Accepted Risks + docker compose deploy `replicas: 1`. Pick (b) for MVP per KISS; backlog (a) as `r4-api-worker-horizontal-scale`. Update ADR D5 to declare single-worker baseline.

### EC-5: T0.1 ordering bug — `db:push` step depends on T1.2 schema additions but T0.1 sits in Phase 0 BEFORE Phase 1

- **Affected task:** T0.1 (Pre-flight) + T1.2 (schema migration)
- **Family:** Boundary / Ordering
- **Scenario:** Plan T0.1 has 3 steps; step 3 is `pnpm --filter @usetheo/rag run db:push` AND the task body says "(depends on T1.2)". But T0.1 is labeled Phase 0 (pre-flight) and T1.2 is Phase 1. Operator following the phase order runs T0.1 first → db:push applies the OLD schema (no new columns/tables) → T1.2 must re-run db:push later. Confusing OR if operator skips re-run, T1.2 + downstream tasks fail.
- **Impact:** Operator confusion at minimum; potential schema not applied if T1.2 author forgets to re-trigger db:push.
- **Suggested fix:** Split T0.1 into T0.1 (docker compose + CREATE EXTENSION; pre-flight ONLY) + T0.2 (db:push; runs AFTER T1.2 schema edit). Update Dependency Graph accordingly.

### EC-6: POST `/v1/documents/raw` with `content: ""` (empty string) — SHA256 of "" is a well-known constant; collision across users on empty docs

- **Affected task:** T4.2 (handler validation)
- **Family:** Input / Format
- **Scenario:** Zod schema `CreateDocumentRawParamsSchema` requires `content: z.string().min(1)` — so Zod rejects "". OK. But what about content composed of only whitespace? `content: "   "` is 3-char, passes `min(1)`. SHA256("   ") is a known constant. Two different users uploading 3 spaces would dedupe to each other's docs (if `(collection_id, sha256_hash)` unique idx doesn't include user — and it doesn't, only collection). Within a single collection it's harmless (same content = same hash = expected dedupe). Cross-collection it's also harmless (idx is `(collection_id, sha256_hash)`). **Actually the unique idx scope makes this non-issue.** Lower severity than I initially thought.
- **Re-evaluation:** Demote to SHOULD TEST (EC-13 below). Not MUST FIX. Removing from MUST FIX section.

(After re-evaluation: 5 MUST FIX, not 6.)

## SHOULD TEST

### EC-7: POST `/v1/documents/url` — URL fetch with no maxBodySize → DoS via 10GB URL

- **Affected task:** T4.2 (POST /url handler)
- **Suggested test:** `test_post_url_rejects_response_exceeding_maxBodySize` — server returns 413 Payload Too Large when fetched body > 50MB (or configured cap). Implement with `node:stream` + byte counter, abort before full download.

### EC-8: POST `/v1/documents/url` — URL fetch redirect chain unbounded → SSRF via redirect bypass + DoS

- **Affected task:** T4.2 (POST /url handler)
- **Suggested test:** `test_post_url_caps_redirects_at_5` — fetch with `redirect: 'follow'` AND custom redirect counter (Node `fetch` doesn't expose maxRedirects natively). Each redirect re-validates target with `assertPublicUrl` (per EC-1) to prevent SSRF bypass via redirect.

### EC-9: Worker SIGTERM during pipeline.ingest() — graceful drain behavior undefined

- **Affected task:** T4.1 (worker.ts)
- **Suggested test:** `test_worker_drain_completes_in_flight_job_before_exiting` — send SIGTERM during a 3s mock-pipeline.ingest; assert (a) doc reaches status='ready' (job completes); OR (b) doc remains 'processing' + job is requeued via pg-boss DLQ for next worker. Pick the behavior; test pins it.

### EC-10: pg-boss + drizzle share Postgres pool → connection exhaustion at high throughput

- **Affected task:** T4.1 (worker creates pg-boss with own pool? or shares with drizzle?)
- **Suggested test:** `test_worker_pg_boss_uses_separate_pool_from_drizzle` — assert `boss._pool !== drizzlePool` (via reflection OR by Pool stats). Plan ADR D2 doesn't specify; default pg-boss creates own pool from connectionString. Document the choice + test isolates.

### EC-11: `external_id` provided + matches existing doc with different content → conflict between Idempotency-Key-style behavior and content-hash dedupe

- **Affected task:** T4.2 (handler idempotency precedence)
- **Suggested test:** `test_post_with_external_id_matches_existing_but_content_differs` — POST 1: `{content: A, external_id: 'foo'}`. POST 2: `{content: B, external_id: 'foo'}` (same external_id, different content). Plan unclear: does external_id win (return existing doc; ignore new content) or sha256 win (create new doc; orphan external_id) or both fail (conflict 409)? Pick + test pins. Recommend: external_id wins as explicit caller intent; new content rejected with 409.

### EC-12: Concurrent PATCH same doc → race on state transition (mirror R4.1.2's H1 finding)

- **Affected task:** T3.2 (PostgresDocumentsRepository update) + T4.2 (PATCH handler)
- **Suggested test:** `test_concurrent_patch_serializes_via_select_for_update` — fire 5 PATCH calls in Promise.all; assert final state is ONE of the 5 candidates (not partial merge). Plan T3.2 says "mirror PostgresCollectionsRepository shape" — implicit but not explicit about transaction + SELECT FOR UPDATE (R4.1.2 H1 fix). Make explicit in T3.2 + test.

### EC-13: Empty/whitespace-only content via POST raw — accept or reject?

- **Affected task:** T4.2 (handler validation; demoted from EC-6 MUST FIX)
- **Suggested test:** `test_post_raw_with_whitespace_only_content_accepted_and_dedupes_within_collection` — POST `{content: "   "}` twice in same collection → second is X-Idempotent:cached. Across collections → independent rows (idx scope). Pin current behavior; OR if pipeline.ingest fails on empty-text-after-parse (likely), document the failure mode.

## DOCUMENT

### EC-14: pg-boss schema auto-migration race on fresh DB

- **Accepted risk:** Two workers booting simultaneously on fresh DB both run `boss.start()` which runs migrations. pg-boss handles this internally via PG advisory locks (`pg_advisory_xact_lock`). Verified by pg-boss source `.claude/knowledge-base/references/pg-boss/src/contractor.ts`. Document in T1.1 commit body + ROADMAP note; no plan change needed.

### EC-15: OpenAI cost runaway via worker retries → blows DOGFOOD_USD_CAP under failure mode

- **Accepted risk:** pg-boss default retry policy retries failed jobs 3× with exponential backoff. Each retry calls pipeline.ingest → embedder → OpenAI bill. Plan Accepted Risk #3 mentions DOGFOOD_USD_CAP but doesn't tie to pg-boss retry budget. Document: worker handler MUST NOT retry on transient pipeline failures that already burned embedding cost; pg-boss `retryLimit: 0` for ingest jobs OR retry only on PARSING stage failures (pre-embed). Adjust ADR D3 + add to T4.1 handler design.

### EC-16: @ladjs/graceful + pg-boss native compatibility — plan says "pattern" not direct use

- **Accepted risk:** Plan T4.1 says "SIGTERM drain via @ladjs/graceful pattern". @ladjs/graceful's API is built for Bree (cron lib); doesn't natively accept pg-boss handles. Pattern is reusable (SIGTERM → stop worker → drain in-flight → exit) but the dep itself may not buy much for pg-boss-only worker. Implementer evaluates at T4.1; if @ladjs/graceful adds no value for pg-boss case, use Node-native SIGTERM handler directly (~10 LoC vs new dep). Update ADR D2 if dep dropped.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 1 (EC-5) | 1 | 0 | 0 |
| T1.1 | 1 (EC-14) | 0 | 0 | 1 |
| T1.2 | 0 | 0 | 0 | 0 |
| T2.1 | 0 | 0 | 0 | 0 |
| T2.2 | 1 (EC-4) | 1 | 0 | 0 |
| T2.3 | 0 | 0 | 0 | 0 |
| T2.4 | 0 | 0 | 0 | 0 |
| T3.1 | 0 | 0 | 0 | 0 |
| T3.2 | 1 (EC-12) | 0 | 1 | 0 |
| T3.3 | 0 | 0 | 0 | 0 |
| T4.1 | 3 (EC-9, EC-10, EC-15) | 0 | 2 | 1 |
| T4.1+T4.2 | 1 (EC-3 DELETE-job race) | 1 | 0 | 0 |
| T4.2 | 6 (EC-1, EC-2, EC-6→13, EC-7, EC-8, EC-11) | 2 | 4 | 0 |
| T4.3 | 1 (EC-16 graceful) | 0 | 0 | 1 |
| T5.1 | 0 (EC-2 + EC-12 cover) | 0 | 0 | 0 |
| T5.2 | 0 | 0 | 0 | 0 |
| T5.3 | 1 (EC-4 multi-worker) | (covered) | 0 | 0 |
| **Total** | **15** | **5** | **6** | **3** |

**Note:** EC-6 demoted from MUST FIX to SHOULD TEST (EC-13) on re-evaluation — UNIQUE idx scope `(collection_id, sha256_hash)` already isolates the whitespace-content collision concern to per-collection scope. Net MUST FIX = 5.

**Verdict:** PLAN NEEDS ADJUSTMENT

5 MUST FIX block `/implement`:

1. **EC-1** (T4.2) — POST /url SSRF via unvalidated fetch target
2. **EC-2** (T4.2) — Concurrent same-content POST race on UNIQUE idx fires 500 instead of 200 X-Idempotent
3. **EC-3** (T4.1+T4.2) — DELETE during in-flight ingest → FK violation OR orphan rows
4. **EC-4** (T2.2 + T5.3) — Multi-worker token-bucket math broken at horizontal scale (either persist bucket in PG OR cap to 1 worker)
5. **EC-5** (T0.1) — Phase 0 db:push depends on T1.2 schema additions; reorder phases

Recommendation: bump plan v1.0 → v1.1 absorbing the 5 MUST FIX. 6 SHOULD TEST become new test cases in T5.1 integration suite. 3 DOCUMENT items become inline notes in their respective ADRs.
