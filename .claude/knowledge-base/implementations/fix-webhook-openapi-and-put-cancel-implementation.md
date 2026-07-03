# Implementation: fix-webhook-openapi-and-put-cancel (#69 + #70)

**Date:** 2026-07-03
**Plan:** `.claude/knowledge-base/plans/fix-webhook-openapi-and-put-cancel-plan.md`
**Issues:** #69, #70
**Commits:** `dbaedb2` (fix) + `3cea6a6` (plan) on `develop`

## #69 — webhook OpenAPI single source of truth

The `webhooks.ts` OpenAPI route defs were hand-written `oz` schemas that drifted from the runtime Zod validation. Fixed by reusing the core Zod schemas in the route defs:

| Route def | Before (drifted) | After (source of truth) |
|---|---|---|
| POST request body | `oz.object({url, events?})` | `CreateWebhookEndpointParamsSchema` |
| PATCH request body | `oz.object({})` | `UpdateWebhookEndpointParamsSchema` |
| endpoint response (`owEndpoint`) | `{id, url, events, active}` | `WebhookEndpointSchema` (`{id, name, url, collection_pattern, active, secret, created_at, updated_at}`) |

The routes are **register-only** (`app.openAPIRegistry.registerPath` — the handlers are separate `app.post` with manual `safeParse`), so runtime behavior is unchanged; only the published `/v1/openapi.json` is corrected. No zod-instance mismatch (the core `z` and `@hono/zod-openapi`'s `oz` are the same hoisted instance — confirmed at typecheck).

**TDD:** `packages/api/tests/contract/webhooks-openapi.contract.test.ts` (NEW) — 3 drift-guard tests over the generated `/v1/openapi.json` (POST requires `name`, no `events`; PATCH = update fields; response has `name`/`collection_pattern`/`secret`). RED (3 fail on the old spec) → GREEN.

## #70 — PUT /:id/url cancel-after-fetch

`tryCancelActiveJob` ran BEFORE the fetch, so a fetch failure (typed 502 since #68) stranded the doc in `processing` with a cancelled job. Moved the cancel + its `409` early-return to AFTER a successful `fetchDocumentContent` (fetch-first, mutate-second — same discipline as #68). The cancel reads the original `doc.status`/`doc.metadata` (unaffected by the move).

**TDD:** `documents.contract.test.ts` +2 handler tests — failure → 502 AND `queue.cancel` NOT called AND status stays `processing`; success → 202 AND `queue.cancel` called once with `('ingest_document','job-abc')`. RED (failure test fails on the old ordering — cancel ran first) → GREEN.

## Verification

- Unit + contract: 855 green (incl. 3 #69 drift-guard + 2 #70 handler). Integration (real PG): 103 green.
- `pnpm -r typecheck`: 0 errors. Lint: 0 errors/warnings on changed files.
- CHANGELOG `[Unreleased] § Fixed`: entries for #69 and #70.

## Live evidence

**#69** (real server, `/v1/openapi.json` + POST shapes):
```
/v1/openapi.json  POST /v1/webhook_endpoints body:
  required: ['name','url']   properties: ['name','url','collection_pattern','active']   has events? False
POST {name,url}        → 201
POST {url,events}      → 422 (Unrecognized key 'events'; name Required)  ← the OLD spec's shape, now correctly rejected AND no longer documented
```
The generated spec now matches the runtime; a client generated from it sends `{name,url}` → 201.

**#70** is proven by the deterministic handler contract test (queue.cancel spy): a live stuck-`processing` repro would require interrupting a real in-flight ingest job (non-deterministic), whereas the spy test authoritatively asserts the cancel is not called on a fetch failure and is called on success.

## Wiring triad

- **Caller:** both fixes are in the live handlers (webhook routes / PUT url handler) — no orphan code.
- **Integration test:** #69 exercises the real generated OpenAPI via `app.request('/v1/openapi.json')`; #70 exercises the real PUT handler with a spy queue.
- **Runtime signal:** #69 is a doc-correctness fix (the OpenAPI IS the observable artifact); #70's cancel/no-cancel is observable via the existing request log + queue state.
