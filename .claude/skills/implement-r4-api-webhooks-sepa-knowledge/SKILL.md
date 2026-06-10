---
name: implement-r4-api-webhooks-sepa-knowledge
description: Plan-specific knowledge layer for the SEPA agent on r4-api-webhooks implementation. Hydrates Goal, ADRs, edge cases, and project rules relevant to webhook signing (HMAC-SHA256), pg-boss queue with DLQ, in-process receiver test pattern, and DIP boundaries. Used by SEPA via the Skill tool when it needs current community knowledge on TDD, SOLID, DRY, or design patterns. Generated 2026-06-08.
---

# SEPA Knowledge — r4-api-webhooks

Paired knowledge skill for the SEPA agent `implement-r4-api-webhooks-sepa`. The SEPA invokes this Skill via `Skill` tool when it needs domain best-practices refresh on TDD / SOLID / Clean Code / DRY / wiring discipline, OR plan-specific recall.

## Plan goal (verbatim)

> "Enable `looprag-api` consumers to register an HTTP receiver via `POST /v1/webhook_endpoints` and start receiving `document.created` events so that, after `POST /v1/documents/raw` succeeds, the registered receiver sees one POST with `header[x-loopscale-webhook-signature] = t=<unix>&s=<hex>` whose body verifies against the endpoint's secret via HMAC-SHA256 within ≤ 5 seconds, measured by `packages/api/tests/integration/webhooks-document-created.integration.test.ts` returning GREEN against real pgvector + real pg-boss + an in-process ephemeral receiver."

## ADR summary table

| ID | Decision | Why rejected alternatives |
|---|---|---|
| D1 | Inngest HMAC-SHA256 scheme verbatim; per-endpoint secret; raw body bytes (no canonicalize); ±5min Math.abs replay; constant-time compare | HKDF rejected (Inngest itself doesn't); JCS canonicalize rejected (dep + foot-gun); per-deploy key rejected (multi-tenant); self-rolled rejected (auditability) |
| D2 | Reuse pg-boss instance + first-class DLQ via `deadLetter` option; send-options retry config | BullMQ rejected (no first-class DLQ; Redis dep); custom Postgres-poll rejected (Rule 9); inline HTTP delivery rejected (latency coupling) |
| D3 | Polling-based emission (enqueue + worker, 2s poll); never synchronous in user request | Sync delivery rejected (latency coupling); Redis pub-sub rejected (second queue infra); custom outbox rejected (pg-boss IS the outbox) |
| D4 | Zero new runtime deps — node:crypto.createHmac + Node 20 fetch + AbortSignal.timeout | hash.js / cross-fetch / canonicalize rejected (Inngest needs them for edge-runtime portability we don't target); undici rejected pre-emptively (YAGNI) |
| D5 | Wiring triad pillar (c) runtime metric DEFERRED via ADR; pillars (a) + (b) non-negotiable | Block slice on OTel rejected (R2.4 dep); hand-roll counter rejected (conflicts with OTel adoption) |
| D6 | `WebhookSender` + `Clock` as new injectable interfaces | Inject raw fetch + Date.now everywhere rejected (verbose mocking); single `WebhookDeps` aggregate rejected (couples sender + clock) |
| D7 | Reuse `WebhookDeliveryWriter` — EXTEND, don't replace; preserve LSP | Replace with fatter interface rejected (breaks 3 callers + 6 tests); skip enqueue + poll directly rejected (duplicates pg-boss) |

## Edge cases absorbed (from /edge-case-plan)

**MUST FIX (auto-injected into plan):**

- EC-1 SSRF — endpoint URL validator must block RFC1918 / loopback / link-local / cloud metadata IPs at registration + delivery (TOCTOU re-check). Reuse `packages/api/src/server/lib/url-safety.ts` pattern from rc.11.
- EC-2 DLQ queue creation — `boss.createQueue('webhook_delivery_dlq')` MUST run BEFORE `boss.work(...)` AT BOOT in `server.ts`.
- EC-3 `timingSafeEqual` length guard — `verifyWebhookSignature` MUST check `rcvd.length === expected.length` BEFORE calling timingSafeEqual (else RangeError).
- EC-4 `document.deleted` emission — verify in T0.1 whether `DELETE /v1/documents/:id` handler exists; if YES wire emission, if NO mark as forward-compatible reserved event.

**SHOULD TEST (folded into TDD):**

- EC-5 sender uses `redirect: 'manual'` (no following 3xx — SSRF vector + receiver semantics)
- EC-6 enqueuer payload `occurred_at` MUST be ISO string (not Date object — pg-boss serialization)
- EC-7 delivery worker treats `null` from `repo.getInternalById` (endpoint cascade-deleted) as non-retriable
- EC-8 audit `?endpoint_id=` unknown returns 200 + empty list (NOT 404)
- EC-9 integration test awaits 2.2s for pg-boss polling steady-state

**DOCUMENT (acknowledged risks):**

- EC-10 at-least-once delivery — receivers MUST be idempotent (Stripe/Slack/GitHub semantics)
- EC-11 no auth on endpoints — addressed by `r4-api-auth-baseline` cross-cutting slice
- EC-12 enqueue fan-out is synchronous linear — acceptable for ≤ tens of endpoints per tenant
- EC-13 `collection_pattern` persisted but not consulted for v1 (filter logic deferred)

## Project rules relevant

- `.claude/rules/architecture.md § 2 (DIP)`
- `.claude/rules/architecture.md § Module hygiene` (≤500 LoC)
- `.claude/rules/testing.md § 2 Pyramid`
- `.claude/rules/code-quality-golden-rule.md`
- `.claude/rules/cycle-implement.md § Hard gates`

## Domain keywords (for WebSearch construction)

webhook signing, HMAC-SHA256 timing-safe compare, pg-boss retryBackoff retryDelayMax deadLetter, Hono port 0 in-process receiver, SSRF webhook validation, at-least-once delivery semantics, DIP composition root, TDD halt-loop discipline, wiring triad pillar (a) static caller.

## When the SEPA invokes this skill

- "Is HMAC-SHA256 with raw-body + ts the industry standard?" → cite the Inngest evidence in the blueprint; cross-reference Stripe/GitHub/Slack patterns (well-known).
- "Should the enqueuer batch?" → no, EC-12 documents the linear approach is acceptable for v1.
- "How do I avoid LSP violation extending WebhookDeliveryWriter?" → keep signature `recordStatusTransition({doc_id, from, to, at})` UNCHANGED; ADD behavior internally; verify 3 existing callers + 6 test assertions stay GREEN.
- "Can I use a forced no-op caller to satisfy wiring pillar (a)?" → NO. SEPA flags this as `[CRITICAL]` wiring-triad gaming.
