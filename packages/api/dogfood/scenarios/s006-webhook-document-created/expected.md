# s006 — Webhook Document Created (R4.1.6)

> Dogfood scenario for the `document.created` → `webhook_delivery` flow.
> `scenario.ts` ships in a follow-up (mirrors rc.14 s004 precedent).

## Sub-cases

| # | Sub-case | Assertion |
|---|---|---|
| 1 | Register webhook endpoint via POST `/v1/webhook_endpoints` | 201 + body contains `id: wh_*` + `secret: <base64url>` (returned ONCE) |
| 2 | Ingest a document via POST `/v1/documents/raw` | 202 + body contains `id: doc_*` |
| 3 | Ephemeral receiver gets `document.created` POST within 5s | Received body parses as `WebhookPayloadSchema` with `event_type: 'document.created'` |
| 4 | Signature `x-loopscale-webhook-signature: t=<unix>&s=<hex>` is valid | `verifyWebhookSignature(secret, body, header, now)` returns `{valid: true}` |
| 5 | `webhook_deliveries` row exists with `delivered_at IS NOT NULL` | SQL query against `LOOPKNOWLEDGE_PG_URI` returns 1 row for the matching endpoint_id |
| 6 | DLQ scenario (receiver returns 503 persistently) | After `retryLimit` attempts, job moves to `webhook_delivery_dlq` queue; `delivered_at` remains NULL |

## Verdict matrix

| All pass | Partial (1-5 pass, 6 skip) | Fail |
|---|---|---|
| `DOGFOOD_PASS` | `DOGFOOD_PASS_WITH_CAVEATS` (DLQ sub-case requires sustained failure simulation) | `DOGFOOD_REGRESSION` or `DOGFOOD_BLOCKED` |

## Deferred dependencies

- **Gold corpus**: s003 seeds the collection + documents; s006 reuses or creates its own mini-corpus.
- **`DOGFOOD_USD_CAP`**: no OpenAI cost for webhook delivery — the stub embedder seeds chunks; delivery is HTTP-only.
- **Consumer-guide artifact**: receiver-side HMAC verification example ships with the consumer-guide doc (follow-up slice).
- **`scenario.ts` implementation**: placeholder only in this commit; `scenario.ts` ships when the runner supports webhook-flow scenarios.
