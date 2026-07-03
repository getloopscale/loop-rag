# Discovery Plan: Second OAuth Connector (Notion) — prove the M12 Connector framework generalizes

**Slug:** `notion-connector`
**Owner:** M13 CYCLE
**Created:** 2026-07-03
**Milestone:** M13 — Second OAuth connector (Notion)

## Context

M12 shipped the connector foundation + Google Drive ([[project-connectors-platform-pivot]]). M13 adds **Notion** as the second OAuth connector to PROVE the `Connector` DIP port generalizes beyond one provider. The reference repos already cover Notion — no new clones. The discovery must lock the Notion specifics that differ from Google Drive (no token refresh; a cursor/timestamp incremental model instead of a `changes` API; a search→blocks→text content shape) and confirm which M12 pieces reuse UNCHANGED vs the single expected generalization point (the sync's provider-specific factory).

## Objective

Produce a blueprint that (a) confirms Notion's OAuth token has NO refresh (long-lived) and how the M12 `OAuthTokenService` reuses unchanged; (b) locks the Notion content shape (search → blocks/children → rich_text flatten) + the `notion-version` header; (c) fixes the incremental-sync mechanism (a `last_edited_time` watermark cursor, since Notion has no `changes` API) and confirms it fits the `Connector.discover(cursor)→{sources,nextCursor}` port unchanged; (d) names the ONE core generalization (the Drive-specific `driveClientFactory` → a provider-dispatched `connectorFactory`). Success = every question answered with a verified `.claude/knowledge-base/references/**` citation + an explicit reuse-vs-new-code map.

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

- **nango** — `packages/providers/providers.yaml` (the `notion:` provider block, ~13872).
- **llama-index** — `llama-index-integrations/readers/llama-index-readers-notion/llama_index/readers/notion/base.py` + its test.
- **composio** — `ts/packages/cli/test/__fixtures__/notion-*.json` (block/API shapes).
- **theo-rag (self)** — the M12 `Connector` foundation (`packages/api/src/server/connectors/*`, `packages/core/src/domain/connectors/connector.ts`) as the framework to reuse.

### Out-of-Scope (explicit)

- Notion write operations (append/archive/comment) — theo-rag is a READ connector.
- Notion databases beyond page content (the `query_database` path) — pages first; databases a follow-up.
- Google Drive changes (already shipped M12).
- Connectors beyond Notion (Slack/S3 are M14+).

## ADRs

### D1 — Reference roles: Nango (provider config) + llama-index (content reader) primary; composio (shapes) corroborates

Nango's `notion:` provider is the OAuth + pagination config source; llama-index's Notion reader is the search→blocks→text algorithm source; composio's fixtures corroborate the block schema. **Alternative rejected:** the `@notionhq/client` SDK docs as the primary source — rejected (the refs are concrete code, and Rule 9 evaluation of the SDK is Q2).

### D2 — The reuse-vs-new-code map is the keystone (framework-generalization proof)

The milestone's whole point is that adding Notion needs an adapter + descriptor only. The blueprint MUST produce an explicit map: which M12 modules are reused UNCHANGED (vault, connections table, sync worker, resolveIngest, OAuthTokenService) vs the ONE expected generalization (the provider-specific factory in the sync) vs genuinely-new code (NotionConnector, Notion client, descriptor, token exchange). **Alternative rejected:** treating any sync-core edit as a failure — rejected (a provider-dispatched factory is the correct abstraction refinement, not a leak; the design-review trigger is any edit to the vault/resolveIngest/cursor semantics).

### D3 — Time budget: nango 0.5h, llama-index 1.5h, composio 0.5h. Per-question stop once a verified path answers it.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — grep/map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does llama-index deterministically test the Notion block→text reader (fixture pages → expected text)? | tests | `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/tests/test_readers_notion.py` | `grep -n 'def test_\|mock\|responses\|rich_text' references/llama-index/.../readers/llama-index-readers-notion/tests/test_readers_notion.py` | Read the test: capture the mocked-HTTP + fixture-block → asserted-text shape theo-rag mirrors for a hermetic NotionConnector test | The deterministic block→text test seam (mock Notion HTTP, fixture blocks, asserted plain text) |
| Q2 | Should theo-rag use `@notionhq/client` or raw REST for the Notion adapter (Rule 9)? | deps | `.claude/knowledge-base/references/composio/ts/packages/cli/test/__fixtures__/notion-append-text-blocks.json`, `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/llama_index/readers/notion/base.py` | inspect whether the refs use an SDK or raw HTTP | Read `base.py:12,14` (raw REST endpoints) + note composio fixtures are raw JSON | A Rule-9 verdict: raw REST (fetch, the M12 pattern) vs `@notionhq/client`; the deps to add (if any) |
| Q3 | What is the Notion provider descriptor (OAuth header-auth, `notion-version`, cursor pagination) + is there a refresh flow? | tools | `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` | `grep -n '^notion:\|authorization_url\|token_url\|authorization_method\|notion-version\|next_cursor\|refresh' references/nango/packages/providers/providers.yaml` | Read `providers.yaml:13872-13904` (notion block) | The descriptor fields (authorize/token URLs, header auth, `notion-version: 2022-06-28`, `next_cursor`/`start_cursor`/`page_size`) + confirmation there is NO refresh (long-lived token) |
| Q4 | Notion's OAuth token has NO refresh — how does the M12 `OAuthTokenService` reuse UNCHANGED for a no-refresh provider? | techniques | `.claude/knowledge-base/references/nango/packages/providers/providers.yaml`, self: `packages/api/src/server/connectors/oauth-token-service.js` | confirm no refresh_params on `notion:` (contrast `notion-mcp:` which has them) | Read `providers.yaml` notion vs notion-mcp; map to the M12 service `resolveAccessToken` (refresh only when `expiresAt - now < 5min`) | The reuse: store the Notion token with a far-future `expiresAt` so the refresher is NEVER called — zero change to the OAuth service (the framework tolerates a no-refresh provider) |
| Q5 | What is Notion's search→blocks→text extraction (recursive rich_text flatten)? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/llama_index/readers/notion/base.py` | `grep -n 'SEARCH_URL\|BLOCK_CHILD_URL\|_read_block\|read_page\|rich_text\|next_cursor' references/llama-index/.../notion/base.py` | Read `base.py:12,14,57-101` (`_read_block` recursive) + `:76-80` (rich_text→content) + `:132` (`read_page`) | The `search()`→page-ids→`read_page()`→`_read_block()` recursive rich_text→`text.content` flatten algorithm the NotionConnector adapter implements |
| Q6 | What is Notion's incremental-sync mechanism (no `changes` API), and does it fit the `Connector.discover(cursor)` port + the M12 sync's factory generalization? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-notion/llama_index/readers/notion/base.py`, `.claude/knowledge-base/references/nango/packages/providers/providers.yaml`, self: `packages/api/src/server/connectors/connector-sync.js` | confirm no `last_edited_time` server filter (search is cursor-only) | Read `base.py:167-191` (search, no timestamp filter) + `nango:13899-13900` (cursor) + the M12 `connector-sync.ts` factory | The incremental design: a `last_edited_time` watermark cursor (search sorted desc, emit pages newer than the cursor, nextCursor = newest last_edited_time) — fits `discover(cursor)→{sources,nextCursor}` unchanged; + the ONE core edit (`driveClientFactory`→`connectorFactory(providerId,accessToken)→Connector`) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2 | Covered |
| Tools | Q3 | Covered |
| Techniques | Q4, Q5, Q6 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `references/{project}/{path}` in the row exists | Mark Qx BLOCKED "path not found", continue |
| Q4 keystone | Q4 confirms NO refresh_params on the `notion:` provider (cited) | Mark Q4 BLOCKED, re-iterate |
| Q6 keystone | Q6 produces the explicit reuse-vs-new-code map (framework-generalization proof) | Refuse promise, continue iterating |
| Before promising complete | All 4 coverage corners populated + the reuse map present | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 6 questions answered with verified `.claude/knowledge-base/references/{...}` citations (zero fabricated)
- [ ] All four coverage corners populated
- [ ] The blueprint contains the reuse-vs-new-code map (which M12 modules reuse unchanged; the one generalization; the new adapter/descriptor/client)
- [ ] ≥ 1 ADR (the no-refresh token handling; the incremental watermark; the factory generalization)

## Global Definition of Done

- `/discover-plan-confidence` ≥ SHIPPABLE_WITH_CAVEATS on this plan.
- `/discover-execute` produces `notion-connector-blueprint.md`; `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS.

## Related

- Predecessor: `.claude/knowledge-base/plans/connector-foundation-plan.md` (M12 — the framework being reused)
- Strategic pivot: [[project-connectors-platform-pivot]]
- Rules: `.claude/rules/architecture.md` (DIP), `.claude/rules/parsimony-ladder.md` (reuse the M12 framework + raw REST), `.claude/rules/error-handling.md` (typed Notion API errors), `.claude/rules/testing.md` (hermetic Notion test)
