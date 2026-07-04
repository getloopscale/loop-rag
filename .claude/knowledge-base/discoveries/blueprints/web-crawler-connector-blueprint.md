# Blueprint — Web-crawler / URL connector (M16)

**Slug:** `web-crawler-connector`
**Date:** 2026-07-04
**Milestone:** M16 — the no-auth "any public page → text" source; rounds out the auth-model
coverage (no-auth) after M15 (api-key) and M12–14 (oauth2).
**Terminal artifact of:** cycle-discover. Consumed by `/to-plan`.

## Objective

Add a `web` source connector that crawls from a seed URL within a bounded, same-domain
BFS frontier (respecting `robots.txt`), maps each page URL to `external_id`, and extracts
readable text — with NO OAuth AND NO stored credential (the vault is optional). Proves the
`Connector` framework generalizes off the credential axis entirely, extending the M15
conditional-auth seam from `authMode:'api-key'` to `authMode:'none'`. The load-bearing
security requirement is an **SSRF guard** (block private/loopback/link-local/metadata IPs,
re-checked on every fetch AND every redirect hop).

## Prior Art & Related Work

Deep research (2 agents): reference prior art (llama-index / anythingllm / superglue / r2r /
composio) + authoritative SSRF-safe-crawling mechanics (OWASP SSRF cheat sheet, RFC 9309,
undici, ipaddr.js, robots-parser). Honest headline finding: **NO reference implements
robots.txt honoring OR an SSRF guard on its crawl fetch path** — these are greenfield and
are exactly the two security controls M16 must build. r2r + composio don't crawl at all
(they delegate to Firecrawl SaaS — the dominant RAG industry pattern).

## § 1 — Crawl → `Connector` port mapping (the core technique)

A crawler MUST fetch a page's HTML to discover its links, so **the crawl happens inside
`discover()`, not `fetch()`**. Model on the s3-connector full-sweep pattern
(`packages/api/src/server/connectors/s3-connector.ts`):

- **`discover(cursor?)` runs a bounded FIFO-BFS** as an `AsyncIterable<SourceRef>` generator
  holding `frontier` (queue of `{url, depth}`) + `visited: Set<string>` in closure. Each
  iteration: dequeue → SSRF-check → HTTP GET (SSRF-guarded) → **cache the page text keyed by
  the normalized URL** → `yield SourceRef{ externalId: normalizedUrl, name: <title|url>,
  mimeType: 'text/html', modifiedTime: Last-Modified? , removed: false }` → extract + normalize
  + enqueue in-domain links (`depth+1 ≤ maxDepth`, `visited.size < maxPages`, not visited).
- **`fetch(ref)` returns the cached text** for the just-yielded page (single fetch per page —
  avoids anythingllm's double-fetch, `references/anythingllm/collector/utils/extensions/WebsiteDepth/index.js:144-148`).
  The sync loop interleaves `for await (src of sources) { fetch(src) }` one at a time
  (`connector-sync.ts:165`), so memory is bounded to ~1 page + frontier + visited (EC-2).
- **Cursor = `nextCursor = ''` every run — a full bounded re-crawl (ADR-2).** Copies the
  s3-connector model (`s3-connector.ts:6-9`): change detection is delegated to the
  `resolveIngest` sha256 dedup (`connector-sync.ts:196`) — an unchanged page re-crawled is a
  cheap no-op. Do NOT serialize the frontier/visited into the cursor (unbounded bloat).
- **`SourceRef.externalId` = the NORMALIZED canonical URL** (lowercased host, fragment
  stripped, default port removed, trailing-slash normalized) — the visited-set key and the
  stable identity across runs.

## § 2 — The `authMode:'none'` seam (the one framework touch)

M15 made the OAuth token step conditional (`tokenService(providerId) => OAuthTokenService |
undefined`). M16 extends it: a `web` connection has **no stored credential at all** — the
sync must skip BOTH the token service AND credential decryption, and the vault is optional.

**Storage (ADR-1):** the `connections` table columns `encrypted_credentials` / `credentials_iv`
/ `credentials_tag` are `text NOT NULL` (`packages/core/src/infrastructure/db/schema.ts:532-534`).
A `web` connection stores its crawl config (`{seedUrl, maxDepth, maxPages}`) as **PLAINTEXT
JSON** in `encrypted_credentials` with `credentials_iv = ''` and `credentials_tag = ''`
(non-secret config — a public URL + two integers). No migration.

**Sync detection (ADR-1):** `syncConnection` (`connector-sync.ts:115-150`) branches BEFORE the
decrypt: if `conn.credentials_iv === '' && conn.credentials_tag === ''` → the blob is plaintext
→ `credentialMaterial = conn.encrypted_credentials` (no vault, no decrypt); else → the existing
decrypt + `tokenService` path (s3 / oauth). This is a DATA-DRIVEN signal (empty iv/tag = "not
encrypted"), needs no new injected dep, and generalizes to any future credential-less provider.
`tokenService('web')` returns `undefined` (like s3, via the `API_KEY_PROVIDERS`/no-credential
set in the composition root). The connect route for `web` stores plaintext (vault optional).

**Descriptor:** `authMode` union widened `'oauth2'|'api-key' → 'oauth2'|'api-key'|'none'`;
`webDescriptor{ providerId:'web', authMode:'none', empty endpoints/scopes }`.

## § 3 — Coverage Corner 1 — Integration Tests

- **SSRF guard unit tests** (the load-bearing security proof): inject a fake resolver; assert
  a seed/link/redirect resolving to loopback (`127.0.0.1`), private (`10.x`, `192.168.x`,
  `172.16.x`), link-local/metadata (`169.254.169.254`), IPv4-mapped IPv6 (`::ffff:127.0.0.1`),
  and a non-http(s) scheme (`file:`) each throw a typed `SsrfBlockedError`; a public IP passes.
- **Crawler unit tests** (inject a fake page-fetcher — no network): BFS respects `maxDepth` +
  `maxPages`; same-host constraint (off-host links not enqueued); visited-set dedups (same URL
  under `#fragment` / trailing-slash variants crawled once); links extracted from the hast AST;
  a per-page 404 / timeout / non-`text/html` → `SourceUnavailableError` (skip, sweep continues);
  robots.txt `Disallow` honored (a disallowed path not fetched); empty crawl (seed 404) →
  fail-closed. `fetch(ref)` returns the cached page text.
- **robots.txt wrapper tests**: 2xx → parse+honor; 404 → allow-all; 5xx → disallow-all
  (conservative). Longest-match delegated to `robots-parser`.
- **connect route contract tests**: `POST /v1/connectors/web/connect` stores plaintext crawl
  config (iv/tag empty), `provider_id:'web'`, `rag:write` gated (403), foreign collection
  (404), invalid seed URL / SSRF seed (private host) rejected (422), and it does NOT require a
  vault (works with `vault=undefined` — the no-credential path).
- **connector-sync in-memory parity** (mirror M15 T5.1): a `web` connection (plaintext config,
  empty iv/tag) → the sync skips decrypt + token service, runs the crawler via
  `connectorFactory('web', plaintextConfig)`, ingests pages by `external_id=url`; unchanged
  re-crawl = no-op; a robots-blocked / SSRF-blocked page is skipped; the token service is NOT
  consulted for decryption.
- **credential-bearing regression:** s3 + oauth connections still decrypt normally (the empty
  iv/tag branch does not regress them).
- **real-PG isolation** (mirror `s3-connector-isolation-pg`): a `web` connection owned by
  `default` is not resolvable by tenant B; the plaintext config is stored (no secret to leak).

## § 4 — Coverage Corner 2 — Dependencies

Net NEW deps (both go through `/deps-audit`):
- **`undici`** — the DNS-rebinding-safe SSRF fetch seam. Node bundles undici internally but does
  NOT expose `Agent`/`buildConnector` as importable exports (verified: `import('undici')` →
  `ERR_MODULE_NOT_FOUND`), so the package is required for the custom `connect.lookup` that
  resolves→validates→**pins** the IP (eliminates fetch's second lookup — the TOCTOU/DNS-rebind
  gap OWASP flags). Node-core-maintained, minimal transitive tree.
- **`robots-parser`** — RFC 9309 matcher (longest-match + `Allow`-beats-`Disallow` tie-break +
  `*`/`$` wildcards + UA-group selection). Hand-rolling this is a documented footgun (Python's
  stdlib `robotparser` gets it subtly wrong). Small, single-purpose (Rule 9).

REUSE (already installed — Rule 9 rung 4, no new dep):
- **`ipaddr.js@1.9.1`** (present, transitive) — IP range classification (`.range()==='unicast'`
  = public; un-map IPv4-mapped IPv6). The one battle-tested IP-math lib; the good SSRF libs use
  it internally. Do NOT hand-roll the range math.
- **`unist-util-visit@5.1.0`** (present) — extract `<a href>` from the SAME hast AST the HTML
  loader already parses (`node.properties.href`), avoiding a new HTML parser.
- **`fileToText(buf, 'text/html', name)`** (`packages/api/src/server/ingest/file-to-text.ts:57`)
  — the existing rehype-parse HTML→text loader (strips `script/style/noscript/template`). Reuse
  for page text (parsimony rung 4; the s3-connector sets the precedent).

HAND-ROLL (rung 5/6 — minimal, no dep):
- **URL normalization** — WHATWG `URL` + lowercase host + strip fragment + strip default port +
  trailing-slash normalize (visited-set dedup is NOT security-critical → a `normalize-url` dep is
  not justified; aggressive query-param dedup is a documented follow-up).
- **BFS frontier**, the **SSRF orchestration** (resolve→validate→pin→redirect-loop, ~30 lines),
  the **robots.txt fetch wrapper** (GET /robots.txt + status-code policy).

## § 5 — Coverage Corner 3 — Tools

- **SSRF-safe fetch (production adapter):** a `undici.Agent` whose `connect.lookup` runs
  `dns.lookup(host,{all:true})` → validates EVERY answer is public unicast (`ipaddr.js`) →
  pins a validated IP; native `fetch(url,{ dispatcher: agent, redirect:'manual',
  signal: AbortSignal.timeout(...), headers:{'user-agent':'LoopKnowledgeBot/1.0'} })`. A manual
  redirect loop re-runs the guard on each `Location` (cap hop count). A max-response-byte guard
  (stream + abort on cumulative bytes) + a `Content-Type` `text/html` gate. The adapter is a
  narrow injected port (`PageFetcher`) so crawler tests inject a fake — undici never touches the
  test suite (mirrors the s3-client SDK-quarantine, `s3-client.ts`).
- **robots.txt:** `robots-parser` for the matcher; a hand-rolled fetch wrapper (GET origin
  `/robots.txt` through the SSRF-guarded fetcher; 2xx→parse, 404→allow-all, 5xx→disallow-all).
- **Link extraction:** `unist-util-visit(tree,'element', n => n.tagName==='a' && n.properties.href)`
  over the hast AST from `rehype-parse` (the same parse the text loader does).
- **Vitest hermetic:** inject the fake `PageFetcher` + a fake resolver; no network, no undici.

## § 6 — Coverage Corner 4 — Techniques

- **SSRF block-list (ipaddr.js `.range()` ≠ `'unicast'` covers all):** IPv4 loopback
  `127/8`, private `10/8`+`172.16/12`+`192.168/16`, link-local `169.254/16` (incl. metadata
  `169.254.169.254`), CGNAT `100.64/10`, `0/8`, benchmarking/reserved/multicast; IPv6 `::1`,
  ULA `fc00::/7`, link-local `fe80::/10`, IPv4-mapped `::ffff:0:0/96` (un-map + re-check). Reject
  non-`http(s)` schemes pre-DNS. Re-validate on every redirect hop (`redirect:'manual'`).
- **Same-domain = exact `.hostname`** (superglue `references/superglue/packages/shared/utils.ts`
  is the correct block-list to emulate; `fetching-playwright.ts:796` uses exact hostname). No
  eTLD+1 / subdomain widening (YAGNI). Optional path-prefix when the seed carries a path.
- **Bounded BFS = dual bound** (anythingllm `WebsiteDepth/index.js:19,23`): both `maxDepth`
  (default 2) AND `maxPages` budget (default 50); FIFO queue (breadth wins the budget); visited
  marked at ENQUEUE time (not dequeue) so a URL discovered twice is not double-queued.
- **Per-page errors = the existing `SourceUnavailableError` skip** (`connector-sync.ts:47-56,180`)
  — a 404 / timeout / non-HTML / oversized / robots-blocked / SSRF-blocked-link is skipped, the
  sweep continues (identical to s3-connector `NoSuchKey` handling). Connection-scoped failures
  (seed DNS failure, robots total-disallow of the seed origin) propagate fail-closed.
- **Change detection** = delegated to `resolveIngest` sha256 dedup (no ETag/Last-Modified
  conditional GET in v1 — matches every reference; unchanged pages are cheap re-ingests).

## § 7 — ADRs

- **ADR-1 — credential-less storage: plaintext config in `encrypted_credentials` with empty
  iv/tag; sync branches on empty iv/tag.** *Alternatives:* (a) a migration adding a nullable
  `config` column — heavier framework touch, the DoD says "reuse UNCHANGED, only the authMode:none
  branch"; (b) making iv/tag nullable — a migration + a NULL check is no cleaner than an
  empty-string check. *Chosen:* the empty-iv/tag data-driven signal — no migration, no new
  injected dep, generalizes. Documented: the column is a "connector config blob" (encrypted for
  secret-bearing providers, plaintext for credential-less ones). Cited: `schema.ts:532-534`,
  `connector-sync.ts:115-150`.
- **ADR-2 — cursor = `''` (full bounded re-crawl); sha-dedup handles change detection.**
  *Alternatives:* serialize frontier/visited into the cursor (unbounded bloat — rejected); an
  ETag/Last-Modified watermark (no reference does it; sha-dedup already makes re-crawl cheap —
  deferred). Copies the s3-connector precedent verbatim.
- **ADR-3 — SSRF guard: hand-rolled orchestration + `ipaddr.js` range math + `undici` Agent
  IP-pinning + `redirect:'manual'` re-validation.** *Alternatives:* `ssrfcheck` (shipped a
  multicast bypass — rejected); `request-filtering-agent` (http.Agent, does not guard native
  fetch — rejected); resolve-validate-WITHOUT-pin (leaves the DNS-rebinding TOCTOU gap OWASP
  flags — insufficient for a multi-tenant crawler, this is THE milestone risk). *Chosen:* own
  the ~30-line resolve→validate→pin→redirect loop (must be auditable), reuse `ipaddr.js` for the
  range math (don't reinvent), `undici` for the pinning seam. Egress firewall is defense-in-depth.
- **ADR-4 — reuse the existing rehype HTML loader for page text (no readability dep).**
  *Alternatives:* `@mozilla/readability`+`jsdom` (heavy, own CVE history — rejected for MVP);
  `@postlight/parser` (heavy, less maintained). *Chosen:* the existing `fileToText('text/html')`
  strips `script/style` and produces usable text with zero new deps. Honest tradeoff: it does NOT
  strip nav/footer boilerplate (Readability/trafilatura would) — a documented fidelity follow-up.
- **ADR-5 — robots.txt via `robots-parser` + hand-rolled fetch wrapper.** *Alternative:*
  hand-roll the matcher (RFC 9309 longest-match is a documented footgun — rejected). *Chosen:*
  the maintained parser for the matcher; own only the fetch+status-code policy (404→allow-all,
  5xx→disallow-all conservative).
- **ADR-6 — v1 scope: link-crawl only (no sitemap.xml seeding), NEW+CHANGED (no deletion
  reconciliation).** Sitemap seeding (superglue's recursive index handling) + deletion set-diff
  are documented follow-ups (same posture as M15 ADR-5). YAGNI for the first no-auth proof.

## § 8 — Failure scenarios (mapped to the M16 DoD)

| Scenario | Signal | Handling |
|---|---|---|
| Seed / link / redirect resolves to a private/loopback/metadata IP | `ipaddr.js` range ≠ unicast | typed `SsrfBlockedError`; a blocked LINK is skipped (sweep continues); a blocked SEED fails the run fail-closed |
| robots.txt disallows a path | `robots-parser.isDisallowed` | the page is not fetched (skipped) |
| Per-page 404 / timeout / non-HTML / oversized | HTTP status / `AbortSignal.timeout` / Content-Type / byte cap | `SourceUnavailableError` → per-source skip |
| Unbounded frontier (dense site) | `maxDepth` + `maxPages` caps | enqueue stops at the caps; FIFO BFS bounds breadth |
| Redirect to off-host / internal | `redirect:'manual'` + per-hop SSRF + same-domain re-check | rejected; hop count capped |

## Cross-references

- Reference (BFS + dual bound): `knowledge-base/references/anythingllm/collector/utils/extensions/WebsiteDepth/index.js`
- Reference (seed-only octet SSRF check, the gap to close properly): `knowledge-base/references/anythingllm/collector/utils/url/index.js`
- Reference (exact-hostname same-domain + the correct SSRF block-list, wired only to webhooks): `knowledge-base/references/superglue/packages/shared/utils.ts`
- Reference (best-first frontier + recursive sitemap, deferred): `knowledge-base/references/superglue/packages/core/documentation/strategies/fetching-playwright.ts`
- Reference (FIFO-BFS + max_depth): `knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-web/llama_index/readers/web/whole_site/base.py`
- Reference (defusedxml sitemap, deferred): `knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-web/llama_index/readers/web/sitemap/base.py`
- The seam to extend: `packages/api/src/server/connectors/connector-sync.ts` (M15 conditional auth)
- The M15 precedent to copy (connector + client-port + tests): `packages/api/src/server/connectors/s3-connector.ts` + `s3-client.ts`
- The reused HTML loader: `packages/api/src/server/ingest/file-to-text.ts`
- The connections schema (credential columns): `packages/core/src/infrastructure/db/schema.ts`
