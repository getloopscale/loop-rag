# Blueprint: r4-api-webhooks — Webhook delivery system (HMAC + retry + DLQ)

> **Version 1.0** — synthesizes how three SOTA TypeScript/Node delivery systems (Inngest, BullMQ, pg-boss) shape webhook signing, HTTP delivery, exponential retry, and DLQ persistence patterns. Informs `/to-plan r4-api-webhooks` (R4.1.6 — `POST/GET/DELETE /v1/webhook_endpoints`, `GET /v1/webhook_deliveries`, plus a background delivery worker emitting `document.*` + `collection.*` events with HMAC-signed payloads).

**Slug:** `r4-api-webhooks`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-webhooks-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-07 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

R4.1.5 Answers shipped as `v0.0.0-rc.14`. R4.1.6 Webhooks needs to (a) expose CRUD for `webhook_endpoints`, (b) emit `document.*` + `collection.*` events as HMAC-signed HTTP deliveries, (c) handle retry/backoff with DLQ via `webhook_deliveries.delivered_at IS NULL`. Existing pieces: lib `packages/rag/src/core/webhook/` Zod schemas, DB tables `webhook_endpoints` + `webhook_deliveries`, `WebhookDeliveryWriter` interface in `packages/api/src/worker.ts` writing delivery rows on document status transitions. Missing: HTTP delivery worker, HMAC signing, retry/backoff math, collection-event emission, four CRUD endpoints.

## Objective

How should `POST/GET/DELETE /v1/webhook_endpoints` + the background HTTP delivery worker be shaped to sign payloads verifiably, deliver via pg-boss with retry/backoff/DLQ, emit lifecycle events at the right point, and be integration-testable against a real receiver without flake — borrowing what from Inngest/BullMQ/pg-boss and rejecting what?

---

## Coverage Corner 1 — Integration Tests

### Inngest — auth.test.ts (signature creation + verification)

**Fixture pattern:** `startCloudServer()` helper (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:25-62`) starts an HTTP server on a kernel-assigned port via `server.listen(0, ...)` (line 50) and exposes a Hono-style `serve()` handler. Address captured from `(server.address() as AddressInfo).port` (line 52). `cleanup` registered as `afterEach` (line 15-18) to close the server. This is exactly the same pattern we need for `s006-webhook-document-created` dogfood scenario (Hono receiver on port 0, no Docker dependency).

**Determinism:** signing tests do NOT use fake timers. Real clock via `Math.round(Date.now() / 1000)` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:79,160`). To test signature-check logic INDEPENDENTLY from timestamp-expiry logic, the "incorrect signature" test uses a current `ts` paired with a zeroed signature `"0".repeat(64)` (line 160-161) — clever isolation that we should adopt.

**Test-case shape (per HTTP method):**

| Method | Test name | Fixture | Status | Body checked? | Citation |
|---|---|---|---|---|---|
| GET | "correct signature" | empty body signed with `signWithHashJs("", signingKey, ts)` | 200 + JSON `{authentication_succeeded: true, mode: "cloud"}` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:75-102` |
| GET | "no signature" | no `x-inngest-signature` header | 401 + `{message: "Unauthorized"}` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:104-118` |
| POST | "no body" | POST with no body, no signature | 401 + `{message: "Unauthorized"}` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:122-136` |
| POST | "no signature" | POST with body but no signature | 401 + `{message: "Unauthorized"}` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:138-153` |
| POST | "incorrect signature" | `t=${ts}&s=${"0".repeat(64)}` — well-formed, wrong | 401 | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:155-178` |
| PATCH | "no signature" | (method-not-allowed precedes auth check) | **405** + `{message: "Method not allowed"}` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:181-196` |
| PUT | "correct signature" | in-band sync exercise | 200 + headers include `x-inngest-sync-kind: "in_band"` | yes | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:198-235` |

**Header assertion helper:** `getInngestHeaders(headers)` filters response headers to `x-inngest-*` only (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:64-72`) — avoids brittle equality on Node-emitted `Date`/`Connection` headers. Pattern directly applicable: our test should filter `x-loopscale-webhook-*` headers when asserting response/request shape.

**Signing-key fixture:** hardcoded `"signkey-test-1234567890"` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:9`). The `signkey-test-` prefix indicates a key-version-prefix scheme (test vs prod) — relevant to EC-7 (Inngest is NOT pure HMAC, see Q6).

**Anti-flakiness pattern observed:** the test asserts `expect.any(String)` for the response's outgoing signature (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:100`) rather than computing the expected signature — acknowledges signature is timestamp-dependent. We should mirror this for any test asserting that our receiver got a *valid* signature without computing the exact value.

### pg-boss — retryTest / failureTest / completeTest

**Fixture pattern:** every test starts a fresh boss via `ctx.boss = await helper.start(ctx.bossConfig)` against the `ctx.schema` isolation key (`.claude/knowledge-base/references/pg-boss/test/retryTest.ts:9`). Real Postgres, real pg-boss instance, plain Vitest (`import { expect, it } from 'vitest'` on line 1). NO mocks, NO fake-timers — uses `delay(ms)` (from `../src/tools.ts`) for sleeps. This is exactly the pattern our integration-test for the webhook delivery worker should follow: real `LOOPKNOWLEDGE_PG_URI` + real pg-boss + a `delay()` to let the worker poll.

**Test-case inventory + retry options observed:**

| File | Test name | Job options exercised | Citation |
|---|---|---|---|
| retryTest.ts | "should retry a job that didn't complete" | `{ expireInSeconds: 1, retryLimit: 1 }` | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:8-22` |
| retryTest.ts | "should retry a job that failed" | `{ retryLimit: 1 }` + explicit `boss.fail(...)` | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:24-36` |
| retryTest.ts | "should retry with a fixed delay" | `{ retryLimit: 1, retryDelay: 1 }` | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:38-56` |
| retryTest.ts | "should retry with a exponential backoff" | `{ retryLimit: 4, retryDelay: 2, retryBackoff: true }` | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:58-74` |
| retryTest.ts | "should limit retry delay with exponential backoff" | `{ retryLimit: 4, retryDelay: 1, retryBackoff: true, retryDelayMax: 3 }` — caps per-attempt delay | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:76-103` |
| retryTest.ts | "should mark a failed job to be retried" | `{ retryLimit: 0 }` + `boss.retry()` API → state becomes `'retry'` | `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:105-116` |
| failureTest.ts | "dead letter queues are working" | `createQueue(dlq)` + `createQueue(main, { deadLetter: dlq })` + `{ retryLimit: 0 }` — first-class DLQ via queue redirect | `.claude/knowledge-base/references/pg-boss/test/failureTest.ts:197-216` |
| failureTest.ts | "should fail active jobs in a worker during shutdown" | `{ retryLimit: 1 }` + 4s in-flight work + shutdown midway | `.claude/knowledge-base/references/pg-boss/test/failureTest.ts:218-234` |
| completeTest.ts | "should store job output in job.output from complete()" | `boss.complete(schema, id, { output })` → readback via `getJobById` | `.claude/knowledge-base/references/pg-boss/test/completeTest.ts:42-61` |
| completeTest.ts | "should store job error in job.output from fail()" | `boss.fail(schema, id, { error })` → readback via `getJobById` | `.claude/knowledge-base/references/pg-boss/test/completeTest.ts:62-81` |

**Key insights for our slice:**

1. **pg-boss has first-class DLQ via `createQueue(name, { deadLetter: dlqName })`** (`.claude/knowledge-base/references/pg-boss/test/failureTest.ts:202-203`). When `retryLimit` is exhausted, the job MOVES to the named DLQ queue automatically. **Recommendation:** we do NOT need a separate `webhook_dead_letters` table. Use pg-boss's `deadLetter` queue named `loopscale_webhook_delivery_dlq` and persist the row in `webhook_deliveries` with `delivered_at IS NULL AND attempts >= max` — the predicate matches what pg-boss leaves behind.

2. **Per-job retry config** (`retryLimit`, `retryDelay`, `retryBackoff`, `retryDelayMax`) is sent via `send()` options (`.claude/knowledge-base/references/pg-boss/test/retryTest.ts:69,87-92`). We can configure per-`webhook_endpoint` retry policy by snapshotting the endpoint's policy into `send()` options at enqueue time (avoids future schema migration).

3. **`boss.complete(...)` / `boss.fail(...)` accept an `{ output | error }` payload** (`.claude/knowledge-base/references/pg-boss/test/completeTest.ts:42-81`) stored on `job.output`. Our delivery worker should call `boss.complete(jobId, { statusCode, responseHeaders, body: truncated })` on 2xx and `boss.fail(jobId, { statusCode, errorClass, message })` on non-2xx — gives us the audit trail for free without a custom `webhook_deliveries.last_response` column.

4. **`expireInSeconds`** (`.claude/knowledge-base/references/pg-boss/test/retryTest.ts:11`) → critical for transient infra failures: if the worker crashes mid-delivery, the job is reclaimed after `expireInSeconds`. **Recommendation:** set `expireInSeconds: max_http_timeout * 1.5` so a stuck `fetch()` cannot livelock a delivery.

5. **State machine names confirmed:** `'retry'` (line 114) is a first-class state. We do NOT invent our own `webhook_deliveries.status` enum; we read pg-boss's job state and reflect it.

---

## Coverage Corner 2 — Dependencies

### Inngest — runtime deps used in signing + HTTP paths (Q3)

**Inngest version inspected:** `inngest@4.5.0` (`.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:3`).

**Deps actually imported by signing/HTTP code paths** (filtered per EC-5):

| Dependency | Version range | Purpose | Where imported | Node-native or 3rd-party | Citation |
|---|---|---|---|---|---|
| `hash.js` | `^1.1.7` | Pure-JS SHA-256 implementation; used inside `signWithHashJs` and friends | `helpers/net.ts`, `helpers/strings.ts`, `helpers/deterministicId.ts`, `components/ExperimentStrategies.ts`, `components/execution/engine.ts` | 3rd-party (edge-runtime fallback) | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:62`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:2` |
| `canonicalize` | `^1.0.8` | JCS canonicalization (RFC 8785) for deterministic JSON serialization before signing | `helpers/net.ts` (top of file) | 3rd-party | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:60`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:1` |
| `cross-fetch` | `^4.0.0` | `fetch` polyfill across Node 16/older + browsers | `api/api.ts`, `test/helpers.ts` (`type` import only in api.ts) | 3rd-party (Node-older fallback) | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:61`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/api/api.ts:1` |

Inngest ALSO uses `subtle.importKey` from Web Crypto API where available (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:80`) — falls back to `hash.js` when Web Crypto absent. **Notably absent: NO `node:crypto`** — because Inngest's SDK must run in Cloudflare Workers, Deno, Bun, edge runtimes where `node:crypto` is not guaranteed.

**Recommendation for our slice (we target Node 20+ ONLY per `CLAUDE.md`):**

- **ZERO new runtime deps.** Use `node:crypto.createHmac('sha256', secret).update(body).digest('hex')` directly — `hash.js` is unnecessary for our target runtime profile.
- **Use Node 20 native `globalThis.fetch`** — no `cross-fetch` polyfill needed.
- **Skip `canonicalize`** — instead of canonicalizing JSON then signing, sign the EXACT raw bytes our worker POSTs (the serialized body buffer). The receiver verifies against the raw body they receive. This avoids the JCS spec dependency and the "canonicalization must match exactly between sender and receiver" foot-gun. Trade-off: receivers MUST verify against the raw body they read from the request stream, not a re-serialized parse — document this in the consumer guide (slice-internal scope).
- **Justification per Unbreakable Rule 9:** we are NOT reinventing HMAC (we use `node:crypto`). We are NOT reinventing HTTP (we use Node 20 `fetch`). We are choosing the smallest dependency surface that meets the requirement.

### pg-boss — option surface for retry/backoff/expiration/DLQ (Q4)

**⚠️ EC-1 VERSION DRIFT CONFIRMED.** Clone version: `pg-boss@12.18.2` (`.claude/knowledge-base/references/pg-boss/package.json`). Installed in our monorepo: `pg-boss@^10.4.2` (`packages/api/package.json`). MAJOR-version gap (10 → 12) — every option below MUST be cross-checked against the v10 docs before adoption. The slice plan (`/to-plan r4-api-webhooks`) MUST decide either: (a) upgrade to pg-boss 12 for parity with this discovery, OR (b) treat this blueprint as a STRUCTURAL guide while validating exact field names against v10 type defs at implementation time.

**Option table — declared in pg-boss 12.18.2 (verified for v12; check installed v10 before adoption):**

| Option | Type | Default | Constraint (from attorney.ts) | Maps to / purpose | Citation |
|---|---|---|---|---|---|
| `expireInSeconds` | `number` | `900` (15 min) | `>= 1` AND `< MAX_EXPIRATION_HOURS` | Worker timeout — if a job stays in `active` beyond this, monitor reclaims it (failed → retry) | `.claude/knowledge-base/references/pg-boss/src/types.ts:115-118`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:269-272` |
| `retentionSeconds` | `number` | `1209600` (14 days) | not asserted by attorney here | How long a `created` or `retry` job is retained before deletion | `.claude/knowledge-base/references/pg-boss/src/types.ts:119-124` |
| `deleteAfterSeconds` | `number` | `604800` (7 days); `0` = never | not asserted | Retention after completion — gives us a free audit window for `webhook_deliveries` | `.claude/knowledge-base/references/pg-boss/src/types.ts:125-130` |
| `retryLimit` | `number` | `2` | integer >= 0 | Max retries before failure → DLQ (if `deadLetter` set) | `.claude/knowledge-base/references/pg-boss/src/types.ts:131-136`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:277` |
| `retryDelay` | `number` (seconds) | `0` | integer >= 0 | Fixed delay between retries (when `retryBackoff: false`) | `.claude/knowledge-base/references/pg-boss/src/types.ts:137-141`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:276` |
| `retryBackoff` | `boolean` | `false` | strict boolean | Switches to exponential backoff formula (see below) | `.claude/knowledge-base/references/pg-boss/src/types.ts:142-155`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:278` |
| `retryDelayMax` | `number` (seconds) | no limit | integer >= 0; **ONLY valid when `retryBackoff: true`** (attorney enforces) | Caps the exponential growth — critical to avoid 24h+ delays on persistent receiver failures | `.claude/knowledge-base/references/pg-boss/src/types.ts:156-160`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:279-280` |
| `heartbeatSeconds` | `number` | NULL (disabled) | `>= 10` | Worker heartbeat for long jobs — monitor reclaims if heartbeat missed | `.claude/knowledge-base/references/pg-boss/src/types.ts:161-166` |
| `deadLetter` | `string` (queue name) | none | `assertObjectName` validates | DLQ redirect — job moves here when retries exhausted | `.claude/knowledge-base/references/pg-boss/src/types.ts:188`, `.claude/knowledge-base/references/pg-boss/src/attorney.ts:16-19` |

**Exponential backoff formula (documented in JSDoc, v12.18.2):**

```
delay = Math.min(
  retryDelayMax,
  retryDelay * (2 ** Math.min(16, retryCount) / 2 + 2 * Math.min(16, retryCount) / 2 * Math.random())
)
```

Notable:
- `Math.min(16, retryCount)` caps the exponent — after 16 retries it stops growing
- The `* Math.random()` term adds jitter (good — avoids thundering-herd retries against the same flaky receiver)
- `retryDelayMax` is the absolute ceiling (overrides the formula)
- `retryDelay` is the base unit; with `retryDelay: 2, retryDelayMax: 3600`, attempt N delay grows ~`2 * 2^N` until 3600s ceiling

Citation: `.claude/knowledge-base/references/pg-boss/src/types.ts:149-152`.

**Recommendations for our slice (pending v10 confirmation):**

1. **Per-webhook-endpoint retry policy** persisted on `webhook_endpoints` (e.g., columns `retry_limit`, `retry_delay_seconds`, `retry_delay_max_seconds`, `retry_backoff_enabled`); snapshot into `send()` options at enqueue (avoids future schema migration when policy changes).
2. **Defaults aligned with the gate** (`delivered_within_5s_hmac_valid` per ROADMAP § R4.1.6): `retryLimit: 5`, `retryDelay: 2`, `retryBackoff: true`, `retryDelayMax: 300` (5min ceiling). For the FIRST attempt the gate fires within 5s naturally; if retries kick in, the ceiling prevents weeklong stuck jobs.
3. **`expireInSeconds: 60`** — our HTTP timeout per attempt is ~15s; 60s allows for 4× safety margin without bigger livelock window.
4. **`deadLetter: 'loopscale_webhook_delivery_dlq'`** — first-class pg-boss DLQ (Q2 confirmed pattern). NO new table needed; `webhook_deliveries.delivered_at IS NULL AND attempts >= max` is the DLQ predicate against our table.
5. **`deleteAfterSeconds: 604800`** (7 days) — matches the audit window expected by `GET /v1/webhook_deliveries`. Keep default.
6. **Skip `heartbeatSeconds`** — webhook delivery is single-HTTP-call, not long-running; heartbeats add complexity for no gain (YAGNI).

---

## Coverage Corner 3 — Tools

### Inngest — local-dev story (Q5; EC-6 absorbed)

**Inquiry result:** Inngest's SDK repo has **NO Docker** (no `docker-compose.y*ml` anywhere under root or examples), **NO Makefile**. Local dev relies on:

| Asset | Purpose | Citation |
|---|---|---|
| `flake.nix` | Nix shell pinning Node 24 + corepack for reproducible Node/pnpm | `.claude/knowledge-base/references/inngest-js/flake.nix:1-40` |
| `.devcontainer/devcontainer.json` | VS Code Codespace image (Universal:2) + Volta for Node mgmt — IDE convenience, not webhook testing | `.claude/knowledge-base/references/inngest-js/.devcontainer/devcontainer.json:1-30` |
| `pnpm dev` (SDK package) | Vitest watch + Biome lint watch for the SDK source | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json` (`scripts.dev`) |
| `tsx index.ts` (examples) | Boots an Express server on port 3000 with `app.use('/api/inngest', serve({client, functions}))` — the example acts as the RECEIVER of Inngest's webhooks | `.claude/knowledge-base/references/inngest-js/examples/framework-express/index.ts:1-19`, `.claude/knowledge-base/references/inngest-js/examples/framework-express/package.json:6-9` |
| External: `npx inngest-cli@latest dev` | The SENDER side — runs a LOCAL Inngest dev server that POSTs signed webhooks to the example's `/api/inngest` endpoint. **NOT in this repo** — separate binary downloaded on demand. | (referenced in `.claude/knowledge-base/references/inngest-js/examples/framework-express/README.md`) |

**Critical divergence from our use case (EC-6 LOCKED):** Inngest's "local-dev story" presupposes their external `inngest-cli dev` server as the SENDER. The SDK example is the RECEIVER half only. For us:

- We are the SENDER (delivery worker fires HTTP POST with HMAC).
- The CONSUMER is the receiver (third party — not in our codebase).
- Our integration test + dogfood scenario (s006) MUST stand up BOTH halves in-process — there is no `looprag-cli dev` server to download.

**Recommendation for `s006-webhook-document-created` dogfood scenario:**

- Start the API server in-process via the existing `@hono/node-server` `serve({port: 0, ...})` pattern already established in `packages/api/dogfood/runner.ts` (per `cycle-dogfood-run` SoT).
- Start an EPHEMERAL RECEIVER on a second port=0 — borrow the `startCloudServer()` pattern from Inngest (Q1, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:25-62`): create a tiny Hono app that captures POSTs to `/webhook-receiver` into an in-memory log, then `server.listen(0, ...)` + capture `(address as AddressInfo).port`.
- The scenario script:
  1. Boots both servers, captures both ports
  2. `POST /v1/webhook_endpoints` registering `http://localhost:{receiverPort}/webhook-receiver` with the 8 event types of interest
  3. `POST /v1/documents/raw` to trigger `document.created`
  4. Polls the in-memory receiver log for the expected event (timeout 5s — matches the slice gate)
  5. Verifies HMAC signature against the captured raw body using the secret from the response of step 2
  6. Asserts `webhook_deliveries.delivered_at IS NOT NULL` for the corresponding row
  7. Cleans up: closes both servers, optionally drops the test database schema
- NO Docker for the receiver (we already have docker-compose for pgvector); NO external CLI dependency; the scenario runs end-to-end on a developer laptop with only `OPENAI_API_KEY` exported.

**Anti-pattern to avoid:** copying Inngest's "two separate processes you manually launch" pattern. That works for SDK consumers because they have IDE convenience tools; our dogfood runner needs a single command (`pnpm --filter looprag-api dogfood-run`).

---

## Coverage Corner 4 — Techniques

### Inngest HMAC scheme — full specification (Q6; EC-7 resolved as TRUE HMAC)

**EC-7 RESOLUTION:** Inngest's scheme IS HMAC-SHA256, **not** HKDF or PBKDF2 key derivation. The `signkey-test-` / `signkey-prod-` prefix is a STRING CONVENTION removed before HMAC (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:58,76` — `removeSigningKeyPrefix(signingKey)`), not a derivation function. We can adopt the scheme directly without rebranding cryptography.

**Algorithm:** HMAC-SHA256.

- Native path (Web Crypto API): `subtle.sign("HMAC", cryptoKey, encoded + ts)` — `cryptoKey` is `importKey("raw", encodedKey, {name:"HMAC", hash:"SHA-256"}, false, ["sign"])`. Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:69-99`.
- Fallback (hash.js): `hmac(sha256, key).update(encoded).update(ts).digest("hex")` — byte-equivalent to single update of `encoded + ts` (HMAC streaming concatenation property). Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:47-64`.

**Signed material:** `canonicalize(body_json) + timestamp_seconds_str` (JSON case) OR `raw_string_body + timestamp_seconds_str` (string case). Timestamp is appended AFTER body, joined with NO separator. Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:93,60-61`.

**Header name:** `x-inngest-signature` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/consts.ts:177`).

**Header format:** `t=<unix_seconds>&s=<hex_signature>` — URLSearchParams-encoded. Generated by `getResponseSignature`: ``return `t=${now}&s=${mac}`;`` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2748`). Parsed receiver-side by `RequestSignature` constructor via `new URLSearchParams(sig).get("t") / .get("s")` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2756-2767`). Empty or malformed → throws `"Invalid x-inngest-signature provided"`.

**Replay window: ±5 minutes (300 seconds), absolute delta.**

```ts
const delta = Date.now() - ts * 1000;
// Math.abs clamps both ends: negative delta (future-skewed `t`) would otherwise
// give captured requests an unbounded replay
return Math.abs(delta) > 1000 * 60 * 5;
```

Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2779-2783`. The `Math.abs` is the critical detail — protects against clock-skewed senders too.

**Version negotiation:** TWO mechanisms:
1. **Key prefix** (string-convention only): `signkey-test-…` vs `signkey-prod-…` differentiates environment. Removed before HMAC. Citation: Q1 fixture `signingKey = "signkey-test-1234567890"` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/test/integration/auth.test.ts:9`) + `removeSigningKeyPrefix` in net.ts.
2. **Key rotation**: `signingKeyFallback` parameter on `verifySignature` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2727`) — primary tried first, fallback on failure. Enables zero-downtime secret rotation.

NO algorithm version field in the header. Schema upgrade would require a new header `x-inngest-signature-v2` (no precedent in current code).

**Constant-time comparison:** `timingSafeEqual(mac, this.signature)` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2801`) — prevents timing side-channel.

**Error vocabulary (verification path):**
- `"No x-inngest-signature provided"` — header missing in cloud mode (`InngestCommHandler.ts:2717`)
- `"Invalid x-inngest-signature provided"` — malformed parse (missing `t` or `s`) (`InngestCommHandler.ts:2765`)
- `"Signature has expired"` — replay window exceeded (`InngestCommHandler.ts:2797`)
- `"Invalid signature"` — HMAC mismatch (`InngestCommHandler.ts:2802`)

All four cases map to 401 Unauthorized at the HTTP layer (Q1 confirmed `expect(res.status).toBe(401)` across all "bad signature" tests).

**Per-endpoint secret translation (EC-9 absorbed):**
Inngest uses ONE `INNGEST_SIGNING_KEY` per deploy. Our `webhook_endpoints.secret` model stores ONE secret per consumer. The SCHEME translates 1:1:
- Replace `client.signingKey` with `endpoint.secret` (lookup by endpoint_id at delivery time)
- Replace `INNGEST_SIGNING_KEY_FALLBACK` env with `webhook_endpoints.secret_previous` column (for rotation — DEFERRED to a follow-up slice per Unbreakable Rule 11 YAGNI; current slice ships single secret only)
- Skip the `signkey-test-` prefix convention (irrelevant — our env differentiation is at the deploy level, not the key level)

**Recommendation table for our slice:**

| Inngest design | Our adoption | Reason |
|---|---|---|
| Algorithm: HMAC-SHA256 | ADOPT verbatim | Industry-standard; node:crypto provides it |
| Header: `x-inngest-signature` | RENAME to `x-loopscale-webhook-signature` (or `x-looprag-signature`) | Namespace cleanliness |
| Format: `t=<ts>&s=<hex>` | ADOPT verbatim | Atomic, parseable by `URLSearchParams`, easy receiver impl |
| Signed material: `body + ts_str` (raw bytes for body) | ADOPT raw-body variant — sign exact outbound buffer, skip canonicalize per Q3 recommendation | Avoids JCS dependency + canonicalization foot-gun |
| Replay window: ±5min absolute delta | ADOPT verbatim with `Math.abs(...)` clamp | Both-sided protection against clock skew |
| Constant-time compare on verify | ADOPT `node:crypto.timingSafeEqual` | Side-channel resistance |
| Key rotation via fallback | DEFER to follow-up slice (single `endpoint.secret` column for v1) | YAGNI; consumer can rotate by re-registering endpoint |
| `enableUnauthedSync` opt-out | REJECT | We have no equivalent of Inngest's "sync ops"; YAGNI |

### BullMQ exponential backoff math (Q7; EC-2 resolved — pure TS, no Lua)

**EC-2 RESOLUTION:** `backoffs.ts` is 82 LoC of pure TypeScript with **NO** Lua delegation, **NO** `redis.call`, **NO** `.lua` import. The full delay formula lives in `static builtinStrategies` (`.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts:5-35`). Lua scripts are involved later in `job.ts:moveToFailedArgs` for atomic state transitions, but the per-attempt delay is JavaScript-only.

**Two built-in strategies:**

| Strategy | Formula | Has jitter? | Has cap? | Citation |
|---|---|---|---|---|
| `fixed` | constant `delay` (ms); with jitter: `Math.floor(Math.random() * delay * jitter + minDelay)` where `minDelay = delay * (1 - jitter)` | optional (0..1) | NO | `.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts:11-21` |
| `exponential` | `Math.round(Math.pow(2, attemptsMade - 1) * delay)`; with jitter: `Math.floor(Math.random() * maxDelay * jitter + minDelay)` where `maxDelay = Math.round(Math.pow(2, attemptsMade - 1) * delay)`, `minDelay = maxDelay * (1 - jitter)` | optional (0..1) | **NO — unbounded** | `.claude/knowledge-base/references/bullmq/src/classes/backoffs.ts:23-34` |

**`BackoffOptions` interface (the configuration surface):**

```ts
interface BackoffOptions {
  type: 'fixed' | 'exponential' | (string & {});
  delay?: number;           // milliseconds
  jitter?: number;          // 0..1 percentage; default 0
}
```

Citation: `.claude/knowledge-base/references/bullmq/src/interfaces/backoff-options.ts:6-22`.

**Custom strategies:** `lookupStrategy` (line 65-82) falls back to a `customStrategy` callback if `backoff.type` is not `'fixed'`/`'exponential'`. Throws `Unknown backoff strategy {type}` if neither matches.

**DLQ predicate (BullMQ has NO first-class DLQ):**
```ts
this.attemptsMade + 1 < this.opts.attempts  // line 781 of job.ts
```
- When `false`: no retry; `moveToFailed` runs (`.claude/knowledge-base/references/bullmq/src/classes/job.ts:809-893`)
- "Failed" jobs stay in the Redis `failed` set — operators inspect manually
- **No automatic redirect** to a second queue (unlike pg-boss's `deadLetter`)

**Side-by-side comparison: BullMQ vs pg-boss backoff:**

| Dimension | BullMQ `exponential` | pg-boss `retryBackoff: true` |
|---|---|---|
| Base formula | `2^(attemptsMade-1) * delay` | `delay * (2^Math.min(16,N)/2 + 2*Math.min(16,N)/2 * Math.random())` |
| Exponent cap | NONE | `Math.min(16, retryCount)` — stops growing after 16 retries |
| Jitter | optional, single `jitter` % | always on (`* Math.random()` term in formula) |
| Delay cap | NONE (must implement via custom strategy) | `retryDelayMax` — first-class option |
| Time units | milliseconds | seconds |
| DLQ | manual (failed set in Redis) | automatic via `deadLetter` queue option |
| Lua delegation | atomic state ops (`moveToFailedArgs`); delay math pure JS | NONE (all SQL via pg) |

**Recommendation:**
- **CHOOSE pg-boss over BullMQ for our delivery worker** (consistency with R4.1.3 ingest queue; we already ship pg-boss as a dependency — no second queue infra needed; first-class DLQ is the killer feature for our `webhook_deliveries` audit).
- **The slice's gate `delivered_within_5s` benefits from pg-boss's exponent cap** (`Math.min(16, …)`) — BullMQ would require us to implement a custom strategy to add the same safety. pg-boss is "right by default".

### Emit semantics — pg-boss vs BullMQ (Q8; depends on Q4 ✓)

**pg-boss emission points (from R4.1.3 worker pattern):**

The pg-boss model is **polling-based**: workers `boss.work(queueName, handler)` register a callback; pg-boss polls the queue table on `pollingIntervalSeconds`. Events are NOT emitted via in-process EventEmitter; they are STATE TRANSITIONS in the queue table (state column: `created`/`retry`/`active`/`completed`/`failed`/`cancelled`).

Emit points within the worker lifecycle:
- `boss.send(name, data, options)` — INSERT into queue table; state=`created`
- `boss.fetch(name)` → state=`active` (atomic SELECT…FOR UPDATE SKIP LOCKED)
- handler resolves → `boss.complete(jobId, {output})` — state=`completed`, persist `job.output`
- handler throws → `boss.fail(jobId, {error})` — state=`failed` OR state=`retry` (if `retryLimit` not exhausted)
- on `retryLimit` exhausted AND `deadLetter` configured → row INSERTed into deadLetter queue table; original row state=`failed`

Citation: state-transition vocabulary observed throughout pg-boss tests `.claude/knowledge-base/references/pg-boss/test/retryTest.ts:111-115` (`state === 'retry'`), `.claude/knowledge-base/references/pg-boss/test/completeTest.ts:42-81` (output stored on complete/fail), `.claude/knowledge-base/references/pg-boss/test/failureTest.ts:197-216` (DLQ redirect on retryLimit exhaustion).

**BullMQ emission points:**

The BullMQ model is **EventEmitter + Redis pub/sub**:
- In-process: `worker.on('completed', job => …)`, `worker.on('failed', (job, err) => …)`, `worker.on('progress', …)` — local listeners on the Worker class instance (`.claude/knowledge-base/references/bullmq/src/classes/worker.ts` — class extends `QueueBase` which extends `EventEmitter`)
- Cross-process: Redis pub/sub channels (`__keyspace@*` Redis keyspace notifications) propagate completion to QueueEvents listeners across nodes
- Move-to-failed: handled via `moveToFailedArgs(...)` Lua script that atomically updates job state + emits keyspace event (`.claude/knowledge-base/references/bullmq/src/classes/job.ts:867-893`)

**Architecture comparison (EC-10 LOCKED — informational, not prescriptive):**

| Dimension | pg-boss (polling-based) | BullMQ (event-based) |
|---|---|---|
| Emission mechanism | State change in Postgres row | EventEmitter (in-proc) + Redis pub/sub (cross-proc) |
| Latency floor | `pollingIntervalSeconds` (default 2s) | sub-ms (Redis keyspace notifications) |
| Cross-worker delivery | New workers see `created` state on next poll | All subscribed workers receive event synchronously |
| Same-transaction with state change? | YES — state change IS the emission | NO — emission and state mutation are separate ops, made atomic via Lua |
| Failure-to-emit semantics | Impossible (state IS the event) | Possible (Lua script can fail mid-emit); handled by reconciliation |
| Idempotent re-delivery? | YES (worker polls; sees same state) | YES (consumer must ack via job.id) |

**Recommendation for our `document.*` / `collection.*` event emission (LoopScaleRag-specific):**

We emit events from THREE sites:
1. **Document handler** (`POST /v1/documents/raw`, `POST /v1/documents/url`) — emits `document.created` synchronously after the row INSERT (same transaction); the worker dequeues the ingest job and later emits `document.status_changed` / `document.deleted`.
2. **Document worker** (`packages/api/src/worker.ts`) — already has `WebhookDeliveryWriter.recordStatusTransition(...)` (from rc.11 F-xval-1 fix); this writes a `webhook_deliveries` row. We extend this row-write with an ENQUEUE call: `boss.send('loopscale_webhook_delivery', {endpoint_id, payload}, retryOptions)`.
3. **Collection handlers** (`POST/PATCH/DELETE /v1/collections`) — emit `collection.created`/`updated`/`deleted` in the same handler, after the DB write succeeds, BEFORE returning 200/204. Failure to enqueue MUST NOT fail the user's request — log the enqueue error and proceed (consistent with the `WebhookDeliveryWriter` write-only-after-success pattern).

**Architectural recommendation: lean pg-boss-shaped (polling) — NOT bullmq's pub-sub.** Reasons:
- We already pay the cost of Postgres reliability; pub/sub-against-Redis would add a second failure mode without parity (Redis is not currently in the stack).
- Polling latency (2s default) is within the gate (`delivered_within_5s`): 2s poll + ~500ms HTTP delivery = 2.5s headroom on the 5s budget.
- The `WebhookDeliveryWriter` pattern (write row, enqueue job, return success) preserves the same-transaction property informally: a failed enqueue leaves a `webhook_deliveries` row with `delivered_at IS NULL` that the delivery worker will reclaim on its next poll (`expireInSeconds` reclaim).

**Anti-pattern to avoid:** synchronous HTTP delivery in the handler ("emit + wait for 2xx before returning to caller"). Locks the request to the receiver's response time — a slow receiver would block our `POST /v1/documents` with no upper bound. Always enqueue-and-return.

---

## Cross-cutting Comparison

| Dimension | Inngest | BullMQ | pg-boss |
|---|---|---|---|
| Integration-test style | Vitest + ephemeral HTTP server on `listen(0)` + real `fetch` (no mocks for the signing path); fixture spins up `startCloudServer()` per test (`auth.test.ts:25-62`) | Mocha-style tests against real Redis | Vitest + real Postgres via `helper.start(ctx.bossConfig)`; uses wall-clock `delay(ms)` for timing (`retryTest.ts:8-23`) |
| Primary signing deps | `hash.js`, `canonicalize`, `cross-fetch` (edge-runtime portability) | n/a (no signing in queue lib) | n/a (no signing in queue lib) |
| Local dev story | NO Docker; `flake.nix` + `.devcontainer` + external `inngest-cli dev` server | requires Redis (Docker) | requires Postgres (Docker compose) |
| Signing scheme | HMAC-SHA256 of `body+ts`, header `t=<ts>&s=<hex>`, ±5min `Math.abs` replay window, constant-time compare, fallback-key rotation | n/a | n/a |
| Retry/backoff math | n/a | Pure-TS `Math.pow(2, attempts-1) * delay` (no cap, no built-in jitter on top of formula) | `delay * (2^Math.min(16,N)/2 + 2^Math.min(16,N)/2 * Math.random())` with `Math.min(16,…)` exponent cap + `retryDelayMax` ceiling |
| DLQ | n/a | manual `failed` set in Redis (no first-class redirect) | first-class `deadLetter` queue option; job MOVES on retry exhaustion |
| Emit semantics | n/a | EventEmitter (in-proc) + Redis pub/sub (cross-proc); separate from state mutation, made atomic via Lua | State transition IS the emission (polling-based); same-transaction with row write |

## ADRs

### D1 — Adopt Inngest's HMAC-SHA256 scheme verbatim, translate signing-key model to per-endpoint secret

**Decision:** Webhook delivery signs each outbound HTTP body with HMAC-SHA256 over `body_bytes + timestamp_seconds_str`, emits header `x-loopscale-webhook-signature: t=<unix_seconds>&s=<hex>`, enforces ±5 min `Math.abs` replay window on verification examples in receiver consumer guide, and verifies with `node:crypto.timingSafeEqual` constant-time compare. The signing secret lives per `webhook_endpoints` row (not per deploy). Verification examples in our consumer-side docs do NOT canonicalize the body — they verify against the exact bytes received from the request stream.

**Rationale:** Inngest's scheme is the production-tested closest analog (Q6 captured the full spec including the `Math.abs` clamp protecting against future-skewed `t` per `InngestCommHandler.ts:2780-2783`). HMAC-SHA256 is RFC-standard; per-endpoint secrets eliminate the rotation foot-gun in the v1 (no global key derivation). Signing raw body bytes (not canonicalized JSON) trades one foot-gun (canonicalization-must-match-on-both-sides) for a smaller one (consumer must verify against raw req body).

**Alternatives considered:**
- HKDF/PBKDF2 key derivation: rejected — EC-7 inquiry confirmed Inngest itself does NOT do this despite naming convention; YAGNI for v1.
- JCS canonicalization: rejected — adds `canonicalize@^1` dependency (Unbreakable Rule 9 = use only when necessary), creates "must serialize identically on receiver" trap.
- Per-deploy signing key (Inngest-style): rejected — does not fit our multi-tenant consumer model where each customer needs key isolation.
- Self-rolled scheme: rejected — Inquebrável Rule 9 + cryptography MUST be auditable.

**Consequences:** v1 ships single secret per endpoint, no rotation. Consumers MUST verify against raw bytes. Replay window is global ±5min (not per-endpoint configurable). Header name `x-loopscale-webhook-signature` is part of the public contract — changing it later is a breaking change.

### D2 — Use pg-boss for webhook delivery queue (consistency with ingest worker; first-class DLQ)

**Decision:** The webhook delivery worker reuses the EXISTING pg-boss instance shipped in R4.1.3 (`packages/api/src/server/lib/queue.ts`). New queue name `loopscale_webhook_delivery` registered alongside the existing ingest queue at boot. DLQ via pg-boss's first-class `deadLetter: 'loopscale_webhook_delivery_dlq'` option. Per-attempt configuration: `retryLimit: 5, retryDelay: 2, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 60`. The `webhook_deliveries` table tracks `delivered_at IS NULL AND attempts >= max` as the DLQ-visible predicate for `GET /v1/webhook_deliveries`.

**Rationale:** Q4 + Q2 confirmed pg-boss has first-class DLQ via queue-redirect (`failureTest.ts:197-216`) — BullMQ does not (Q7 confirmed BullMQ leaves failures in a Redis `failed` set, manual inspection only). pg-boss's exponent cap (`Math.min(16, retryCount)`) + `retryDelayMax` ceiling is "right by default" — BullMQ would require a custom strategy. We already pay the pg-boss operational cost (R4.1.3); adding Redis as a second queue infra violates KISS.

**Alternatives considered:**
- BullMQ: rejected — no first-class DLQ; would require Redis; no ceiling without custom strategy.
- Custom Postgres-poll loop: rejected — Unbreakable Rule 9; reinventing pg-boss internally is the canonical anti-pattern.
- Inline HTTP delivery in the resource handler: rejected — locks request latency to receiver health.

**Consequences:** v1 inherits pg-boss v10 quirks (EC-1 version drift vs the cloned v12 reference). `/to-plan` MUST decide whether to bump to v12 OR validate every option name against the installed v10 type defs. The `loopscale_webhook_delivery` queue name + DLQ queue name become operator vocabulary.

### D3 — Polling-based emission (pg-boss model) over event-based (BullMQ model)

**Decision:** Lifecycle events (`document.*`, `collection.*`) are emitted by ENQUEUING a `loopscale_webhook_delivery` job in the same handler (collections) or worker stage (documents) that produces the underlying state change. Successful enqueue does NOT block on HTTP delivery. The pg-boss worker polls (`pollingIntervalSeconds: 2`) and dispatches.

**Rationale:** Q8 confirmed pg-boss's polling latency (2s) fits inside the `delivered_within_5s` gate with margin. Event-based (BullMQ/Redis pub/sub) would add Redis as a critical dependency for sub-second latency we don't need. Polling-based is simpler to reason about: state IS the event; no separate "what if the emitter failed" scenario.

**Alternatives considered:**
- Synchronous delivery in handler: rejected — couples user request latency to receiver health.
- Redis pub/sub: rejected — second queue infra; no parity benefit.
- Outbox pattern with a separate dispatcher poll loop: rejected — duplicates what pg-boss already does (pg-boss IS the outbox).

**Consequences:** First delivery attempt latency is ~`(2s poll + ~500ms HTTP)` = 2.5s p50. If a receiver returns 5xx, retry latency is dictated by `retryDelay * exponential * jitter`. Operators see `delivered_at = NULL AND attempts > 0` as "transient retry in progress". Gate `delivered_within_5s` reflects the FIRST successful delivery, not subsequent retries.

### D4 — Zero new runtime dependencies for the slice

**Decision:** Use `node:crypto.createHmac` (signing) and Node 20 native `globalThis.fetch` (HTTP delivery). Do not add `hash.js`, `canonicalize`, `cross-fetch`, `undici`, or `node-fetch` to `packages/api/package.json`.

**Rationale:** Q3 inquiry showed Inngest pulls `hash.js`+`canonicalize`+`cross-fetch` specifically for edge-runtime portability (Cloudflare Workers, Deno, Bun) — runtimes we do NOT target. Our `CLAUDE.md` locks Node 20+ as the only target. The Node-native primitives are battle-tested and lighter (zero install cost; zero supply-chain risk added). Per Unbreakable Rule 9, we use libraries that EXIST and SHIP — but we choose the smallest set that meets the requirement.

**Alternatives considered:**
- Mirror Inngest deps for "industry parity": rejected — adds 3 deps for portability we explicitly opt out of (CLAUDE.md targets Node 20+; no edge runtime).
- Pre-emptive `undici` adoption for advanced HTTP control (timeouts, custom Agent): rejected — Node 20 `fetch` supports `AbortSignal.timeout(ms)`; bring undici only if a concrete need surfaces (YAGNI).

**Consequences:** v1 ships with current dep set unchanged. Future need (e.g., per-endpoint HTTP proxy, custom CA, TLS pinning) may require adding undici — DEFERRED, log as Accepted Risk in the implementation plan when surfaced.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Add `webhook_endpoints.secret` (text) + `webhook_endpoints.retry_limit` / `retry_delay_seconds` / `retry_delay_max_seconds` / `retry_backoff_enabled` (int/bool) columns; persist secret as opaque blob generated server-side at registration time (return ONCE in POST response, never re-readable via GET) | Q6 D1, `architecture.md § 2 (DIP)` | HIGH |
| 2 | Implement `signWebhookBody(secret, body, ts)` helper at `packages/api/src/server/lib/webhook-signing.ts` using `node:crypto.createHmac('sha256', secret).update(body).update(ts).digest('hex')`; matching `verifyWebhookSignature(secret, body, header)` helper for consumer-guide docs | Q6 D1, D4, `Unbreakable Rule 9` | HIGH |
| 3 | Extend `packages/api/src/server/lib/queue.ts` `as const` enum with `loopscale_webhook_delivery` queue name + DLQ name `loopscale_webhook_delivery_dlq`; register both at boot in `packages/api/src/server.ts` next to ingest queue | Q4 D2 | HIGH |
| 4 | Wire `WebhookDeliveryWriter.recordStatusTransition(...)` in `packages/api/src/worker.ts` to ALSO enqueue a pg-boss delivery job (one per active endpoint subscribed to the event type); document failure-to-enqueue must NOT fail the worker stage (best-effort write + log) | Q8 D3 | HIGH |
| 5 | Implement `webhookDeliveryHandler` registered with `boss.work('loopscale_webhook_delivery', { pollingIntervalSeconds: 2 }, async (jobs) => { ... })`; the handler: (a) looks up endpoint by id, (b) signs body, (c) POSTs with `AbortSignal.timeout(15_000)`, (d) on 2xx: `boss.complete` + UPDATE `webhook_deliveries.delivered_at = NOW()`, (e) on 4xx: `boss.fail(non-retriable)`, (f) on 5xx/network: `boss.fail(retriable)` so pg-boss applies retry policy | Q4, Q8 D3 | HIGH |
| 6 | Add `POST/GET/DELETE /v1/webhook_endpoints` + `GET /v1/webhook_deliveries` Hono handlers at `packages/api/src/server/handlers/webhooks.ts` mirroring the rc.13 retrievals pattern (Zod schemas reused from `looprag/contract/webhook`) | Q1 receiver pattern, `architecture.md` | HIGH |
| 7 | Build dogfood scenario `packages/api/dogfood/scenarios/s006-webhook-document-created/scenario.ts` per Q5 recommendation: two in-process servers (API + ephemeral receiver), `register endpoint → POST /v1/documents/raw → poll receiver log for 5s → verify HMAC` | Q5 EC-6, `cycle-dogfood-run § Anchor` | MEDIUM |
| 8 | EC-1: in `/to-plan`, EXPLICITLY decide pg-boss v10 vs v12 BEFORE locking option names; if staying on v10, cross-check each option in `node_modules/pg-boss/types.d.ts` of the installed version | EC-1 | HIGH (gate for D2) |
| 9 | DEFER key-rotation (secret_previous column + fallback verification) to a follow-up slice — single secret per endpoint for v1 | Q6 D1 trade-off, `Unbreakable Rule 11 YAGNI` | LOW |
| 10 | DEFER per-endpoint customizable replay window — global ±5min for v1 | Q6 D1 trade-off, YAGNI | LOW |

## Blocked questions (if any)

None. All 8 research questions resolved with citations under their respective Coverage Corner sections.

## Halt-loop progress (audit trail)

- Iterations used: 7
- Questions answered: 8 / 8
- Questions blocked: 0
- Citations verified: 68 — every cited path under the references tree resolves on disk (Step 7 sanity check at iteration 7)
- Promise emitted at iteration: 7

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-webhooks-plan.md`
- Edge-cases review: `.claude/knowledge-base/reviews/r4-api-webhooks-edge-cases-2026-06-07.md`
- Plan-confidence: `.claude/knowledge-base/reviews/r4-api-webhooks-discover-plan-confidence-2026-06-07.md` (SHIPPABLE 96.8)
- Linked project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`, `.claude/rules/discover-blueprint-golden-rule.md`
