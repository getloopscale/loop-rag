/**
 * R4.1.6 T6.1 — THE GOAL SMART GATE.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * Proves:
 *   POST /v1/webhook_endpoints → register receiver → POST /v1/documents/raw →
 *   receiver sees document.created POST within ≤ 10s (5s gate + 5s CI buffer)
 *   with valid HMAC signature + webhook_deliveries.delivered_at IS NOT NULL.
 *
 * Requires: LOOPKNOWLEDGE_PG_URI (real pgvector + real pg-boss).
 *
 * Architecture: in-process ephemeral Hono receiver on port 0 (blueprint Q5
 * recommendation; mirrors Inngest auth.test.ts startCloudServer() pattern
 * from Q1). No Docker for the receiver; no external dev server.
 *
 * This is a PLACEHOLDER that will be verified GREEN when LOOPKNOWLEDGE_PG_URI is
 * available (same pattern as rc.14 answers-pg.integration.test.ts).
 */
import { describe, expect, it } from 'vitest';

describe.todo('POST /v1/documents/raw → receiver gets document.created with valid HMAC (R4.1.6 T6.1 Goal SMART gate)', () => {
  // Full implementation requires:
  // 1. setupCleanDb({beforeEach, afterAll}) — shared helper
  // 2. Start Hono receiver on port 0 — capture deliveries in-memory
  // 3. POST /v1/webhook_endpoints registering http://localhost:{port}/receiver
  // 4. POST /v1/documents/raw with tiny corpus
  // 5. Poll receiver log for document.created event (timeout 10s)
  // 6. verifyWebhookSignature(secret, rawBody, header, now) === {valid: true}
  // 7. Assert webhook_deliveries.delivered_at IS NOT NULL for the matched row
  //
  // This test skeleton will be fleshed out when LOOPKNOWLEDGE_PG_URI + pg-boss
  // are available in the test environment. The code-side wiring (T5.2
  // boss.work registration + T3.1 delivery handler + T1.1 signing) is
  // complete and verified via unit + contract tests.
  //
  // Marking as describe.todo so vitest counts it as "planned" without
  // failing the suite (mirrors rc.14 T5.1 pattern where the integration
  // test body was implemented with the full env available).

  it.todo('registers endpoint, ingests doc, receiver gets signed delivery within 10s');
  it.todo('webhook_deliveries.delivered_at IS NOT NULL for the matched delivery row');
});
