---
slug: slack-connector
milestone_id: M17
created_at: 2026-07-04
goal: Add a Slack (bot-token OAuth, no-refresh) source connector reusing the M12 foundation + M13 no-refresh pattern, proven by a real-PG sync test ingesting a Slack thread by external_id={channel}:{thread_ts} + a cross-tenant isolation test, with the OAuthTokenService byte-unchanged.
---

# Plan: Slack connector — conversational knowledge (OAuth2 bot token) — M17

## Goal

Add a `slack` source connector that ingests messages + threads from the channels a bot is a
member of by `external_id="{channelId}:{thread_ts|ts}"`, incrementally via a per-channel
`latest_ts` watermark, reusing the M13 no-refresh (far-future expiry) OAuth token pattern
UNCHANGED — proven by a real-Postgres sync test that ingests a Slack thread and a cross-tenant
isolation test, with the `OAuthTokenService` and the token seam provably byte-unchanged.

## Context

theo-rag has proven oauth2-refresh (M12/M14), oauth2-no-refresh (M13 Notion), api-key (M15 S3),
and no-auth (M16 web) connectors. M17 (Slack) is the highest-value conversational-knowledge
source — a mild variation on the proven OAuth path: the `xoxb-` bot token is long-lived with NO
refresh (identical to Notion), so it reuses the M13 `NO_REFRESH_EXPIRY` pattern and the token
seam UNCHANGED. Grounded by the discovery blueprint
(`.claude/knowledge-base/discoveries/blueprints/slack-connector-blueprint.md`, 2 research
agents: reference prior art + authoritative Slack Web API mechanics).

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Why it exists / role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~192 | adce625 (M16) | Domain `Connector` port + provider descriptors |
| `packages/core/src/domain/connectors/connector.test.ts` | ~110 | M16 | Descriptor assertions |
| `packages/api/src/server/connectors/slack-client.ts` | (NEW) | — | `SlackClient` port + raw-fetch adapter (list/history/replies) + typed errors |
| `packages/api/src/server/connectors/slack-connector.ts` | (NEW) | — | `SlackConnector` implementing the Connector port (cursor-map watermark) + `renderSlackText` |
| `packages/api/src/server/handlers/connectors.ts` | ~310 | M16 | Connect routes (google/notion/microsoft-365/s3/web) |
| `packages/api/tests/contract/connectors.contract.test.ts` | ~430 | M16 | Connect-route contract tests |
| `packages/api/src/worker.ts` | ~810 | M16 | Composition root: `buildConnectorFactory` |
| `packages/api/src/worker-boot.test.ts` | ~300 | M16 | Pure-helper wiring tests |
| `packages/api/src/server/connectors/connector-sync.test.ts` | ~660 | M16 | Sync unit tests (per-provider parity) |
| `packages/api/package.json` | — | — | NO new dep (raw fetch — ADR-1) |
| `CHANGELOG.md` | — | — | `[Unreleased] § Added` entry (#M17) |

### Current callers / dependents

- `buildConnectorFactory` (`worker.ts`) called by `bootWorker` + `worker-boot.test.ts`. `ConnectorBuilderSet` gains a `slack` key; the dispatch gains a `slack` branch.
- `buildTokenServiceFor('slack')` returns the fallback OAuth service (like notion — slack is NOT in `NON_OAUTH_PROVIDERS`, not google/microsoft) → routes to `fallback` UNCHANGED.
- `ProviderDescriptor` (`connector.ts`) — adding `slackDescriptor` is additive.
- `registerConnectorsRoutes` (`connectors.ts:60`) wired at `app.ts:493`; the new route is additive.
- `syncConnection` (`connector-sync.ts`) — UNCHANGED (slack decrypts + resolves a never-refreshing token exactly like notion).

### Domain glossary

- **`SourceRef`** — `{externalId, name, mimeType, modifiedTime?, removed?}`. For slack, `externalId = "{channelId}:{thread_ts|ts}"`.
- **`Connector` port** — `discover(cursor?) → {sources, nextCursor}` + `fetch(ref) → {text, mimeType}`.
- **`SlackClient`** (NEW) — narrow DIP port: `listChannels(cursor?)`, `getHistory(channel, {oldest?, cursor?})`, `getReplies(channel, threadTs, cursor?)`. The `@slack/web-api`-free raw-fetch seam; injected as a fake in tests.
- **watermark** — the newest message `ts` string per channel (Unix-seconds.microseconds; stored EXACT string); the incremental `oldest` (exclusive).
- **`NO_REFRESH_EXPIRY`** — `Number.MAX_SAFE_INTEGER` (M13) — a far-future expiry so the OAuth service never refreshes the bot token.
- **`SlackApiError`** — typed error (fatal / per-channel-skip / retryable) carrying `slackError` + `status` + `retryAfter`.
- **`renderSlackText`** — best-effort mention/link strip (no API calls).

### Architecture boundaries affected

- DIP: the `SlackClient` port lives in the api connectors layer; the raw-fetch adapter is the only `fetch`-to-Slack site. The connector depends on the port.
- The domain (`connector.ts`) gains no Slack import (descriptor only). The token seam + sync are UNCHANGED (M13 no-refresh reuse).

## Prior Art & Related Work

- Discovery blueprint: `.claude/knowledge-base/discoveries/blueprints/slack-connector-blueprint.md` (4 corners + 5 ADRs).
- Reference (SlackReader history+replies+429 loops): `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-slack/llama_index/readers/slack/base.py`.
- Reference (canonical Slack OAuth/pagination/no-refresh config): `.claude/knowledge-base/references/nango/packages/providers/providers.yaml`.
- Reference ({ok:false}-on-200 + paginated conversations.list): `.claude/knowledge-base/references/composio/docs/examples/standup-slackbot/api/_utils/slack.ts`.
- The M14 template (cursor-map + composite id + deltaWithRetry): `packages/api/src/server/connectors/microsoft365-connector.ts`.
- The M13 template (watermark + long-lived token + text-first fetch): `packages/api/src/server/connectors/notion-connector.ts`.

## ADRs

### ADR-1 — Raw `fetch`, NO `@slack/web-api`

Read surface is 3 endpoints (`conversations.list`/`.history`/`.replies`). *Rejected:*
`@slack/web-api` WebClient — anchors `axios` below the CVE-patched line (CVE-2025-62718 /
CVE-2026-40175 SSRF), ~12 transitive deps, a SECOND HTTP stack alongside the project's injected
`fetch` (Rule 9 net-negative for 3 endpoints). *Chosen:* a ~70-line raw wrapper, zero deps,
hermetic (Notion/MS Graph precedent). The one risk (Retry-After correctness) is test-covered.
*Rule:* `rules/parsimony-ladder.md` rung 4 (no redundant dep) + Rule 9.

### ADR-2 — Reuse M13 no-refresh (far-future expiry); `OAuthTokenService` + seam UNCHANGED

The `xoxb-` bot token is long-lived, no refresh (Slack rotation is opt-in, unused). *Chosen:*
the connect route stores `{accessToken:botToken, refreshToken:'', expiresAt:NO_REFRESH_EXPIRY}`
byte-identical to Notion (`connectors.ts:150`); `tokenService('slack')` → the fallback OAuth
service (like notion) which sees the far-future expiry and returns the token WITHOUT refreshing.
*Rejected:* a Slack token refresher (bot tokens don't refresh). The token seam is UNCHANGED —
the M17 thesis (framework generalizes with the smallest touch yet).

### ADR-3 — Cursor = `{channelId: latest_ts}` JSON map; per-channel watermark

`discover` parses the map (M14 `parseCursor` shape); per channel `getHistory(oldest=map[channel])`
(exclusive → clean skip; history is newest-first). *Rejected:* a global watermark (WRONG — each
channel has its own `ts` timeline). Track `newest_ts` per channel; advance `nextMap[channel]`
only after the channel drains (per-channel fail-isolation, M14 precedent).

### ADR-4 — One `SourceRef` per THREAD (root+replies as one text unit); standalone = one unit

*Rejected:* whole-channel-as-one-Document (llama-index — too coarse for RAG retrieval);
per-message (too granular). *Chosen:* thread-granular (`external_id`=thread_ts). Only fetch
replies for a root with `thread_ts===ts && reply_count>0`; a reply (`thread_ts!==ts`) is skipped
(gathered via its thread).

### ADR-5 — Mentions best-effort strip (no `users:read`); message-edit re-sync deferred

*Chosen:* a deterministic `<(.*?)>`-grammar transform (keep the `|label`; `<@U…>`→`@U…`;
specials→`@here`; unescape `&amp;`/`&lt;`/`&gt;` LAST); zero API calls. *Rejected:* `users.info`
resolution (extra scope + calls — deferred). KNOWN LIMITATIONS (documented): mentions stay as
`@U…`; a Slack EDIT keeps the same `ts` so a `ts`-watermark misses edits to already-synced
messages (same posture as every reference) — a v2 follow-up.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Slack API errors return HTTP 200 with `{ok:false, error}` — a naive client would silently treat a token-revoked as success. | MEDIUM | The client checks `body.ok===false` and throws a typed `SlackApiError` classified fatal/skip/retryable; a `token_revoked` fails the run fail-closed. Unit-tested (negative case). | impl |
| 2026 non-Marketplace rate limits: `conversations.history`/`.replies` drop to 1 req/min + limit 15. | MEDIUM | Page size + pacing are config-defaulted (default limit 200 for Marketplace/internal); the connector honors `Retry-After` exactly + bounded retry. Documented operational constraint. | impl/docs |
| Multi-channel history could accumulate all threads in memory. | LOW | Per-channel sequential walk; the connector yields one `SourceRef` at a time (the sync ingests one-at-a-time); the message cache is evicted on `fetch` read (M16 web precedent). | impl |
| Message edits keep the same `ts` → a `ts`-watermark misses edits. | LOW | Documented limitation (ADR-5); same posture as every reference; a v2 follow-up (mention resolution + edit detection). | docs |

## Unresolved Questions

(none — every decision is resolved at plan time; `users.info` mention resolution + message-edit
detection are explicitly deferred per ADR-5.)

## Failure scenarios

- **Token revoked / invalid / missing scope:** the client maps `{ok:false, error:'token_revoked'|'invalid_auth'|'account_inactive'|'missing_scope'}` (HTTP 200) → typed FATAL `SlackApiError`; `syncConnection` flips the connection to `error`, cursor not advanced. Reproduced by a fake fetch returning `{ok:false, error:'token_revoked'}`.
- **Channel left / not found:** `{ok:false, error:'not_in_channel'|'channel_not_found'}` → the connector skips that channel (cursor untouched) + continues. Reproduced by a fake client erroring one channel.
- **Rate limited:** HTTP 429 OR `{ok:false, error:'ratelimited'}` + `Retry-After` → bounded retry honoring the header; a persistent 429 propagates a typed retryable `SlackApiError`. Reproduced by a fake fetch returning 429 twice then success, and always-429.
- **Message deleted mid-sync:** absent from history/replies → naturally not emitted (no crash).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why (Rule 9) |
|---|---|---|---|
| (Node built-in `fetch`) | node 22 | — | Slack Web API HTTP (ADR-1) |
| `pg` / `drizzle-orm` / `@paralleldrive/cuid2` | installed | npm | connections store + ids (unchanged) |
| `OAuthTokenService` (in-tree, M12/M13) | — | — | token resolution — reused UNCHANGED (no-refresh, ADR-2) |

### New — to be introduced

(none — ADR-1. Zero new runtime deps; the `/deps-audit` gate confirms an empty new-dep set.)

### Removed

(none)

## Dependency Graph

```
Phase 1 (slack descriptor) ──┐
Phase 2 (SlackClient adapter) ┼─> Phase 3 (SlackConnector + renderSlackText)
                              │        │
                              │        v
                              └─> Phase 4 (wiring: connect route + factory branch)
                                           │
                                           v
                                 Phase 5 (real-PG integration validation)
```

Phase 1 and Phase 2 are independent (parallelizable). Phase 3 needs both. Phase 4 needs Phase 3. Phase 5 needs Phase 4.

## Phase 1: the slack descriptor

### T1.1 — add `slackDescriptor` (oauth2, no-refresh)

#### Objective
Declare `slack` as an oauth2 provider (long-lived bot token, no refresh) in the domain.

#### Why this step (action + reasoning)
1. **What:** add `slackDescriptor = { providerId:'slack', displayName:'Slack', authMode:'oauth2', authorizationUrl:'https://slack.com/oauth/v2/authorize', tokenUrl:'https://slack.com/api/oauth.v2.access', authorizeParams:{responseType:'code', accessType:'online'}, defaultScopes:['channels:read','channels:history','groups:read','groups:history'], apiBaseUrl:'https://slack.com/api' }` — `accessType:'online'` mirrors Notion (no refresh_token).
2. **Why now:** the descriptor is the declarative identity the connect route + factory key against; `oauth2`+`online` is the no-refresh signal.

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts (add slackDescriptor)
packages/core/src/domain/connectors/connector.test.ts (assert the slack descriptor)
```

#### Deep file dependency analysis
Additive; back-compatible with the 5 existing descriptors. `connector.test.ts` asserts each descriptor.

#### TDD
RED: `test_slack_descriptor_declares_oauth2_no_refresh` — `slackDescriptor.providerId==='slack'`, `authMode==='oauth2'`, `authorizationUrl` contains `slack.com`, `accessType==='online'` (no refresh), `defaultScopes` includes `channels:history`.
GREEN: add the descriptor.
VERIFY: `pnpm --filter @usetheo/rag test connector`

#### Concurrency tests
(none — single-threaded). A pure declarative constant.

#### Acceptance Criteria
- [ ] `slackDescriptor.authMode === 'oauth2'` with Slack endpoints + `channels:history` scope — asserted via `pnpm --filter @usetheo/rag test connector`.
- [ ] The 5 existing descriptors still typecheck — asserted via `pnpm -r typecheck` exit 0.
- [ ] `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test connector` reports 0 failing tests.

## Phase 2: the Slack client (raw-fetch)

### T2.1 — `SlackClient` port + raw-fetch adapter — list/history/replies + typed errors

#### Objective
A narrow, hermetically-testable Slack read client: paginated channel-list (member filter) + history (oldest watermark) + replies + the ok:false/429 typed-error taxonomy.

#### Why this step (action + reasoning)
1. **What:** add `slack-client.ts` — a `SlackClient` port `{ listChannels(cursor?):Promise<{channels: SlackChannel[], nextCursor:string}>; getHistory(channel, opts:{oldest?, cursor?}):Promise<{messages: SlackMessage[], nextCursor:string}>; getReplies(channel, threadTs, cursor?):Promise<{messages: SlackMessage[], nextCursor:string}> }` where `SlackChannel={id,name,isMember}`, `SlackMessage={ts, threadTs?, text, user?, replyCount?, subtype?}`. `createSlackClient(botToken, fetchImpl?)` builds a raw-fetch adapter: `fetch(`${API}/conversations.list?${URLSearchParams}`, {headers:{Authorization:`Bearer ${botToken}`}})`; parse JSON; `if (body.ok===false) throw mapSlackError(body.error, status)`; on `status===429 || body.error==='ratelimited'` throw `SlackApiError` with `retryAfter` (the `Retry-After` header seconds, default 1); cursor from `response_metadata.next_cursor` (loop terminator = `''`). `listChannels` requests `types=public_channel,private_channel` + returns `isMember` per channel. `getHistory` passes `oldest` when set + `limit` (default 200). `mapSlackError` classifies: fatal (`invalid_auth`/`token_revoked`/`account_inactive`/`not_authed`/`token_expired`/`missing_scope`) / per-channel-skip (`not_in_channel`/`channel_not_found`) / retryable (`ratelimited`).
2. **Why now:** the Slack REST shapes + error taxonomy must be quarantined here before the connector consumes them.

#### Files to edit
```
packages/api/src/server/connectors/slack-client.ts (NEW)
packages/api/src/server/connectors/slack-client.test.ts (NEW)
```

#### Deep file dependency analysis
New module; imports nothing but `node` fetch types. Exposes `SlackApiError` + the port reused by the connector (T3.1). No existing caller until Phase 3/4.

#### TDD
RED: `test_list_channels_paginates_and_flags_membership` — a fake fetch returns 2 pages (`response_metadata.next_cursor`) → all channels + `isMember` mapped; loop stops on `next_cursor:''`.
RED: `test_get_history_passes_oldest_and_paginates` — `getHistory(ch,{oldest:'123.4'})` → the request carries `oldest=123.4`; a 2-page history threads the cursor.
RED: `test_get_replies_returns_parent_plus_replies` — `getReplies(ch, 'T1')` → the parent + replies messages.
RED (negative): `test_ok_false_token_revoked_is_fatal` — `{ok:false, error:'token_revoked'}` on HTTP 200 → `SlackApiError` classified fatal (non-retryable).
RED (negative): `test_ok_false_not_in_channel_is_skippable` — `{ok:false, error:'not_in_channel'}` → `SlackApiError` classified per-channel-skip.
RED (negative): `test_429_is_retryable_with_retry_after` — HTTP 429 + `Retry-After: 3` → `SlackApiError{retryable:true, retryAfter:3}`; ALSO `{ok:false, error:'ratelimited'}` on 200 → retryable.
GREEN: implement the adapter + `mapSlackError` (single choke point).
REFACTOR: extract the `URLSearchParams` + ok-check into one `call(method, params)` helper.
VERIFY: `pnpm --filter @usetheo/rag-api test slack-client`

#### Concurrency tests
(none — single-threaded). Stateless per-call adapter; no shared mutable state.

#### Failure scenarios
The token-revoked / not-in-channel / 429 negative cases above each assert the SPECIFIC typed error + classification.

#### Acceptance Criteria
- [ ] `listChannels` paginates + flags `isMember`; `getHistory` passes `oldest` + paginates; `getReplies` returns parent+replies — asserted via `pnpm --filter @usetheo/rag-api test slack-client`.
- [ ] `mapSlackError` classifies fatal vs skip vs retryable; 429 (status OR `ratelimited` body) → `retryAfter` — asserted (negative cases).
- [ ] The bot token is sent as `Authorization: Bearer` and never logged; `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test slack-client` reports 0 failing tests.

## Phase 3: the Slack connector

### T3.1 — `SlackConnector` — cursor-map watermark discover + thread-assembling fetch + renderSlackText

#### Objective
Implement the `Connector` port over `SlackClient`: per-channel watermark discover + thread-granular refs + mention-stripped fetch.

#### Why this step (action + reasoning)
1. **What:** add `slack-connector.ts` — `createSlackConnector(client:SlackClient, deps?:{maxRetries?, sleep?, onSkip?})` returns `{ providerId:'slack', discover, fetch }`. `discover(cursor)`: `parseCursor` the `{channelId:latest_ts}` map; `listChannels` paginated → filter `isMember`; for each channel run `getHistory(ch,{oldest:map[ch]})` paginated with a bounded Retry-After retry (mirror M14 `deltaWithRetry`; a `not_in_channel`/`channel_not_found` → skip channel + `onSkip`; a fatal error propagates); for each message: a reply (`threadTs && threadTs!==ts`) → skip; a thread root (`threadTs===ts && replyCount>0`) → cache `{isThread:true, channel, ts}` + emit `SourceRef{externalId:`${ch}:${ts}`, name:`#${channelName}`, mimeType:'text/plain', modifiedTime:ts, removed:false}`; a standalone (no threadTs) → cache `{isThread:false, channel, ts, text: renderSlackText(msg.text)}` + emit the same-shape ref. Track `newest_ts` per channel; write `nextMap[ch]` only after the channel drains. `nextCursor = JSON.stringify(nextMap)`. `fetch(ref)`: split `${ch}:${ts}` on the FIRST colon; if the cached entry `isThread` → `getReplies(ch, ts)` paginated → `renderSlackText` each message → join `\n\n` (evict cache on read); else return the cached standalone text.
2. **Why now:** the M17 core; hermetic-testable with the fake `SlackClient`.

#### Files to edit
```
packages/api/src/server/connectors/slack-connector.ts (NEW)
packages/api/src/server/connectors/slack-connector.test.ts (NEW)
```

#### Deep file dependency analysis
Implements `Connector` (`@usetheo/rag/connectors`). Imports the `SlackClient` port + `SlackApiError` (T2.1), `SourceUnavailableError` (`connector-sync.ts`). `external_id="{channel}:{ts}"` is the contract with `resolveIngest`.

#### TDD
RED: `test_first_discover_lists_channels_and_emits_thread_and_standalone_refs` — a fake client (1 channel, 1 thread-root + 1 standalone + 1 reply) → 2 refs (thread + standalone; the reply is NOT emitted), `nextCursor` = `{ch: newestTs}`.
RED: `test_incremental_passes_oldest_per_channel` — cursor `{c1:'100.0'}` → `getHistory('c1',{oldest:'100.0'})`.
RED (EC): `test_reply_message_not_double_emitted` — a reply (`threadTs!==ts`) is skipped.
RED (EC): `test_non_member_channel_skipped` — `isMember:false` channels are not walked.
RED (negative): `test_not_in_channel_skipped_sweep_continues` — one channel errors `not_in_channel` → skipped (cursor untouched) + `onSkip`; other channels still emit.
RED (negative): `test_token_revoked_fails_closed` — a fatal `SlackApiError` propagates (whole run fails closed).
RED: `test_bounded_retry_then_typed_error` — history 429 twice then success → completes; persistent 429 → propagates the typed error.
RED: `test_fetch_thread_assembles_and_strips_mentions` — `fetch` on a thread → `getReplies` → parent+replies joined, `<@U1>`/`<#C1|gen>` rendered.
RED: `test_fetch_standalone_returns_cached_text` — `fetch` on a standalone → the cached rendered text (no getReplies call).
GREEN: implement the connector + `renderSlackText`.
REFACTOR: extract `renderSlackText` + the cursor-map codec if used in >1 place.
VERIFY: `pnpm --filter @usetheo/rag-api test slack-connector`

#### Concurrency tests
(none — single-threaded). Sequential per-channel walk; the single-flight proof is at the sync layer (T5.1).

#### Failure scenarios
`test_not_in_channel_skipped`, `test_token_revoked_fails_closed`, `test_bounded_retry_then_typed_error` — each asserts the typed error + skip/fail-closed behavior.

#### Acceptance Criteria
- [ ] `discover` lists member channels, emits one ref per thread + standalone (a reply is not double-emitted), threads the per-channel `oldest` watermark, and advances `nextCursor` per channel — asserted.
- [ ] `not_in_channel` skips a channel (sweep continues) via `onSkip`; a fatal token error fails the run closed; a bounded 429 retry then a persistent throttle propagates `SlackApiError` — asserted (negative cases).
- [ ] `fetch` assembles a thread + strips mentions; a standalone returns the cached rendered text — asserted; `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test slack-connector` reports 0 failing tests.

## Phase 4: wiring — connect route + factory branch

### T4.1 — `POST /v1/connectors/slack/connect` (bot-token, no-refresh)

#### Objective
A connect route that stores the encrypted bot token with a far-future expiry (no refresh), workspace-scoped, fail-closed.

#### Why this step (action + reasoning)
1. **What:** add the route to `connectors.ts` — near-copy of the Notion route: body `{collection_id, bot_token}`; vault-fail-closed 503; collection-ownership 404; missing `bot_token` → 422; store `OAuthCredential{accessToken: bot_token, refreshToken:'', expiresAt: NO_REFRESH_EXPIRY}` (M13 reuse); `provider_id:'slack'`; never echo the token.
2. **Why now:** the API surface to create a Slack connection.

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts — add the slack connect route
packages/api/tests/contract/connectors.contract.test.ts — slack connect stores encrypted + never echoes; rag:write gated; collection-ownership; no-vault 503
```

#### Deep file dependency analysis
Reuses the vault + collection-ownership guards + `presentConnection` + `NO_REFRESH_EXPIRY` — exactly like Notion. A new `ConnectBody.bot_token` field. `provider_id:'slack'` matches the connectorFactory key.

#### TDD
RED: `test_slack_connect_stores_encrypted_never_echoes_token` — POST with a bot token → 201, response has no token; stored ciphertext ≠ the token; `provider_id==='slack'`.
RED (negative): `test_slack_connect_requires_rag_write` — a read key → 403.
RED (negative): `test_slack_connect_rejects_foreign_collection` — 404.
RED (negative): `test_slack_connect_rejects_missing_token` — missing `bot_token` → 422.
RED (negative): `test_slack_connect_fail_closed_without_vault` — pool + no vault key → 503.
GREEN: add the route.
VERIFY: `pnpm --filter @usetheo/rag-api test connectors.contract`

#### Concurrency tests
(none — single-threaded). Stateless request handler.

#### Failure scenarios
The 403/404/422/503 negative cases each assert the specific typed error body.

#### Acceptance Criteria
- [ ] Valid POST returns `201` with the bot token stored encrypted (`ciphertext !== token`), never echoed, `provider_id==='slack'` — asserted.
- [ ] `rag:write` gated (`403`); foreign collection (`404`); missing token (`422`); no vault (`503`) — asserted (negative cases).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connectors.contract` reports 0 failing tests.

### T4.2 — connectorFactory `slack` branch + composition root

#### Objective
Wire the Slack connector into the worker composition root (the token seam UNCHANGED).

#### Why this step (action + reasoning)
1. **What:** in `worker.ts`: add a `slack` builder to `ConnectorBuilderSet` — `slack:(token)=>createSlackConnector(createSlackClient(token))`; add the `slack` dispatch to `buildConnectorFactory`. `buildTokenServiceFor('slack')` needs NO change — slack (not in `NON_OAUTH_PROVIDERS`, not google/microsoft) already routes to the `fallback` OAuth service (like notion), which returns the never-refreshing token. Import `createSlackConnector`/`createSlackClient` in the dynamic batch. CHANGELOG `(#M17)`.
2. **Why now:** the composition root binds provider→adapter; the token routing is inherited UNCHANGED.

#### Files to edit
```
packages/api/src/worker.ts (slack builder + dispatch + imports)
packages/api/src/worker-boot.test.ts (dispatch assertion; token routing regression)
CHANGELOG.md ([Unreleased] § Added, #M17)
```

#### Deep file dependency analysis
`buildConnectorFactory` gains a `slack` dispatch; `ConnectorBuilderSet` gains `slack`. `buildTokenServiceFor` is NOT modified (slack → fallback, like notion) — a regression test asserts `tokenServiceFor('slack')` returns the OAuth service (not undefined, not a throw when an OAuth service is configured).

#### TDD
RED: `test_connector_factory_dispatches_slack` — `buildConnectorFactory` with a fake `slack` builder → `factory('slack', token)` returns the Slack connector; unknown still throws.
RED: `test_token_service_for_slack_routes_to_oauth_fallback` — `buildTokenServiceFor({google})('slack')` returns the google service (the no-refresh routing, like notion); `('slack')` is NOT undefined (slack is oauth2, not a NON_OAUTH provider).
GREEN: add the branch (no token-seam change).
VERIFY: `pnpm --filter @usetheo/rag-api test worker-boot`

#### Concurrency tests
(none — single-threaded). Boot-time wiring.

#### Acceptance Criteria
- [ ] `connectorFactory('slack', token)` returns a `SlackConnector`; `tokenServiceFor('slack')` routes to the fallback OAuth service (not undefined) — asserted.
- [ ] OAuth/api-key/none dispatch + token services unchanged; unknown provider still throws `unknown provider_id` — asserted (regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0; `CHANGELOG.md [Unreleased] § Added` contains a `(#M17)` entry — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test worker-boot` reports 0 failing tests.

## Phase 5: integration validation + evidence (real Postgres)

### T5.1 — real-PG sync (Slack discover→fetch→resolveIngest by external_id) + cross-tenant isolation

#### Objective
Prove the whole no-refresh OAuth path against real Postgres: a `slack` connection ingests a thread by `external_id="{channel}:{thread_ts}"` (version bump on change), workspace-isolated, with the token resolved via the UNCHANGED no-refresh service.

#### Why this step (action + reasoning)
1. **What:** (a) an in-memory `connector-sync` case (mirror M13/M14): seed a `slack` connection with `{accessToken:botToken, refreshToken:'', expiresAt:NO_REFRESH_EXPIRY}`; run `syncConnection` with a fake `SlackClient` (1 channel, 1 thread) → the real `SlackConnector` via `connectorFactory('slack',...)` + a fake tokenService that returns the token without refreshing; assert the thread is ingested by `external_id` (created), an unchanged re-sync = no-op, and the token service was consulted but NEVER refreshed (far-future expiry). (b) a real-PG cross-tenant isolation test (`slack-connector-isolation-pg.integration.test.ts`, copy `microsoft365-connector-isolation-pg`): a `slack` connection owned by `default` is not resolvable by tenant B; the bot token is encrypted at rest; the connect route fail-closes 503 without a vault.
2. **Why now:** the mandate requires 100%-functional evidence against real PG for the no-refresh OAuth framework path.

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.test.ts — a slack sync case (fake SlackClient + no-refresh token service)
packages/api/tests/integration/slack-connector-isolation-pg.integration.test.ts (NEW) — real-PG cross-tenant isolation
```

#### Deep file dependency analysis
Reuses `syncConnection`, the in-memory repos, and the real-PG connections store + vault. The `slack` case exercises the M13 no-refresh path end-to-end (decrypt → resolve non-refreshing token → SlackConnector).

#### TDD
RED (pre-wiring): a slack connection has no factory branch → sync cannot build the connector.
GREEN (post Phases 1-4): the sync ingests the thread by external_id (created), re-sync unchanged = no-op, the token service is consulted but never refreshes; real-PG: tenant B `get` of tenant A's slack connection → undefined; token encrypted at rest; connect fail-closed 503.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm --filter @usetheo/rag-api test:integration slack-connector-isolation`

#### Concurrency tests
The single-flight `claimForSync` concurrent test is exercised across the new provider by the existing suite (regression guard).

#### Failure scenarios
A `not_in_channel`-skipped channel + a `token_revoked` fail-closed are asserted in the connector unit suite (T3.1); the in-memory sync case proves the created/no-op path.

#### Acceptance Criteria
- [ ] Real path: a Slack `discover→fetch→resolveIngest` ingests a thread by `external_id="{channel}:{thread_ts}"`; unchanged re-sync = no-op; the OAuth token service was consulted but NEVER refreshed (no-refresh proof) — asserted (in-memory repos + fake client).
- [ ] Real-PG: a `slack` connection owned by `default` is not resolvable by tenant B; stored ciphertext contains no plaintext token; connect fail-closes 503 without a vault — asserted.
- [ ] Full suite green (incl. all existing connector tests) — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against real pgvector.

## Coverage Matrix

| Requirement (from ROADMAP M17 DoD) | Task(s) |
|---|---|
| `SlackConnector` adapter (conversations.list + history/replies pagination + oldest watermark) / fetch (message+thread → text) | T2.1, T3.1 |
| `slack` provider descriptor + token exchange reusing the OAuth path; long-lived → reuse M13 no-refresh far-future-expiry UNCHANGED | T1.1, T4.1, ADR-2 |
| Reuse proof: vault/sync/cursor/resolveIngest/isolation/`OAuthTokenService` UNCHANGED — adapter + descriptor + connect route + connectorFactory branch only | T4.2 (no seam change), T5.1 (proof) |
| Incremental (oldest watermark) + isolation + failure scenarios (token revoked / 429 Retry-After / channel-left / message-deleted typed) | T2.1, T3.1, T5.1 |
| Real-PG cross-tenant isolation; bot token encrypted at rest | T5.1 |
| `pnpm -r test`+typecheck+lint green; `/code-quality` PASS; `rag:write` scope + fail-closed vault; secrets never logged/returned; CHANGELOG; `/review` READY_TO_MERGE | T4.1, T4.2, Final Phase |
| Slack Web API via raw REST evaluated at `/deps-audit` (no new dep) | ADR-1, Dependencies |
| external_id = `{channel}:{thread_ts}`; per-channel watermark cursor map | T3.1, ADR-3/ADR-4 |

## Global DoD

- [ ] All 5 phases' task DoDs met.
- [ ] `pnpm -r test` (unit+contract) + `pnpm --filter @usetheo/rag-api test:integration` (real pgvector) green — 0 failures.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 (no new errors; pre-existing warnings only).
- [ ] `/deps-audit` on the slack connector ∈ {PASS, PASS_WITH_CAVEATS} (no new dep → trivially clean).
- [ ] `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Per-verb `rag:write` scope on the connect route; fail-closed vault (503); bot token never logged or returned.
- [ ] `CHANGELOG.md [Unreleased] § Added` has the `(#M17)` entry.
- [ ] Files stay within the ~500 LoC budget per `rules/architecture.md`.
- [ ] `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

The plan is NOT complete until the full chain passes:
1. `pnpm -r typecheck` + `pnpm -r lint` — 0 errors.
2. `pnpm -r test` — all unit+contract green.
3. `THEORAG_PG_URI=… pnpm --filter @usetheo/rag-api test:integration` — all real-PG green (incl. the new Slack isolation test).
4. `/deps-audit slack-connector` — no new dependency (raw fetch).
5. `/code-quality slack-connector` — verdict ∈ {PASS, PASS_WITH_CAVEATS}.
6. `/review slack-connector` — READY_TO_MERGE.

If any step fails, the plan failed — loop back, do not ship.
