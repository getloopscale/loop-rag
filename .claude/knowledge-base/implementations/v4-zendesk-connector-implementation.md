# Implementation summary: v4-zendesk-connector (ROADMAP-v4 M5)

**Verdict:** IMPLEMENTATION_COMPLETE → READY_TO_MERGE
**Commits:** `9b2f7a1` (plan), `d7fc7ac` (feat), `0abd74b` (review fix)

## What shipped

The **Zendesk Help Center** connector — the 6th and final connector of ROADMAP-v4 (M0 Dropbox, M1 Gmail, M2 GitHub, M3 Salesforce, M4 Box, **M5 Zendesk**). api-key axis (Basic auth), full-sweep discovery of Help Center articles.

## Design (ADRs realized)

- **api-key axis** (like GitHub/Salesforce): the credential is a `{subdomain, email, apiToken}` JSON blob; `zendesk` ∈ `NON_OAUTH_PROVIDERS`. No OAuth refresh — the API token is static.
- **Basic auth** `base64("{email}/token:{apiToken}")` — the Zendesk API-token scheme. Raw `fetch`, zero new dependency (Rule 9 — no `node-zendesk`).
- **Full-sweep discovery** (like S3): `discover()` lists every article id via cursor pagination (`meta.has_more` + `links.next`); `nextCursor:''`. The M11 sha-dedup makes unchanged articles cheap no-ops, so no delta cursor. Deletions are a documented follow-up (S3 model).
- **`fetch`** gets one article and composes `Title: {title}\n\n{fileToText(bodyHtml, text/html)}` (reuses the shared `fileToText` html→text path, like Gmail's html-compose).
- **`external_id = article:{id}`** — stable, prefix-stripped on fetch.
- **DIP boundary:** `ZendeskClient` port (raw-fetch impl in `zendesk-client.ts`); `fetch` injectable → hermetic pagination/auth tests without a live Zendesk.

## Files

- `packages/core/src/domain/connectors/connector.ts` — `zendeskDescriptor` (api-key, per-subdomain base).
- `packages/api/src/server/connectors/zendesk-connector.ts` — port + `createZendeskConnector` + `parse/serializeZendeskConfig` + `ZendeskApiError`.
- `packages/api/src/server/connectors/zendesk-client.ts` — raw-fetch client (Basic auth, cursor pagination, article get).
- `packages/api/src/server/handlers/connectors.ts` — connect route (`rag:write`, encrypt config, 503 fail-closed, subdomain + **email** charset guards).
- `packages/api/src/worker.ts` — `NON_OAUTH_PROVIDERS` + factory branch + bootWorker builder.
- Tests: `zendesk-connector.test.ts`, `zendesk-client.test.ts`, `connector-sync.test.ts` (block), `tests/contract/connectors.contract.test.ts` (block), `tests/integration/zendesk-connector-isolation-pg.integration.test.ts`.

## Wiring triad

- **(a) caller:** `zendeskDescriptor` → worker builder → factory → connect route → `syncConnection`. Every new export reachable from a production path.
- **(b) integration test:** real-Postgres isolation test (workspace-scoped + encryption-at-rest) + contract tests hitting the connect route.
- **(c) observability:** reuses the shared connector-sync ingest metrics/logs (no new metric declared).

## Gates (final)

- api **1279 passed | 3 todo**; core **725 passed**; typecheck **0**; lint **0 errors**; code-quality **PASS**; real-PG isolation **1 passed**.

## Review outcome

1 HIGH (email `/`/`:` Basic-auth corruption) fixed with a 422 guard + regression test; 3 MEDIUM test gaps closed (empty help center, empty body, 401). See `reviews/v4-zendesk-connector-review-2026-07-10.md`. **READY_TO_MERGE.**
