# Edge Case Review — r4-api-webhooks

Date: 2026-06-07
Plan analyzed: `.claude/knowledge-base/plans/r4-api-webhooks-plan.md` v1.0
Tasks analyzed: 16 (across 8 phases)
Edge cases found: 13 (MUST FIX: 4, SHOULD TEST: 5, DOCUMENT: 4)

## MUST FIX

### EC-1: SSRF — any caller can register `http://localhost:8080/admin` (or `http://169.254.169.254/...` AWS metadata) as webhook URL

- **Affected task:** T2.1 / T2.2 (repository.create), T1.3 (sender), T4.1 (POST handler)
- **Family:** Permission / Boundary / Security
- **Scenario:** A caller invokes `POST /v1/webhook_endpoints` with `url: 'http://127.0.0.1:8080/internal'` OR `url: 'http://169.254.169.254/latest/meta-data/'` (AWS instance metadata) OR a private RFC 1918 address like `http://10.0.0.1/`. Our worker, running inside the VPC, will POST to that URL. Any cloud-metadata creds, internal admin endpoints, or coworker services become reachable from outside via webhook responses.
- **Impact:** CRITICAL — classic webhook SSRF. Cloud metadata token exfil; lateral movement to internal services; data leak. This is the #1 webhook security bug in the wild (GitHub, GitLab, Slack all had variants).
- **Suggested fix:** Add `WebhookUrlSafetyValidator` interface + DNS-resolution + RFC1918 / loopback / link-local / CGNAT block at `repo.create` time AND at delivery time (TOCTOU — re-check just before fetch). Reuse the existing `url-safety.ts` pattern already in `packages/api/src/server/lib/` (rc.11 introduced it for `/v1/documents/url` — same SSRF concern). Add a DEV/TEST opt-out flag (env `LOOPKNOWLEDGE_ALLOW_LOOPBACK_WEBHOOKS=1`) for T6.1 integration test. Cite ADR D8 (NEW) in plan v1.1.

### EC-2: DLQ queue `loopscale_webhook_delivery_dlq` must be CREATED before `boss.work('webhook_delivery', …)` runs — plan never says where

- **Affected task:** T5.2 (`server.ts` wires `boss.work`)
- **Family:** State / Resource initialization
- **Scenario:** pg-boss v10 with `deadLetter: 'webhook_delivery_dlq'` in send-options requires the deadLetter queue to EXIST. On retry exhaustion, pg-boss tries to redirect; if the queue does not exist, pg-boss may throw OR (worse) silently drop the job. Boot order matters: `boss.createQueue('webhook_delivery_dlq')` must precede the first `boss.send(..., {deadLetter: 'webhook_delivery_dlq'})`.
- **Impact:** Retry exhaustion silently loses the delivery; operators cannot inspect DLQ rows (because they don't exist). Sub-goal 6 ("retry exhaustion lands in DLQ") FAILS in production.
- **Suggested fix:** In `server.ts`, after `boss.start()` and before `boss.work(...)`, call `await boss.createQueue(JOB_NAMES.WEBHOOK_DELIVERY)` AND `await boss.createQueue('webhook_delivery_dlq')`. Verify in T0.2 that v10's `createQueue` API exists with this shape; if v10 uses a different idempotent-create call (e.g., implicit on `send`), document the v10 boot sequence explicitly. Add as sub-task T5.2.a OR fold into T5.2 acceptance criteria.

### EC-3: `timingSafeEqual` THROWS on unequal-length buffers — `verifyWebhookSignature` must guard length BEFORE calling it

- **Affected task:** T1.1 (`webhook-signing.test.ts`)
- **Family:** Input / Format
- **Scenario:** A malformed signature header `t=1700000000&s=deadbeef` (8 hex chars instead of 64) decodes to an 4-byte buffer. The valid signature is 32 bytes. `crypto.timingSafeEqual(short_buf, valid_buf)` throws `RangeError: Input buffers must have the same byte length`. The verify function then propagates an uncaught exception to the consumer.
- **Impact:** Receiver-side example code crashes on adversarial inputs; security guidance becomes "must wrap our helper in try/catch", undermining the helper's contract that it returns `{valid: false, reason}`.
- **Suggested fix:** In `verifyWebhookSignature`, after hex-decoding both buffers, check `if (rcvd.length !== expected.length) return {valid: false, reason: 'malformed'}` BEFORE the `timingSafeEqual` call. Add explicit RED test: `expect(verifyWebhookSignature('s', body, 't=170...&s=ab', now)).toEqual({valid: false, reason: 'malformed'})` (intentionally short `s=`).

### EC-4: `document.deleted` emission point is unspecified — schema declares the event type but no task emits it

- **Affected task:** Cross-cutting — T3.2 only covers status transitions (pending→processing→completed/failed); collections handlers (T5.1) cover collection events; documents-delete handler is NOT mentioned
- **Family:** State / Coverage
- **Scenario:** `WebhookPayloadSchema` (lib) declares `document.deleted` as a valid event. Sub-goals list `document.*` events. But the plan only wires emission from (a) collections POST/PATCH/DELETE handlers (T5.1) and (b) document ingest worker status transitions (T3.2). There is NO mention of `DELETE /v1/documents/:id` triggering `document.deleted`. Either the endpoint doesn't exist in MVP and the event is dead weight, OR the endpoint exists and we forgot to wire emission.
- **Impact:** Either (a) consumers subscribed to `document.deleted` never receive it (silent gap), OR (b) the event type is fully aspirational and creates false expectations from the public schema. Documentation drift between contract and behavior.
- **Suggested fix:** Add a brief check in T0.1 to verify whether `DELETE /v1/documents/:id` handler exists today. If YES, add a sub-task to T5.1 to also wire emission from that handler. If NO, add an explicit Unresolved Question (or expand Drawbacks #7) noting `document.deleted` is reserved-but-not-emitted in v1 because no delete-document endpoint exists; receivers should treat it as forward-compatible (matches `reserved` event-type philosophy).

## SHOULD TEST

### EC-5: `fetch()` follows 3xx redirects by default — SSRF vector + receiver semantics mismatch

- **Affected task:** T1.3 (`webhook-sender`)
- **Suggested test:** `test_sender_does_not_follow_redirects` — assert `createHttpWebhookSender({...})` passes `redirect: 'manual'` to `fetch`. Verify by mocking a fetch that returns 302 and asserting the sender returns `{status: 302, ...}` rather than following to the Location header. Also classify 3xx as non-retriable in T3.1 handler.

### EC-6: `boss.send` is called with `data` payload — pg-boss serializes it; if payload contains a Date or BigInt, serialization fails

- **Affected task:** T1.4 (`webhook-enqueuer`)
- **Suggested test:** `test_enqueuer_serializes_date_in_data_field` — ensure the `occurred_at` ISO string (NOT a Date object) is what reaches pg-boss. Add assertion: the `queue.send` call argument's `payload.data.occurred_at` is `typeof === 'string'` and matches ISO-8601 regex. The plan already declares `occurred_at` as ISO string in payload sub-schemas (lib `.strict()`), but a careless caller could pass `new Date()` — Zod parse should catch it BEFORE send.

### EC-7: Race condition — endpoint DELETED between enqueue and delivery; worker resolves `null` from `getInternalById`

- **Affected task:** T3.1 (delivery worker handler)
- **Suggested test:** `test_handler_drops_job_when_endpoint_disappeared` — stub `repo.getInternalById` to return `null`; assert handler throws a non-retriable error (NOT a generic Error that would trigger retries against null forever). Also assert `repo.markFailed` is NOT called (no row to update — endpoint cascade-deleted the deliveries too).

### EC-8: Audit endpoint `?endpoint_id=` filter with non-existent id — 200 + empty list vs 404 — plan defaults to empty list, test the boundary

- **Affected task:** T4.2 (`webhook-deliveries.ts`)
- **Suggested test:** `test_audit_endpoint_filter_unknown_returns_empty_list_not_404` — assert `GET /v1/webhook_deliveries?endpoint_id=wh_does_not_exist` returns 200 with `{items: [], next_cursor: null}`. This protects the listed plan default in Unresolved Questions #1 from regressing.

### EC-9: Integration test (T6.1) flakiness — receiver server `listen(0)` may race against the first webhook job poll (worker polls every 2s)

- **Affected task:** T6.1
- **Suggested test:** Inside the integration test, after `recServer.listen(0, ...)` callback fires and BEFORE `POST /v1/documents/raw`, await one full pg-boss polling-interval (2.2s) to ensure the worker is in steady-state. Alternatively, use `boss.send` directly with `{startAfter: 0}` to bypass the polling cadence. Document the timing assumption in the test header comment.

## DOCUMENT

### EC-10: At-least-once delivery semantics — receivers MUST be idempotent

- **Accepted risk:** If `repo.markDelivered(deliveryId)` fails (DB hiccup) AFTER the receiver returned 2xx, pg-boss retries the job. The receiver gets the same payload twice. This is INHERENT to webhook delivery systems (Stripe, Slack, GitHub all expose at-least-once). Documenting it in `expected.md` for s006 + consumer-guide artifact is sufficient; over-engineering with two-phase commit is out of scope per ADR D3 / Unbreakable Rule 11 (YAGNI).

### EC-11: No authentication on `/v1/webhook_endpoints` CRUD endpoints — anyone with HTTP access can register endpoints

- **Accepted risk:** Same gap exists across collections / documents / retrievals / answers endpoints in the MVP. Addressed by the cross-cutting `r4-api-auth-baseline` backlog slice. Adding endpoint-specific auth in this slice would diverge from the workspace-wide pattern. Surface in Drawbacks #8 (NEW) + CHANGELOG note.

### EC-12: `enqueueWebhookDelivery` fan-out is synchronous and linear — N active endpoints = N sequential DB writes + N pg-boss sends

- **Accepted risk:** For v1 with ≤ tens of endpoints per tenant, the latency cost (a few ms per endpoint) is negligible compared to the underlying ingest work. If a tenant ever reaches hundreds of endpoints, the handler's response time degrades. Acceptable trade-off for v1; future slice can introduce batched enqueue OR async fan-out via a "fan-out worker" job. Surface in Drawbacks #8 alternative.

### EC-13: `webhook_endpoints.collection_pattern` column persists user input but is NOT consulted at emission time

- **Accepted risk:** Stated in Unresolved Questions #1. Documented default: persist-but-ignore-for-v1. Receivers MUST understand they get ALL events for ALL collections their endpoint is registered against; filtering on their side is the v1 workaround. Future slice can add server-side filtering via simple glob match (`collection_pattern: 'docs-*'` etc.).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 (signing) | 1 | 1 (EC-3) | 0 | 0 |
| T1.2 (queue.ts) | 0 | 0 | 0 | 0 |
| T1.3 (sender) | 1 | 0 | 1 (EC-5) | 0 |
| T1.4 (enqueuer) | 2 | 0 | 1 (EC-6) | 1 (EC-12) |
| T2.1/T2.2 (repo) | 1 | 1 (EC-1 shared) | 0 | 0 |
| T3.1 (delivery worker) | 1 | 0 | 1 (EC-7) | 1 (EC-10) |
| T3.2 (worker.ts ext) | 1 | 1 (EC-4) | 0 | 0 |
| T4.1 (CRUD handlers) | 1 | 1 (EC-1 shared) | 0 | 1 (EC-11) |
| T4.2 (audit handler) | 1 | 0 | 1 (EC-8) | 0 |
| T5.1 (collections emit) | 0 | 0 | 0 | 0 |
| T5.2 (server.ts wire) | 1 | 1 (EC-2) | 0 | 0 |
| T6.1 (integration) | 1 | 0 | 1 (EC-9) | 0 |
| T6.2/T7.x | 1 | 0 | 0 | 1 (EC-13) |
| **Total** | **13** | **4** | **5** | **4** |

**Verdict:** PLAN NEEDS ADJUSTMENT — 4 MUST FIX items require plan v1.1 absorption (the SSRF one is critical; the DLQ-creation one breaks sub-goal 6; the timingSafeEqual one breaks receiver examples; the `document.deleted` ambiguity must be resolved one way or the other). SHOULD TEST items fold into existing TDD sections of T1.3/T1.4/T3.1/T4.2/T6.1. DOCUMENT items go into Drawbacks & Risks (extend with #8 SSRF/auth + #9 at-least-once + #10 fan-out + #11 collection_pattern) OR Unresolved Questions.
