---
slug: web-crawler-connector
milestone_id: M16
created_at: 2026-07-04
goal: Add a Web-crawler (web) source connector with no OAuth and no stored credential, proven by a real-PG sync test ingesting crawled pages by external_id=url + an SSRF guard that blocks private/loopback/metadata IPs + a cross-tenant isolation test.
---

# Plan: Web-crawler / URL connector — the no-auth axis — M16

## Goal

Add a `web` source connector that crawls a bounded, same-domain BFS frontier from a seed URL
(respecting robots.txt), ingesting each page by `external_id=normalizedUrl`, with NO OAuth and
NO stored credential — proven by a real-Postgres sync test that crawls a fake site and ingests
pages, an SSRF guard test that blocks private/loopback/link-local/metadata IPs on every fetch
and redirect hop, and a cross-tenant isolation test, with credential-bearing (oauth/api-key)
connectors provably unchanged.

## Context

theo-rag has proven oauth2 (M12–14) and api-key (M15) connectors. M16 is the no-auth proof:
a `web` connection has no credential at all — the sync must skip BOTH the token step AND
credential decryption, and the vault becomes optional. The load-bearing risk is SSRF (a tenant
seed URL is attacker-adjacent). Grounded by the discovery blueprint
(`.claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md`, 2 research agents: reference prior art + authoritative
OWASP/RFC-9309/undici/ipaddr.js mechanics). Honest finding: NO reference implements robots.txt
or an SSRF guard on its crawl path — M16 builds both.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Why it exists / role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~172 | 2f37d16 (M15) | Domain `Connector` port + `ProviderDescriptor.authMode` + provider descriptors |
| `packages/core/src/domain/connectors/connector.test.ts` | ~90 | M15 | Descriptor assertions |
| `packages/api/src/server/connectors/connector-sync.ts` | ~230 | dcea828 (M15) | `syncConnection` — the credential-resolution seam (M16 adds the plaintext/no-decrypt branch) |
| `packages/api/src/server/connectors/connector-sync.test.ts` | ~530 | M15 | Sync unit tests (per-provider parity) |
| `packages/api/src/server/handlers/connectors.ts` | ~250 | M15 | Connect routes (google/notion/microsoft-365/s3) |
| `packages/api/tests/contract/connectors.contract.test.ts` | ~340 | M15 | Connect-route contract tests |
| `packages/api/src/worker.ts` | ~770 | M15 | Composition root: `buildConnectorFactory` / `buildTokenServiceFor` + gate |
| `packages/api/src/worker-boot.test.ts` | ~280 | M15 | Pure-helper wiring tests |
| `packages/api/src/server/connectors/ssrf-guard.ts` | (NEW) | — | `assertPublicUrl` — resolve→validate IP via ipaddr.js (the security unit) |
| `packages/api/src/server/connectors/web-page-fetcher.ts` | (NEW) | — | `PageFetcher` port + undici-Agent SSRF-pinned fetch adapter + robots.txt wrapper |
| `packages/api/src/server/connectors/web-crawler-connector.ts` | (NEW) | — | `WebCrawlerConnector` implementing the Connector port (bounded BFS) |
| `packages/api/package.json` | — | — | add `undici`, `robots-parser`, `ipaddr.js` (direct) |
| `CHANGELOG.md` | — | — | `[Unreleased] § Added` entry (#M16) |

### Current callers / dependents

- `syncConnection` (`connector-sync.ts:96`) called by the worker `connectorSync` closure + `connector-sync.test.ts`. Signature UNCHANGED; only the credential-resolution branches on empty iv/tag.
- `buildConnectorFactory` / `buildTokenServiceFor` (`worker.ts`) called by `bootWorker` + `worker-boot.test.ts`. `ConnectorBuilderSet` gains a `web` key; `buildTokenServiceFor` adds `web` to the no-credential set (returns `undefined`).
- `ProviderDescriptor.authMode` (`connector.ts:65`) asserted in `connector.test.ts`; widening `'none'` is additive.
- `registerConnectorsRoutes` (`connectors.ts:60`) wired at `app.ts:493`; the new route is additive.
- `fileToText` / `isSupportedMime` (`file-to-text.ts:57`) reused unchanged by the connector for HTML→text.

### Domain glossary

- **`SourceRef`** — `{externalId, name, mimeType, modifiedTime?, removed?}`. For web, `externalId = normalizedUrl`.
- **`Connector` port** — `discover(cursor?) → {sources, nextCursor}` + `fetch(ref) → {text, mimeType}`.
- **`PageFetcher`** (NEW) — narrow DIP port: `fetchPage(url) → {status, contentType, body} | null` + `fetchRobots(origin) → string|null`. The undici/network seam; injected as a fake in tests.
- **`assertPublicUrl(url, {resolve})`** (NEW) — throws `SsrfBlockedError` if the URL's host resolves to a non-public IP or the scheme is not http(s). The security unit.
- **`SsrfBlockedError` / `SourceUnavailableError`** — typed errors; the latter (existing, `connector-sync.ts:47`) drives the per-source skip.
- **crawl config** — `{seedUrl, maxDepth, maxPages}`, stored PLAINTEXT (non-secret) in `encrypted_credentials` with empty iv/tag (ADR-1).

### Architecture boundaries affected

- DIP: `PageFetcher` + `assertPublicUrl` live in the api connectors layer; `undici` + `robots-parser` are quarantined in the fetcher adapter (crawler + tests depend on the `PageFetcher` port). Domain (`connector.ts`) gains no network import (descriptor only).
- The credential-resolution branch is the ONLY change to the shared `syncConnection` (extends the M15 seam).

## Prior Art & Related Work

- Discovery blueprint: `.claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md` (4 corners + 6 ADRs).
- Reference (BFS + dual bound): `.claude/knowledge-base/references/anythingllm/collector/utils/extensions/WebsiteDepth/index.js`.
- Reference (exact-hostname same-domain + correct SSRF block-list, webhook-only): `.claude/knowledge-base/references/superglue/packages/shared/utils.ts`.
- Reference (FIFO-BFS + max_depth): `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-web/llama_index/readers/web/whole_site/base.py`.
- The M15 precedent to copy (connector + client port + tests + wiring): `packages/api/src/server/connectors/s3-connector.ts` + `s3-client.ts`.

## ADRs

### ADR-1 — Credential-less storage: plaintext config in `encrypted_credentials`, empty iv/tag; sync branches on empty iv/tag

A `web` connection stores `{seedUrl, maxDepth, maxPages}` as PLAINTEXT JSON in
`encrypted_credentials` with `credentials_iv=''`/`credentials_tag=''` (`schema.ts:532-534` are
`text NOT NULL`, so empty strings, not NULL). `syncConnection` branches BEFORE decrypt: empty
iv/tag → `credentialMaterial = conn.encrypted_credentials` (no vault, no decrypt); else the
existing decrypt+tokenService path. *Rejected:* (a) a migration adding a `config` column —
heavier framework touch (DoD: "reuse UNCHANGED, only the authMode:none branch"); (b) nullable
iv/tag — a migration + NULL check is no cleaner than empty-string. *Rule:* `rules/architecture.md`
(composition root owns wiring) + `rules/parsimony-ladder.md` (no migration).

### ADR-2 — Cursor = `''` (full bounded re-crawl); sha-dedup handles change detection

`discover` returns one bounded BFS sweep; `nextCursor=''` (next run re-crawls). Copies the
s3-connector model (`s3-connector.ts:6-9`); `resolveIngest` sha256 dedup makes unchanged pages
cheap. *Rejected:* serialize frontier into the cursor (unbounded bloat); ETag/Last-Modified
watermark (no reference does it — deferred).

### ADR-3 — SSRF guard: hand-rolled orchestration + `ipaddr.js` range math + `undici` Agent IP-pinning + `redirect:'manual'` re-validation

`assertPublicUrl` resolves the host (`dns.lookup {all:true}`), validates EVERY IP is public
unicast (`ipaddr.js .range()==='unicast'`, un-map IPv4-mapped IPv6), throws `SsrfBlockedError`
otherwise; rejects non-http(s) schemes. The production fetcher pins the validated IP via a
`undici.Agent` `connect.lookup` (eliminates fetch's second lookup — the DNS-rebind TOCTOU
OWASP flags) and re-runs the guard on every redirect hop (`redirect:'manual'`, hop cap).
*Rejected:* `ssrfcheck` (shipped a multicast bypass); `request-filtering-agent` (http.Agent,
doesn't guard native fetch); resolve-validate-without-pin (leaves the TOCTOU gap — this is THE
milestone risk, `SEM WORKAROUNDS`). *Rule:* `rules/error-handling.md` (typed, fail-fast) +
Rule 9 (reuse `ipaddr.js` range math; own the ~30-line orchestration).

### ADR-4 — Reuse the existing rehype HTML loader for page text (no readability dep)

Page text via `fileToText(buf,'text/html',name)` (`file-to-text.ts:57`) — strips
`script/style`. *Rejected:* `@mozilla/readability`+`jsdom` (heavy, own CVEs). Honest tradeoff:
no nav/footer boilerplate stripping — a documented fidelity follow-up. Link extraction reuses
the same hast AST via `unist-util-visit` (present) — no new HTML parser.

### ADR-5 — robots.txt via `robots-parser` + hand-rolled fetch wrapper

`robots-parser` for the RFC 9309 matcher (longest-match + wildcards + tie-break — a hand-rolled
matcher is a documented footgun). Own only the fetch+status policy (2xx→parse, 404→allow-all,
5xx→disallow-all conservative), fetched through the SSRF-guarded `PageFetcher`.

### ADR-6 — v1 scope: link-crawl only (no sitemap seeding), NEW+CHANGED (no deletion reconciliation)

Sitemap.xml seeding + deletion set-diff are documented follow-ups (same posture as M15 ADR-5).
YAGNI for the first no-auth proof.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| SSRF is the load-bearing security risk — a tenant seed can target internal hosts / cloud metadata, incl. DNS-rebinding. | HIGH | `assertPublicUrl` (ipaddr.js range check) on every fetch + every redirect hop; `undici` Agent IP-pinning closes the TOCTOU gap; non-http(s) schemes rejected. Tested as negative cases (127/10/192.168/169.254.169.254/::ffff/file:). | impl |
| The credential-resolution branch touches the shared `syncConnection` — could regress oauth/api-key providers. | MEDIUM | The branch is a strict `if (iv==='' && tag==='')` before the existing path; a regression test asserts s3 + oauth still decrypt + resolve unchanged. | impl |
| Unbounded frontier (dense site / link farm) → resource exhaustion. | MEDIUM | Dual bound: `maxDepth` (default 2) + `maxPages` (default 50), FIFO BFS, visited-set marked at enqueue; per-page byte cap + timeout. Tested. | impl |
| New deps (`undici`, `robots-parser`) CVE surface. | MEDIUM → **RESOLVED** | `/deps-audit` verified `undici@8.7.0`+`robots-parser@3.0.1`+`ipaddr.js@1.9.1`: **3-package tree** (zero extra transitives), `npm audit` = **0 vulnerabilities**. `ipaddr.js` already present. | deps-audit (done) |
| HTML→text fidelity: rehype loader does not strip nav/footer boilerplate. | LOW | Documented (ADR-4); usable text today; readability is a deferred fidelity follow-up. | docs |

## Unresolved Questions

(none — every decision is resolved at plan time; sitemap seeding + deletion reconciliation +
readability extraction are explicitly deferred per ADR-4/ADR-6.)

## Failure scenarios

- **SSRF (seed/link/redirect → non-public IP):** `assertPublicUrl` throws `SsrfBlockedError`; a blocked LINK is skipped (`SourceUnavailableError`), a blocked SEED fails the run fail-closed. Reproduced by a fake resolver returning `127.0.0.1`/`10.x`/`169.254.169.254`/`::ffff:127.0.0.1`.
- **Non-http(s) scheme (`file:`/`gopher:`):** `assertPublicUrl` rejects pre-DNS. Reproduced by a `file://` seed.
- **robots.txt disallow:** `robots-parser.isDisallowed` → the page is not fetched. Reproduced by a fake robots body `Disallow: /private`.
- **robots.txt 5xx:** conservative disallow-all. Reproduced by a fake fetcher returning 503 for `/robots.txt`.
- **Per-page 404 / timeout / non-HTML / oversized:** `SourceUnavailableError` → per-source skip. Reproduced by a fake page-fetcher returning 404 / a non-`text/html` content-type / a body over the cap for one URL.
- **Unbounded frontier:** enqueue stops at `maxDepth`/`maxPages`. Reproduced by a fake site with more links/depth than the caps.
- **Redirect to off-host/internal:** `redirect:'manual'` + per-hop SSRF + same-domain re-check → rejected. Reproduced by a fake fetcher returning a 302 to an internal host.

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why (Rule 9) |
|---|---|---|---|
| `ipaddr.js` | `1.9.1` (present, promote to direct) | npm | IP range classification for the SSRF guard — battle-tested, do NOT hand-roll the range math |
| `unist-util-visit` | `5.1.0` (present) | npm | extract `<a href>` from the hast AST the HTML loader already parses |
| `rehype-parse` (via `fileToText`) | installed | npm | HTML→text (existing loader) |
| `pg` / `drizzle-orm` / `@paralleldrive/cuid2` | installed | npm | connections store + ids (unchanged) |

### New — to be introduced

| Package | Version | Ecosystem | Why (Rule 9 — don't reinvent) |
|---|---|---|---|
| `undici` | `^8.7.0` (`/deps-audit`-verified) | npm | DNS-rebinding-safe SSRF fetch: `Agent.connect.lookup` pins the validated IP (native fetch cannot; Node bundles undici but does not export `Agent`). Node-core-maintained (ADR-3). |
| `robots-parser` | `^3.0.1` (`/deps-audit`-verified) | npm | RFC 9309 matcher (longest-match + wildcards + tie-break) — hand-rolling is a documented footgun (ADR-5). |

### Removed

(none)

## Dependency Graph

```
Phase 1 (authMode:none seam + web descriptor) ──┐
Phase 2 (SSRF guard + PageFetcher adapter) ─────┼─> Phase 3 (WebCrawlerConnector)
                                                │        │
                                                │        v
                                                └─> Phase 4 (wiring: route + factory + gate)
                                                             │
                                                             v
                                                   Phase 5 (real-PG integration validation)
```

Phase 1 and Phase 2 are independent (parallelizable). Phase 3 needs both. Phase 4 needs Phase 3. Phase 5 needs Phase 4.

## Phase 1: the authMode:none seam + web descriptor

### T1.1 — widen `authMode` union + add `webDescriptor` (none)

#### Objective
Declare `web` as an `authMode:'none'` provider in the domain (no OAuth, no credential).

#### Why this step (action + reasoning)
1. **What:** widen `ProviderDescriptor.authMode` `'oauth2'|'api-key' → 'oauth2'|'api-key'|'none'`; add `webDescriptor={ providerId:'web', displayName:'Web Crawler', authMode:'none', authorizationUrl:'', tokenUrl:'', authorizeParams:{responseType:'code',accessType:'online'}, defaultScopes:[], apiBaseUrl:'' }`.
2. **Why now:** the descriptor is the declarative identity the connect route + factory key against; `none` is the intrinsic auth-mode signal.

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts (widen union + webDescriptor)
packages/core/src/domain/connectors/connector.test.ts (assert the web descriptor)
```

#### Deep file dependency analysis
`ProviderDescriptor.authMode` (`connector.ts:65`) is a literal union; widening is additive, back-compatible with the 4 existing descriptors.

#### TDD
RED: `test_web_descriptor_declares_none_auth_no_endpoints` — `webDescriptor.providerId==='web'`, `authMode==='none'`, empty `authorizationUrl`/`tokenUrl`, empty `defaultScopes`.
GREEN: widen the union + add the descriptor.
VERIFY: `pnpm --filter @usetheo/rag test connector`

#### Concurrency tests
(none — single-threaded). A pure declarative constant.

#### Acceptance Criteria
- [ ] The 4 existing descriptors still typecheck (union widened, not narrowed) — asserted via `pnpm -r typecheck` exit 0.
- [ ] `webDescriptor.authMode === 'none'` and no endpoints — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test connector` reports 0 failing tests.

### T1.2 — credential-less branch in `syncConnection` (the framework seam, ADR-1)

#### Objective
Skip token service AND credential decryption for a credential-less connection (empty iv/tag).

#### Why this step (action + reasoning)
1. **What:** in `syncConnection`, before the decrypt: `if (conn.credentials_iv === '' && conn.credentials_tag === '')` → `credentialMaterial = conn.encrypted_credentials` (plaintext config; no vault, no decrypt, no tokenService); else the existing decrypt + `tokenService` path (s3/oauth). The connect route for `web` (T4.1) stores plaintext with empty iv/tag.
2. **Why now:** this is the single core edit that proves the vault + token service are OPTIONAL (M16 thesis).

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.ts (empty-iv/tag plaintext branch)
packages/api/src/server/connectors/connector-sync.test.ts (credential-less skip + credential-bearing unchanged)
```

#### Deep file dependency analysis
`connector-sync.ts:115-150` is the credential-resolution block; the new branch precedes the decrypt. The 4 credential-bearing providers keep their exact path (non-empty iv/tag). No signature change.

#### TDD
RED: `test_credential_less_provider_skips_decrypt_and_token_service` — a connection with `credentials_iv===''`/`tag===''` and a plaintext config → a spy connector factory receives the raw plaintext config; the vault `decrypt` is NEVER called AND the tokenService is NEVER called.
RED (regression): `test_credential_bearing_provider_still_decrypts` — an s3 connection (non-empty iv/tag) still decrypts + passes the decrypted material; an oauth connection still resolves a token.
GREEN: add the empty-iv/tag branch.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests
(none — single-threaded). The single-flight `claimForSync` CAS is unchanged.

#### Acceptance Criteria
- [ ] A credential-less connection (empty iv/tag) skips vault decrypt + token service; the connector receives the raw plaintext config — asserted (`expect(vault.decrypt).not.toHaveBeenCalled()` + `expect(tokenService).not.toHaveBeenCalled()`).
- [ ] All 4 credential-bearing providers still decrypt + (for oauth) resolve tokens unchanged — asserted (`expect(vault.decrypt).toHaveBeenCalled()` regression test).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connector-sync` reports 0 failing tests.

## Phase 2: SSRF guard + the page-fetcher adapter

### T2.1 — `assertPublicUrl` SSRF guard (ipaddr.js) + `PageFetcher` port + undici-pinned adapter + robots wrapper

#### Objective
A hermetically-testable SSRF-safe page fetcher: resolve→validate→pin, per-hop redirect re-check, robots.txt honoring, byte-cap + timeout + content-type gate.

#### Why this step (action + reasoning)
1. **What:** add `ssrf-guard.ts` — `assertPublicUrl(url, deps:{resolve?:(host)=>Promise<{address:string}[]>}): Promise<void>` rejects non-http(s) schemes, resolves the host (`dns.lookup {all:true}` default), throws typed `SsrfBlockedError` if ANY resolved IP is not `unicast` (`ipaddr.js`, un-map IPv4-mapped). Add `web-page-fetcher.ts` — a `PageFetcher` port `{ fetchPage(url):Promise<{status,contentType,body,lastModified?}|null>; fetchRobots(origin):Promise<{status,body}> }`; the production adapter builds a `undici.Agent` whose `connect.lookup` runs the ipaddr.js validation + pins the IP, calls native `fetch(url,{dispatcher,redirect:'manual',signal:AbortSignal.timeout(...),headers:{'user-agent':'TheoRAGBot/1.0'}})`, drives a bounded manual redirect loop re-running `assertPublicUrl` per hop, enforces a max-byte stream cap + a `text/html` content-type gate. A `createRobotsChecker(fetchRobots)` wraps `robots-parser` (2xx→parse, 404→allow-all, 5xx→disallow-all). All network deps (`undici`) quarantined here; tests inject a fake resolver + fake fetcher.
2. **Why now:** the security boundary + the network seam must be built + proven before the crawler consumes them.

#### Files to edit
```
packages/api/src/server/connectors/ssrf-guard.ts (NEW)
packages/api/src/server/connectors/ssrf-guard.test.ts (NEW)
packages/api/src/server/connectors/web-page-fetcher.ts (NEW — PageFetcher port + undici adapter + robots wrapper)
packages/api/src/server/connectors/web-page-fetcher.test.ts (NEW — robots policy + redirect/byte-cap via injected fetch)
packages/api/package.json (add undici@^8.7.0, robots-parser@^3.0.1, ipaddr.js@1.9.1 direct)
```

#### Deep file dependency analysis
`ssrf-guard.ts` imports `ipaddr.js` (present) + `node:dns`. `web-page-fetcher.ts` imports `undici` + `robots-parser` (new) — the ONLY sites importing them. The connector (T3.1) depends on the `PageFetcher` port + `assertPublicUrl`, never undici directly.

#### TDD
RED (security — the load-bearing negative cases): `test_ssrf_blocks_loopback` (`127.0.0.1`), `test_ssrf_blocks_private` (`10.0.0.1`/`192.168.1.1`/`172.16.0.1`), `test_ssrf_blocks_link_local_metadata` (`169.254.169.254`), `test_ssrf_blocks_ipv4_mapped_ipv6` (`::ffff:127.0.0.1`), `test_ssrf_blocks_non_http_scheme` (`file://etc/passwd`), `test_ssrf_blocks_when_ANY_resolved_ip_private` (multi-record: one public + one private → blocked); `test_ssrf_allows_public` (`8.8.8.8` passes). All via an injected fake resolver.
RED: `test_robots_2xx_honored` (Disallow parsed), `test_robots_404_allow_all`, `test_robots_5xx_disallow_all` (conservative).
RED: `test_fetcher_skips_non_html_content_type`, `test_fetcher_aborts_oversized_body` (injected fetch), `test_fetcher_rejects_redirect_to_internal_host` (302→private → SsrfBlockedError).
GREEN: implement the guard + adapter + robots wrapper.
REFACTOR: extract the IP-classification into one `isPublicIp` helper (single choke point).
VERIFY: `pnpm --filter @usetheo/rag-api test ssrf-guard web-page-fetcher`

#### Concurrency tests
(none — single-threaded). Stateless per-call; no shared mutable state.

#### Failure scenarios
Covered by the SSRF + robots + redirect + byte-cap negative cases above (each asserts the SPECIFIC typed error).

#### Acceptance Criteria
- [ ] `assertPublicUrl` throws `SsrfBlockedError` for loopback / private / link-local (metadata) / IPv4-mapped IPv6 / non-http(s) / any-private-in-a-multi-record set — asserted (negative cases); a public IP passes.
- [ ] The robots wrapper returns `isAllowed=false` for a `Disallow` path on 2xx, `isAllowed=true` on 404, `isAllowed=false` on 5xx — asserted.
- [ ] The fetcher returns `null` on non-HTML content-type, throws on an oversized body, and throws `SsrfBlockedError` on a redirect to an internal host — asserted.
- [ ] `undici`/`robots-parser` imported ONLY in `web-page-fetcher.ts`; `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test ssrf-guard web-page-fetcher` reports 0 failing tests.

## Phase 3: the web-crawler connector

### T3.1 — `WebCrawlerConnector` — bounded BFS discover + cached fetch→fileToText

#### Objective
Implement the `Connector` port: a bounded same-domain BFS crawl in `discover`, cached page text in `fetch`.

#### Why this step (action + reasoning)
1. **What:** add `web-crawler-connector.ts` — `createWebCrawlerConnector(config:{seedUrl,maxDepth,maxPages}, deps:{ fetcher:PageFetcher, robots:RobotsChecker })` returns `{ providerId:'web', discover, fetch }`. `discover()`: a generator holding `frontier` (FIFO queue of `{url,depth}` seeded from `seedUrl`) + `visited:Set` + a `pageCache:Map<url,text>`; per iteration: dequeue → `assertPublicUrl` (skip link on `SsrfBlockedError`) → robots `isAllowed` (skip if disallowed) → `fetcher.fetchPage` (a 404/timeout/non-HTML/oversized → `SourceUnavailableError` skip) → `fileToText(body,'text/html',url)` cached by normalized url → `yield SourceRef{externalId:normalizedUrl, name:<title|url>, mimeType:'text/html', modifiedTime:lastModified?, removed:false}` → extract links (`unist-util-visit` over the hast, or re-parse), normalize, enqueue in-domain (exact hostname) links within `depth+1≤maxDepth` + `visited.size<maxPages` + not visited (marked at enqueue). `nextCursor=''`. `fetch(ref)`: return `{text: pageCache.get(ref.externalId), mimeType:'text/html'}` (the cached text; if absent — a defensive re-fetch or a typed error). `normalizeUrl` = WHATWG URL + lowercase host + strip fragment + default port + trailing slash.
2. **Why now:** the M16 core; hermetic-testable with the fake `PageFetcher` + fake robots.

#### Files to edit
```
packages/api/src/server/connectors/web-crawler-connector.ts (NEW)
packages/api/src/server/connectors/web-crawler-connector.test.ts (NEW)
```

#### Deep file dependency analysis
Implements `Connector` (`@usetheo/rag/connectors`). Imports `fileToText` (`../ingest/file-to-text.js`), `assertPublicUrl`+`SsrfBlockedError` (T2.1), the `PageFetcher`/`RobotsChecker` ports (T2.1), `SourceUnavailableError` (`connector-sync.ts`), `unist-util-visit` (present). `external_id=normalizedUrl` is the contract with `resolveIngest`.

#### TDD
RED: `test_first_discover_crawls_seed_and_yields_sourceref` — a fake fetcher serves the seed HTML with 2 in-domain links → 3 SourceRefs (seed + 2), `external_id=normalizedUrl`, `nextCursor=''`.
RED: `test_bfs_respects_max_depth` — depth-2 links beyond `maxDepth=1` not yielded.
RED: `test_bfs_respects_max_pages` — a fan-out beyond `maxPages` stops at the cap.
RED: `test_same_host_constraint` — an off-host link is NOT enqueued.
RED (EC): `test_visited_dedup_normalizes` — the same page under `#frag` / trailing-slash variants is crawled once.
RED (negative): `test_robots_disallowed_page_skipped` — a `Disallow`-matched URL is not fetched.
RED (negative): `test_ssrf_blocked_link_skipped_sweep_continues` — a link resolving to a private IP is skipped; other pages still yielded.
RED (negative): `test_per_page_404_skipped` — a 404 page → `SourceUnavailableError` (skip); the sweep completes.
RED: `test_fetch_returns_cached_page_text` — `fetch({externalId:seedUrl})` → the cached extracted text.
RED (EC): `test_empty_crawl_seed_unavailable` — the seed itself 404s → surfaces (fail-closed at the sync layer).
GREEN: implement the connector.
REFACTOR: extract `normalizeUrl` + `extractLinks` if used in >1 place.
VERIFY: `pnpm --filter @usetheo/rag-api test web-crawler-connector`

#### Concurrency tests
(none — single-threaded). The BFS is sequential (bounds memory + politeness); the single-flight proof is at the sync layer (T5.1).

#### Failure scenarios
`test_robots_disallowed_page_skipped`, `test_ssrf_blocked_link_skipped`, `test_per_page_404_skipped` — each asserts the skip + sweep-continues (typed).

#### Acceptance Criteria
- [ ] `discover` runs a bounded same-host BFS (maxDepth + maxPages enforced), yields SourceRefs by `external_id=normalizedUrl`, threads `nextCursor=''`, dedups via the normalized visited-set — asserted.
- [ ] A robots-disallowed / SSRF-blocked / 404 page is skipped and the sweep continues; `fetch` returns the cached text — asserted (negative cases).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test web-crawler-connector` reports 0 failing tests.

## Phase 4: wiring — connect route + factory branch + gate

### T4.1 — `POST /v1/connectors/web/connect` (no-credential axis)

#### Objective
A connect route that stores plaintext crawl config, workspace-scoped, vault-optional, with SSRF-validated seed.

#### Why this step (action + reasoning)
1. **What:** add the route to `connectors.ts` — body `{collection_id, seed_url, max_depth?, max_pages?}`; validate `seed_url` is a well-formed http(s) URL AND passes `assertPublicUrl` (reject a private/loopback/metadata seed at the boundary → 422); clamp `max_depth`/`max_pages` to safe ceilings (defaults 2/50, hard caps e.g. 5/500); collection-ownership 404; store the config JSON as PLAINTEXT in `encrypted_credentials` with `credentials_iv=''`/`credentials_tag=''`; `provider_id:'web'`; NO vault required (works with `vault=undefined`).
2. **Why now:** the API surface to create a web connection.

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts (add the web connect route)
packages/api/tests/contract/connectors.contract.test.ts (web connect contract tests)
```

#### Deep file dependency analysis
Reuses `presentConnection` + collection-ownership guard. Imports `assertPublicUrl` (T2.1) for the seed SSRF check. Does NOT branch on `deps.vault` (web needs no vault). A new `ConnectBody` field set (web fields).

#### TDD
RED: `test_web_connect_stores_plaintext_config_no_vault` — POST valid body → 201, `provider_id==='web'`, the stored `encrypted_credentials` is the plaintext config JSON, `credentials_iv===''`/`credentials_tag===''`; works even when the app has NO vault key.
RED (negative): `test_web_connect_requires_rag_write` — a read key → 403.
RED (negative): `test_web_connect_rejects_foreign_collection` — 404.
RED (negative): `test_web_connect_rejects_invalid_seed_url` — a non-http(s) / malformed seed → 422.
RED (negative, SECURITY): `test_web_connect_rejects_ssrf_seed` — a seed resolving to a private/loopback host → 422 (blocked at the boundary).
GREEN: add the route.
VERIFY: `pnpm --filter @usetheo/rag-api test connectors.contract`

#### Concurrency tests
(none — single-threaded). Stateless request handler.

#### Failure scenarios
The 403/404/422 (incl. the SSRF-seed 422) negative cases assert the specific typed error body.

#### Acceptance Criteria
- [ ] Valid POST returns `201` with the plaintext config stored (`credentials_iv===''`), no vault required — asserted.
- [ ] `rag:write` gated (403); foreign collection (404); invalid seed (422); SSRF seed (422) — asserted (negative cases).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connectors.contract` reports 0 failing tests.

### T4.2 — connectorFactory `web` branch + `web` in the no-credential set + composition root

#### Objective
Wire the web connector into the worker composition root.

#### Why this step (action + reasoning)
1. **What:** in `worker.ts`: add a `web` builder to `ConnectorBuilderSet` — `web:(cfg)=>createWebCrawlerConnector(parseWebConfig(cfg), { fetcher: createUndiciPageFetcher(), robots: createRobotsChecker(...) })` (where `parseWebConfig` JSON-parses + validates the plaintext config, typed error on malformed); add `'web'` to `buildConnectorFactory`'s dispatch; add `'web'` to the `API_KEY_PROVIDERS`→`NO_CREDENTIAL_PROVIDERS` set so `buildTokenServiceFor('web')===undefined`. The vault-only gate (M15 `connectorsEnabled`) already runs on vault-only — but web needs NO vault either; confirm the sync consumer wires regardless (the gate opens when the worker can run connectors at all). Import `createWebCrawlerConnector`/`parseWebConfig`/`createUndiciPageFetcher`/`createRobotsChecker` in the dynamic batch. CHANGELOG `(#M16)`.
2. **Why now:** the composition root binds provider→adapter + provider→(no-)tokenService.

#### Files to edit
```
packages/api/src/worker.ts (web builder + no-credential set + fetcher wiring + imports)
packages/api/src/worker-boot.test.ts (dispatch + undefined-for-web assertions)
CHANGELOG.md ([Unreleased] § Added, #M16)
```

#### Deep file dependency analysis
`buildConnectorFactory` gains a `web` dispatch; `ConnectorBuilderSet` gains `web`. `buildTokenServiceFor` adds `web` to the no-credential set (returns `undefined`). The real undici `PageFetcher` is constructed in the composition root (quarantined). Note: the gate must open even in a web-ONLY deploy (no OAuth env, no vault) — verify `connectorsEnabled` covers it OR widen it (a web-only deploy needs the connector-sync consumer without a vault). **Edge:** if `connectorsEnabled` requires the vault key, a web-only deploy (no vault) would not wire the consumer — widen the gate to also open when a web connection could exist (i.e. always wire the consumer; the vault is only needed for credential-bearing providers). Resolve minimally: the gate opens whenever the worker boots (pool present) — the vault is resolved lazily and only used by credential-bearing providers.

#### TDD
RED: `test_connector_factory_dispatches_web` — `buildConnectorFactory` with a fake `web` builder → `factory('web', cfg)` returns the web connector; unknown still throws.
RED: `test_token_service_for_web_is_undefined` — `buildTokenServiceFor({...})('web')===undefined`; OAuth providers still resolve; a web-only `buildTokenServiceFor({})` does NOT throw and `('web')===undefined`.
RED: `test_gate_opens_for_web_only_deploy` — the connector-sync consumer wires when a web connection is possible even with no vault + no OAuth env (the gate predicate).
GREEN: add the branch + the set entry + open/confirm the gate.
VERIFY: `pnpm --filter @usetheo/rag-api test worker-boot`

#### Concurrency tests
(none — single-threaded). Boot-time wiring.

#### Acceptance Criteria
- [ ] `connectorFactory('web', cfg)` returns a `WebCrawlerConnector`; `tokenServiceFor('web')===undefined`; a web-only deploy (no vault/OAuth env) still wires the sync consumer — asserted.
- [ ] OAuth/api-key dispatch + token services unchanged; an unknown provider throws `unknown provider_id` — asserted (regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0; `CHANGELOG.md [Unreleased] § Added` contains a `(#M16)` entry — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test worker-boot` reports 0 failing tests.

## Phase 5: integration validation + evidence (real Postgres)

### T5.1 — real-PG sync (web crawl → resolveIngest by external_id) + cross-tenant isolation

#### Objective
Prove the whole no-credential path against real Postgres: a `web` connection crawls a fake site and ingests pages by `external_id=url`, workspace-isolated, with vault + token step skipped.

#### Why this step (action + reasoning)
1. **What:** (a) an in-memory `connector-sync` case (mirror M15 T5.1): seed a `web` connection with a PLAINTEXT config (empty iv/tag); run `syncConnection` with a fake `PageFetcher` (serves a 2-page fake site) + fake robots (allow-all) → the real `WebCrawlerConnector` via `connectorFactory('web',...)`; assert pages ingested by `external_id=normalizedUrl` (created), an unchanged re-crawl = no-op, a robots-disallowed / SSRF-blocked / 404 page is skipped (sweep completes), and the vault `decrypt` + token step were NOT invoked. (b) a real-PG cross-tenant isolation test (`web-connector-isolation-pg.integration.test.ts`, copy `s3-connector-isolation-pg`): a `web` connection owned by `default` is not resolvable by tenant B; the stored config is plaintext (no secret); the connect route works without a vault.
2. **Why now:** the mandate requires 100%-functional evidence against real PG for the no-credential framework path.

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.test.ts (a web sync case, in-memory)
packages/api/tests/integration/web-connector-isolation-pg.integration.test.ts (NEW)
```

#### Deep file dependency analysis
Reuses `syncConnection`, the in-memory repos, and the real-PG connections store. The `web` case exercises the ADR-1 seam end-to-end (empty iv/tag → plaintext config → no vault/token → WebCrawlerConnector).

#### TDD
RED (pre-seam): a `web` connection with a required vault/token cannot skip decryption.
GREEN (post Phases 1-4): the sync crawls + ingests pages by external_id (created), re-crawl unchanged = no-op, robots/SSRF/404 pages skipped, vault + token step skipped; real-PG: tenant B `get` of tenant A's `web` connection → undefined; config plaintext at rest; connect works without a vault.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm --filter @usetheo/rag-api test:integration web-connector-isolation`

#### Concurrency tests
The single-flight `claimForSync` concurrent test is exercised across the new provider by the existing suite (regression guard).

#### Failure scenarios
The robots-disallowed / SSRF-blocked / 404 per-page skips are asserted in the in-memory sync case.

#### Acceptance Criteria
- [ ] Real path: a web `discover→fetch→resolveIngest` ingests crawled pages by `external_id=normalizedUrl`; unchanged re-crawl = no-op; a robots/SSRF/404 page is skipped; the vault decrypt + OAuth token step were NOT invoked — asserted (in-memory repos + fake fetcher).
- [ ] Real-PG: a `web` connection owned by `default` is not resolvable by tenant B; the stored config is plaintext (no secret); connect works without a vault — asserted.
- [ ] Full suite green — `pnpm -r test` reports 0 failing tests (incl. all existing connector tests).

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against real pgvector.

## Coverage Matrix

| Requirement (from ROADMAP M16 DoD) | Task(s) |
|---|---|
| `WebCrawlerConnector` adapter (BFS frontier: seed URL, same-domain, max_depth+max_pages, robots) + fetch (HTTP→HTML→text), URL=external_id | T2.1, T3.1 |
| No-credential path: `web` descriptor `authMode:'none'`, connect stores only crawl config (no secret in vault), sync skips token service AND credential decryption | T1.1, T1.2, T4.1 |
| Reuse proof: sync/cursor/resolveIngest/isolation UNCHANGED; only framework touch = the authMode:none branch | T1.2 (seam), T5.1 (proof) |
| Bounded + isolation + failure scenarios: crawl bounded (depth+page cap); robots + same-domain honored; SSRF (private/metadata blocked); per-page 404/timeout/non-HTML typed | T2.1, T3.1, T4.1, T5.1 |
| Real-PG cross-tenant isolation; config stored (no secret at rest) | T5.1 |
| `pnpm -r test`+typecheck+lint green; `/code-quality` PASS; `rag:write` scope; SSRF guard tested (private/localhost/metadata blocked); CHANGELOG; `/review` READY_TO_MERGE | T2.1, T4.1, Final Phase |
| HTML→text extraction reuses an existing lib; new deps evaluated at `/deps-audit` | ADR-4, Dependencies |
| SSRF re-checked on every fetch + every redirect hop (DNS-rebind pinning) | T2.1, ADR-3 |

## Global DoD

- [ ] All 5 phases' task DoDs met.
- [ ] `pnpm -r test` (unit+contract) + `pnpm --filter @usetheo/rag-api test:integration` (real pgvector) green — 0 failures.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 (no new errors; pre-existing warnings only).
- [ ] `/deps-audit` on `undici` + `robots-parser` (+ `ipaddr.js`) ∈ {PASS, PASS_WITH_CAVEATS} (no unallowlisted HIGH/CRITICAL CVE).
- [ ] `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Per-verb `rag:write` scope on the connect route; SSRF guard tested (private-range/localhost/metadata/IPv4-mapped/non-http blocked); secrets/config never mishandled.
- [ ] `CHANGELOG.md [Unreleased] § Added` has the `(#M16)` entry.
- [ ] Files stay within the ~500 LoC budget per `rules/architecture.md`.
- [ ] `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

The plan is NOT complete until the full chain passes:
1. `pnpm -r typecheck` + `pnpm -r lint` — 0 errors.
2. `pnpm -r test` — all unit+contract green.
3. `THEORAG_PG_URI=… pnpm --filter @usetheo/rag-api test:integration` — all real-PG green (incl. the new web isolation test).
4. `/deps-audit web-crawler-connector` — no unallowlisted HIGH/CRITICAL on `undici`/`robots-parser`/`ipaddr.js`.
5. `/code-quality web-crawler-connector` — verdict ∈ {PASS, PASS_WITH_CAVEATS}.
6. `/review web-crawler-connector` — READY_TO_MERGE.

If any step fails, the plan failed — loop back, do not ship.
