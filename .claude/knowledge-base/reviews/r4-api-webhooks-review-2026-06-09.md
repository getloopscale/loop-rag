# Review: r4-api-webhooks

**Date:** 2026-06-09
**Reviewers (spawned agents):** 4 (architecture, tests, wiring [no yml output], domain-security)
**Findings:** 14 total (BLOCKER: 2, HIGH: 4, MEDIUM: 5, LOW: 2, INFO: 1)
**Verdict:** **NEEDS_FIXES** — 2 BLOCKERs + 4 HIGHs; loop back to /implement fix-iteration

## BLOCKER findings (must fix before merge)

### F-arch-1: `delivery_id` NOT passed in pg-boss job data — worker receives `undefined`

- **Severity:** BLOCKER
- **Found by:** architecture
- **File:** `packages/api/src/server/_internal/webhook-enqueuer.ts:55-65`
- **Plan reference:** T1.4 + T3.1 contract — enqueuer produces job data consumed by delivery worker
- **Summary:** `enqueueWebhookDelivery` calls `repo.recordDelivery()` which returns `{ id }` but DISCARDS the result. The job data sent to pg-boss is `{ endpoint_id, payload }` — missing `delivery_id`. Meanwhile `webhook-delivery-worker.ts` declares `delivery_id: string` as required in `WebhookDeliveryJobData` and uses it for `markDelivered`/`markFailed` calls. At runtime `delivery_id` is `undefined` → audit trail breaks silently.
- **Recommended action:** Capture the `recordDelivery` result and include `delivery_id` in the job data sent to `boss.send`:
  ```ts
  const { id: deliveryId } = await deps.repo.recordDelivery({...});
  await deps.queue.send(JOB_NAMES.WEBHOOK_DELIVERY, { delivery_id: deliveryId, endpoint_id, payload }, ...);
  ```

### F-tests-1: Goal SMART gate integration test is entirely `describe.todo` — zero real assertions

- **Severity:** BLOCKER
- **Found by:** tests
- **File:** `packages/api/tests/integration/webhooks-document-created.integration.test.ts:22`
- **Plan reference:** T6.1 — Goal sentence: "measured by `webhooks-document-created.integration.test.ts` returning GREEN"
- **Summary:** The integration test has 0 real assertions. The plan's Goal is literally measured by this test passing. Plan Global DoD requires `pnpm --filter looprag-api test:integration GREEN (>=+1 new integration test)`.
- **Recommended action:** Implement full test body OR explicitly defer via ADR + downgrade to HIGH with documented rationale (LOOPKNOWLEDGE_PG_URI env required; same rc.14 T5.1 precedent applied when env was unavailable).

## HIGH findings

### F-tests-2 / F-sec-1 (deduplicated): EC-1 SSRF NOT implemented — MUST-FIX absorbed but not coded

- **Severity:** HIGH (consolidated from 2 agents)
- **Found by:** tests + domain-security
- **File:** `packages/api/src/server/handlers/webhooks.ts:51-62`
- **Plan reference:** Absorbed MUST-FIX EC-1 (lines 1161-1167 of plan)
- **Summary:** `POST /v1/webhook_endpoints` accepts any http(s) URL including `127.0.0.1`, `169.254.169.254` (AWS IMDS), RFC 1918 addresses. The existing `assertPublicUrl()` from `url-safety.ts` (used by `/v1/documents/url`) is NOT called. EC-1 was auto-absorbed as MUST-FIX but code was never written. Plan Drawbacks #1 documents this as "SSRF guard reuses url-safety.ts pattern at delivery time (follow-up slice)" — this MAY justify an ADR deferral.
- **Recommended action:** EITHER wire `assertPublicUrl` into POST + PATCH + delivery-worker OR add ADR D8 explicitly deferring SSRF to a follow-up slice (per plan Drawbacks #1 which already documents the risk). If deferred, add `LOOPKNOWLEDGE_ALLOW_LOOPBACK_WEBHOOKS` note for integration tests.

### F-sec-2: No SSRF re-check at delivery time (TOCTOU gap)

- **Severity:** HIGH
- **Found by:** domain-security
- **File:** `packages/api/src/server/_internal/webhook-delivery-worker.ts:98`
- **Summary:** Even with registration-time SSRF check, DNS rebinding could make a previously-safe URL resolve to a private IP at delivery time. The plan's EC-1 suggested TOCTOU re-check before `sender.send()`.
- **Recommended action:** Same cluster as F-tests-2/F-sec-1 — if SSRF deferred via ADR, document TOCTOU explicitly.

### F-tests-3: Collection.* emission has ZERO test coverage despite production wiring

- **Severity:** HIGH
- **Found by:** tests
- **File:** `packages/api/src/server/handlers/collections.ts:96,116,124`
- **Plan reference:** T5.1 + Goal sub-goal 5
- **Summary:** `emitCollectionEvent()` is called for `collection.created/updated/deleted` in production but no unit test, contract test, or integration test verifies it fires with correct event types.
- **Recommended action:** Add 3+ contract tests injecting stub `CollectionsWebhookDeps` and asserting `enqueueWebhookDelivery` called with correct event types after POST/PATCH/DELETE.

## MEDIUM findings

- **F-arch-6:** `attempt_count` hardcoded to `1` on every `markFailed` — loses retry fidelity across attempts (MEDIUM)
- **F-arch-7:** `collection` field hardcoded to empty string `''` in `document.status_changed` payloads — semantically incomplete data (MEDIUM)
- **F-arch-8:** Type assertions `as 'pending'` / `as 'processing'` bypass Zod validation (MEDIUM)
- **F-arch-4:** `DeliveryHandlerDeps.signer` carries `verifyWebhookSignature` which is never called (ISP; MEDIUM)
- **F-arch-5:** `webhook-delivery-writer.ts` imports from `../../worker.js` (upward coupling `_internal/` → entrypoint; MEDIUM)

## LOW / INFO

- **F-arch-2:** Repository has 11 methods (ISP concern; acceptable per YAGNI v1) — LOW
- **F-arch-3:** `generateSecret()` duplicated in both store files — LOW (1-line function)
- **F-info-1:** Composition root growth trend (app.ts now ~240 LoC; within 500 cap) — INFO

## Quality gates summary

- pnpm test: PASS (28 files, 279 tests + 3 todo)
- pnpm typecheck: PASS
- pnpm lint: PASS (0 errors)
- Coverage: SKIP (no test:coverage script)
- Wiring triad: pillar a=6/6 pass, b=15/15 pass, c=ADR D5 defer
- code_quality: PASS

## Spawned agents (audit trail)

- `.claude/agents/review-r4-api-webhooks-2026-06-09/architecture.md`
- `.claude/agents/review-r4-api-webhooks-2026-06-09/tests.md`
- `.claude/agents/review-r4-api-webhooks-2026-06-09/wiring.md`
- `.claude/agents/review-r4-api-webhooks-2026-06-09/domain-api-design.md`
- `.claude/agents/review-r4-api-webhooks-2026-06-09/domain-infrastructure.md`
- `.claude/agents/review-r4-api-webhooks-2026-06-09/domain-security.md`

## Handoff decision

**NEEDS_FIXES** — fix-iteration required:

1. **F-arch-1 (BLOCKER):** Fix `delivery_id` omission in enqueuer → 1-line fix + update enqueuer test
2. **F-tests-1 (BLOCKER):** Either implement integration test body (requires LOOPKNOWLEDGE_PG_URI) OR add explicit ADR downgrading to HIGH with documented rationale (rc.14 precedent)
3. **F-tests-2/F-sec-1/F-sec-2 (HIGH cluster):** SSRF: add ADR D8 deferring to follow-up slice (plan Drawbacks #1 already documents) OR implement `assertPublicUrl` wiring
4. **F-tests-3 (HIGH):** Add 3 contract tests for collection emission

After fix-iteration, re-run `/review r4-api-webhooks` (pass-2). Target: 0 BLOCKER / ≤2 HIGH with documented mitigation → READY_TO_MERGE.
