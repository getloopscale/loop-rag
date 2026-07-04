# Blueprint — Slack connector (M17)

**Slug:** `slack-connector`
**Date:** 2026-07-04
**Milestone:** M17 — the highest-value conversational-knowledge source (OAuth2 bot token).
**Terminal artifact of:** cycle-discover. Consumed by `/to-plan`.

## Objective

Add a `slack` source connector that ingests messages + threads from the channels a bot is a
member of, mapping each thread/message to `external_id`, incrementally via a per-channel
`latest_ts` watermark — reusing the M12 sync foundation AND the M13 no-refresh (far-future
expiry) OAuth token pattern UNCHANGED. Slack is a "mild variation on the proven OAuth path"
(long-lived `xoxb-` bot token, no refresh — identical to Notion), so the framework touch is
the smallest yet: descriptor + client + connector + connect route + `connectorFactory` branch.

## Prior Art & Related Work

Deep research (2 agents): reference prior art + authoritative Slack Web API mechanics
(docs.slack.dev). Honest scope: only **llama-index `SlackReader`** has real read-side Slack
ingestion; composio shows the canonical `conversations.list`+`{ok:false}` shape (write-side
bot); nango's `providers.yaml` encodes the canonical pagination/retry/no-refresh config;
r2r/anythingllm have NO Slack connector. **No reference resolves `<@U…>` mentions** (all keep
raw text) and **none implements a stored per-channel watermark** — M17 combines llama-index's
`oldest` window with M14's cursor-map shape.

## § 1 — Slack → `Connector` port mapping (the core technique)

The connector is "M14's multi-resource cursor-map with M13's timestamp watermark". Model on
`microsoft365-connector.ts` (cursor-map + composite id + `deltaWithRetry` + per-resource fail
isolation) + `notion-connector.ts` (watermark + long-lived token + text-first `fetch`).

- **`discover(cursor?)`** — parse the `{channelId: latest_ts}` JSON cursor (M14 `parseCursor`
  precedent, `microsoft365-connector.ts:40-53`; empty/unparseable → `{}` = first sync). List the
  channels the bot is IN (`conversations.list` paginated on `response_metadata.next_cursor`,
  filter `is_member === true`). For each channel: `conversations.history(channel,
  oldest=cursorMap[channel])` paginated (newest-first; `oldest` is **EXCLUSIVE** by default → a
  watermark = last-seen `ts` cleanly skips seen messages). For each history message:
  - a **thread root** (`thread_ts === ts && reply_count > 0`) → emit one `SourceRef` for the
    thread, `externalId = "{channelId}:{thread_ts}"`;
  - a **standalone** message (no `thread_ts`) → emit one `SourceRef`,
    `externalId = "{channelId}:{ts}"`;
  - a **reply** (`thread_ts !== ts`) → SKIP (it is gathered via its thread root).
  Track `newest_ts = max(ts)` per channel; write it into `nextMap[channel]` ONLY after the
  channel drains (per-channel fail-isolation — a mid-channel failure leaves that channel's
  cursor unadvanced → retried next run, copying M14 `microsoft365-connector.ts:122-144`).
  `nextCursor = JSON.stringify(nextMap)`.
- **`fetch(ref)`** — split the composite id on the FIRST colon (M14 EC-1; channel IDs `C…` are
  colon-free). The connector caches each yielded message's history text + a `isThread` flag +
  `channel`/`ts` at discover-time (like the web crawler's `pageCache`); in `fetch`: a thread →
  `conversations.replies(channel, ts=thread_ts)` (paginated) → assemble parent+replies text
  (`\n\n`-joined, llama-index `base.py:158`); a standalone → return the cached single-message
  text (0 extra API calls). All text runs through `renderSlackText` (mention strip).
  `mimeType='text/plain'`; `modifiedTime = latest_ts_in_thread`.

## § 2 — Auth: reuse M13 no-refresh (the "framework UNCHANGED" proof)

The `xoxb-` bot token is long-lived with NO refresh (docs.slack.dev: bot tokens do not expire
unless rotation is opt-in — not used). This is EXACTLY Notion's model:

- The connect route stores `OAuthCredential{ accessToken: botToken, refreshToken: '',
  expiresAt: NO_REFRESH_EXPIRY }` — byte-identical to the Notion route
  (`connectors.ts:150`, `NO_REFRESH_EXPIRY = Number.MAX_SAFE_INTEGER`).
- `tokenService('slack')` routes through `buildTokenServiceFor` → the fallback OAuth service
  (like notion). `resolveAccessToken(cred)` sees the far-future `expiresAt` → returns the stored
  bot token WITHOUT calling any refresher. The `OAuthTokenService` + the seam are UNCHANGED.
- No token refresher, no new seam — the smallest framework touch of any connector milestone.

**Descriptor:** `slackDescriptor{ providerId:'slack', authMode:'oauth2', authorizationUrl:
'https://slack.com/oauth/v2/authorize', tokenUrl: 'https://slack.com/api/oauth.v2.access',
authorizeParams:{responseType:'code',accessType:'online'}, defaultScopes:['channels:read',
'channels:history','groups:read','groups:history'], apiBaseUrl:'https://slack.com/api' }`
(grounded: nango `providers.yaml:19408-19435`).

## § 3 — Coverage Corner 1 — Integration Tests

- **`SlackClient` adapter unit tests** (hermetic, injected `fetch`): `listChannels` paginates on
  `response_metadata.next_cursor` + filters `is_member`; `getHistory` paginates + passes
  `oldest`; `getReplies` returns parent+replies; the `{ok:false, error}`-on-HTTP-200 mapping →
  typed `SlackApiError` (fatal vs skip vs retryable classification); 429 (HTTP status OR
  `error:ratelimited`) → typed retryable with `Retry-After`.
- **`SlackConnector` unit tests** (hermetic, fake `SlackClient`): first sync lists channels +
  emits thread/standalone SourceRefs by `external_id`; the cursor map advances per channel;
  incremental sync passes the saved `oldest` per channel; a reply message is not double-emitted;
  a `not_in_channel`/`channel_not_found` channel is skipped (sweep continues); a `token_revoked`
  fails the run fail-closed; bounded 429 retry then a persistent 429 propagates; `fetch`
  assembles a thread + strips mentions; a standalone returns the cached text.
- **`renderSlackText` unit tests**: `<@U123>` → placeholder, `<#C1|name>` → `name`,
  `<https://x|label>` → `label`, `<https://x>` → `https://x`, `<!here>` → `@here`, entity
  unescape (`&amp;`/`&lt;`/`&gt;`) applied LAST.
- **connect route contract tests**: `POST /v1/connectors/slack/connect` stores the bot token
  encrypted (never echoed), `provider_id:'slack'`, `rag:write` gated (403), foreign collection
  (404), missing token (422), no vault → 503 (fail-closed).
- **connector-sync in-memory parity** (mirror M13/M14): a `slack` connection → the sync resolves
  the token via the (fallback) OAuth service (no refresh — far-future expiry), runs the connector
  via `connectorFactory('slack', botToken)`, ingests threads by `external_id`; unchanged re-sync
  = no-op; the OAuth token service is consulted but never refreshes.
- **real-PG isolation** (mirror `microsoft365-connector-isolation-pg`): a `slack` connection owned
  by `default` is not resolvable by tenant B; the bot token is encrypted at rest.

## § 4 — Coverage Corner 2 — Dependencies

- **NONE new (Rule 9 / ADR-1).** Raw `fetch` over ~3 read endpoints (`conversations.list`/
  `.history`/`.replies`) — the project's established connector convention (Notion/MS Graph both
  raw-fetch). `@slack/web-api` REJECTED: it anchors on `axios` below the CVE-patched line
  (CVE-2025-62718 / CVE-2026-40175 SSRF), ~12 transitive deps, and a SECOND HTTP stack alongside
  the project's injected `fetch`. The raw wrapper is ~70 lines with zero deps + fully hermetic.
- REUSE: `OAuthTokenService` + `NO_REFRESH_EXPIRY` (M13), `parseCursor`/`deltaWithRetry` shape
  (M14), the vault/connections store/`resolveIngest`/isolation (M12) — all UNCHANGED.

## § 5 — Coverage Corner 3 — Tools

- **Client:** `fetch(`${apiBase}/conversations.history?${URLSearchParams}`, {headers:{
  Authorization:`Bearer ${botToken}`}})`; parse JSON; `if (!body.ok) throw mapSlackError(body.error,
  status)`; on 429 (status===429 OR error==='ratelimited') throw `SlackApiError` with
  `retryAfter` from the `Retry-After` header (seconds). Cursor loop while `next_cursor !== ''`.
- **2026 rate limits (config-driven):** non-Marketplace apps get `conversations.history`/`.replies`
  at **1 req/min + limit 15** (effective for existing installs 2026-03-03). Make `historyPageSize`
  + inter-request pacing config-defaulted (default limit 200 for Marketplace/internal; the
  connector honors `Retry-After` exactly). Documented as a known operational constraint.
- **Vitest hermetic:** inject a fake `fetch`/`SlackClient`; no Slack network in the suite.

## § 6 — Coverage Corner 4 — Techniques

- **Error taxonomy (Slack):** HTTP 200 + `{ok:false, error}`. `mapSlackError`:
  `invalid_auth`/`token_revoked`/`account_inactive`/`not_authed`/`token_expired`/`missing_scope`
  → FATAL (fail-closed, non-retryable); `not_in_channel`/`channel_not_found` → per-channel SKIP;
  `ratelimited` (or HTTP 429) → retryable with `Retry-After`. (nango `slack.service.ts:789-792`
  confirms the ok:false-on-200 quirk.)
- **Watermark (per-channel):** the newest `ts` string (Unix-seconds.microseconds — store the
  EXACT string, never a parsed float — precision must survive). `oldest` exclusive → clean skip.
- **Thread discriminator:** parent `thread_ts === ts`; reply `thread_ts !== ts`; standalone no
  `thread_ts` (docs.slack.dev conversations.replies). Only fetch replies for a root with
  `reply_count > 0` (avoid llama-index's per-message replies call — wasteful).
- **Mention render (best-effort, deterministic, zero API):** regex `<(.*?)>` — keep the text
  after the last `|`; bare `<@U…>` → `@U…`; specials → `@here`/`@channel`/`@everyone`; bare link
  keeps the URL; unescape `&amp;`/`&lt;`/`&gt;` LAST. `users.info` name resolution is a deferred
  follow-up (needs `users:read`; no reference does it).
- **Per-channel fail isolation:** a `not_in_channel`/`channel_not_found` on one channel skips it
  (cursor untouched) + continues; a fatal token error propagates fail-closed (M14 403-skip +
  s3 vanished-object precedents).

## § 7 — ADRs

- **ADR-1 — raw `fetch`, NO `@slack/web-api`.** *Alternatives:* `@slack/web-api` WebClient
  (built-in retry/pagination/rate-limit) — REJECTED: axios-below-CVE-line + ~12 deps + a second
  HTTP stack for 3 endpoints (Rule 9 net-negative). *Chosen:* raw fetch (Notion/MS Graph
  precedent). The one risk (Retry-After correctness) is covered by tests.
- **ADR-2 — reuse M13 no-refresh (far-future expiry); `OAuthTokenService` UNCHANGED.**
  *Alternatives:* a Slack token refresher — REJECTED: bot tokens don't refresh (rotation opt-in,
  unused). *Chosen:* store `{accessToken:botToken, refreshToken:'', expiresAt:NO_REFRESH_EXPIRY}`
  like Notion; `tokenService('slack')` routes to the fallback OAuth service which never refreshes.
- **ADR-3 — cursor = `{channelId: latest_ts}` JSON map; per-channel watermark.** *Alternatives:*
  a global watermark (WRONG — each channel has its own `ts` timeline); serialize the frontier
  (unbounded). *Chosen:* M14's cursor-map shape + `oldest`-exclusive watermark; sha-dedup makes
  a re-scan cheap.
- **ADR-4 — one `SourceRef` per THREAD (root+replies as one text unit), standalone = one unit.**
  *Alternatives:* whole-channel-as-one-Document (llama-index — too coarse for RAG retrieval);
  per-message (too granular, explodes). *Chosen:* thread-granular (`external_id` = thread_ts) —
  the RAG-optimal unit.
- **ADR-5 — mentions best-effort strip (no `users:read`); message-edit re-sync deferred.**
  *Alternatives:* `users.info` resolution — deferred (extra scope + API calls; no reference does
  it). *Chosen:* deterministic string transform. KNOWN LIMITATIONS (documented): mentions stay
  as `@U…` placeholders; a Slack EDIT keeps the same `ts` so a `ts`-watermark misses edits to
  already-synced messages (sha-dedup only catches an edit if the message is re-fetched) — same
  posture as every reference; a v2 follow-up.

## § 8 — Failure scenarios (mapped to the M17 DoD)

| Scenario | Slack signal | Handling |
|---|---|---|
| Token revoked / invalid | `{ok:false, error:'token_revoked'\|'invalid_auth'\|'account_inactive'}` (HTTP 200) | typed FATAL `SlackApiError` → connection `error`, cursor not advanced (fail-closed, re-auth) |
| Missing scope | `{ok:false, error:'missing_scope'}` | typed FATAL → connection `error` |
| Channel left / not found | `{ok:false, error:'not_in_channel'\|'channel_not_found'}` | skip that channel, continue others (cursor untouched) |
| Rate limited | HTTP 429 OR `{ok:false, error:'ratelimited'}` + `Retry-After` | bounded retry honoring `Retry-After`; persistent → typed retryable → connection `error`, cursor intact |
| Message deleted mid-sync | absent from history/replies | naturally not emitted (no crash) |

## Cross-references

- Reference (SlackReader history+replies+429 loops): `knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-slack/llama_index/readers/slack/base.py`
- Reference (canonical Slack OAuth/pagination/no-refresh config): `knowledge-base/references/nango/packages/providers/providers.yaml`
- Reference ({ok:false}-on-200 + paginated conversations.list): `knowledge-base/references/composio/docs/examples/standup-slackbot/api/_utils/slack.ts`
- The M14 template (cursor-map + composite id + deltaWithRetry): `packages/api/src/server/connectors/microsoft365-connector.ts`
- The M13 template (watermark + long-lived token + text-first fetch): `packages/api/src/server/connectors/notion-connector.ts`
- The no-refresh connect-route pattern: `packages/api/src/server/handlers/connectors.ts` (notion route, `NO_REFRESH_EXPIRY`)
- The reused OAuth token service: `packages/api/src/server/connectors/oauth-token-service.js`
