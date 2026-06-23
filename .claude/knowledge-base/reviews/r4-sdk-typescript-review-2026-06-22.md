# Review — r4-sdk-typescript (`@usetheo/rag-sdk`)

**Date:** 2026-06-22
**Slice:** `r4-sdk-typescript` — hand-written zero-dep TypeScript SDK over `/v1`
**Implementation commit:** `949af71` → absorption `2c1b321`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, api-design, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW/INFO |
|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 1 | 3 |
| tests | READY_TO_MERGE | 0 | 0 | 0 | 5 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 2 |
| **api-design** | **NEEDS_FIXES** | **2** | **4** | **3** | **3** |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 1 |

The api-design reviewer (the only one that cross-checked SDK types against the **live `packages/api` handlers** rather than structure/consistency) found the SDK was typed against the core *library/pipeline* contracts + openai-node envelope conventions, not the actual wire format. This is the highest-value signal of the review — every other reviewer passed because they checked internal consistency, not the external contract.

## Resolution (absorbed 2026-06-22 — commit `2c1b321`)

Every BLOCKER, HIGH, and actionable MEDIUM was **fixed** (FAANG / no-workaround). Each fix was verified by reading the cited handler in `packages/api/src/server/handlers/` and adding/adjusting tests.

| Finding | Sev | Real shape (verified) | Action |
|---|---|---|---|
| B1 — pagination envelope | BLOCKER | `{ items, next_cursor? }` (collections/documents/members/api-keys: `{items}`; chunks: `next_cursor` number; webhooks: string) | **FIXED** — `PageResponse`/`CursorPage` read `items` + `next_cursor`; numeric cursor stringified. `pagination.ts`, `client.ts` getPage |
| B2 — answers request body | BLOCKER | `{ question, collection_id, top_k?, rerank?, rerank_top_n? }` (`AnswerRequestSchema` `.strict()`) | **FIXED** — new `AnswerParams`; `answers.create`/`stream` retyped. `types.ts`, `resources/answers.ts` |
| H1 — retrievals shape | HIGH | request `{ query, collection_id(req), strategy?, top_k?, rerank?, rerank_top_n?, filter? }`; response `{ trace_id, results: ScoredChunk[] }` | **FIXED** — `RetrievalParams` (collection_id required); reuse core `RetrievalResponse`/`ScoredChunk`. `resources/retrievals.ts` |
| H2 — members.add | HIGH | body `{ email, role }`; member `{ user_id, email, role }` | **FIXED** — `AddMemberParams`/`Member` corrected. `types.ts` |
| H3 — api_keys.create secret | HIGH | nested `{ key: ApiKeyPublic, raw_key }` — `raw_key` is the one-time secret | **FIXED** — `CreatedApiKey = { key, raw_key }`; `ApiKey` = ApiKeyPublic. `types.ts` |
| H4 — chunks numeric cursor | HIGH | `next_cursor` is a number (chunk index) | **FIXED** — folded into B1 (`next_cursor: string \| number`); test `test_numeric_cursor_is_stringified_for_next_fetch` |
| M1 — content/summary | MEDIUM | content `{ content }`; summary `{ summary, document_id }` | **FIXED** — `DocumentContent`/`DocumentSummary`; `summary()` retyped |
| M3 — error detail | MEDIUM | handlers use `detail` as well as `message` | **FIXED** — message chain `message ?? detail ?? code`; `ApiErrorBody.detail` |
| M2 — offset lists in CursorPage | MEDIUM | offset endpoints have no cursor | **ADDRESSED** — `next_cursor` absent → `hasNextPage()` false (single page, no false advancement); `offset` added to `ListQuery` for manual paging; documented in `pagination.ts` |
| arch — dead `RagConnectionTimeoutError` export | LOW | never thrown | **FIXED** — removed (YAGNI; re-add when a timeout feature lands) |
| tests — 4 coverage gaps | LOW | connection-retry, withRetry abort, getPage cursor-threading, FormData resource | **FIXED** — 6 new tests added (43 → 49) |
| cross-val — "39 routes" wording | LOW | 38 non-exempt | **FIXED** — CHANGELOG reworded |

### Accepted / deferred (with rationale)

| Finding | Sev | Disposition |
|---|---|---|
| arch — `DEFAULT_BASE_URL = 'https://api.usetheo.dev'` placeholder | MEDIUM | **ACCEPTED for now** — publish-readiness check, not an architecture defect. Confirm the real production origin before the SDK is published externally (flagged in the implementation summary's Known Limitations). |
| arch — `@usetheo/rag-api/app` test-only inward edge | LOW | **ACCEPTED** — devDependency-only, used solely by the contract test, excluded from the published bundle; buys the high-value drift guard. |
| api-design — payload-level integration test (SDK → real `createApp`) | (recommendation) | **DEFERRED** — the route-level contract test (T4.1) ships now; a payload round-trip test needs a DB for most endpoints and is the natural scope of the live-journey dogfood slices (s003/s004). |
| L1 — per-call `timeout` option | LOW | **DEFERRED** — backlog; retries exist, no request deadline yet. |

## Post-absorption gate state (re-run 2026-06-22)

- `pnpm --filter @usetheo/rag-sdk test` → **49 passed** (9 files)
- `pnpm -r typecheck` → core + api + sdk **Done**
- `pnpm --filter @usetheo/rag-sdk lint` → **0 warnings**
- `pnpm --filter @usetheo/rag-sdk build` → `dist/` emitted (ESM + `.d.ts`)
- `run_validation.py r4-sdk-typescript` → **exit 0** (pass 4 / warn 1 / fail 0 / skip 2); `code_quality` PASS
- Contract test: **100%** of non-exempt `/v1` spec routes covered, 0 stale.

**Verdict:** READY_TO_MERGE — all BLOCKER/HIGH/actionable-MEDIUM resolved; remaining items are accepted publish-time checks or deferred backlog with documented rationale. The SDK's request/response types now match the verified live handler schemas.
