# Review: web-crawler-connector (M16)

**Date:** 2026-07-04
**Reviewers (spawned agents):** 4 — security+SSRF (adversarial), architecture, test-quality, wiring+cross-validation
**Diff base:** `a50228f` (parent of the first M16 code commit) → HEAD
**Verdict:** READY_TO_MERGE (after remediation)

## Summary

M16 adds the first NO-AUTH (no-credential) connector — a bounded, same-host BFS web crawler
respecting `robots.txt`, with the load-bearing security control being an SSRF guard
(private/loopback/link-local/metadata IPs blocked on every fetch + every redirect hop,
IP-pinned via undici to defeat DNS rebinding). It extends the M15 conditional-auth seam from
`authMode:'api-key'` to `authMode:'none'` (the sync skips BOTH the token service AND
credential decryption; the vault becomes optional). The adversarial security agent **could
not break the SSRF guard** (obfuscated IPs, IPv6 tricks, DNS-rebind, redirect-to-internal all
closed). The first review round found 1 HIGH (untested production SSRF path) + several MEDIUM
correctness/resilience issues. **All HIGH and merge-relevant findings were remediated**;
re-verified green.

## Findings & remediation

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| M16-TEST-01 | HIGH | The production undici SSRF-pinning adapter (`createUndiciRawFetch` — the `connect.lookup` that resolves→validates→pins the IP) had ZERO coverage; it used a non-injected `dns.lookup`, untestable as written. | **Fixed** — extracted `pinPublicIp(host, resolve)` as a pure, injectable unit; `createUndiciRawFetch({resolve})` injects it. 5 tests: pins a public IP, rejects private, rejects mixed-record, rejects no-resolve, infers IPv6 family. |
| M16-SEED / xval-seed | MEDIUM | A crawl whose SEED is SSRF-blocked / robots-disallowed / 404 yielded an EMPTY `active` run instead of the plan-mandated fail-closed. | **Fixed** — the seed (depth 0) now propagates the block/unavailable error → the sync flips the connection to `error` (cursor not advanced). 3 tests (SSRF/robots/404 seed → throws). |
| M16-PIPE-01 | MEDIUM (CWE-703) | Only `SourceUnavailableError`/`SsrfBlockedError` were per-source skips; an oversized page, too-many-redirects, timeout, or DNS-error of ONE link aborted the WHOLE sweep — contradicting "one bad page never poisons the sweep". | **Fixed** — typed `PageTooLargeError`/`TooManyRedirectsError` + a broadened `isPerSourceSkip` (incl. AbortError/TimeoutError/DNS-code errors) → skip one page, sweep continues. Tests added. |
| ARCH-M16-01 | MEDIUM (CWE-770) | `pageCache` never evicted after `fetch()` → peak memory O(maxPages)×5MiB, undercutting the crawl caps. | **Fixed** — evict-on-read (`pageCache.delete` in `fetch`); the streaming discover→fetch interleave consumes each page once → O(1) steady-state. |
| M16-SEC-04 | MEDIUM (CWE-770) | `parseWebConfig` (the AUTHORITATIVE sync-time parser) did not re-clamp maxDepth/maxPages to the ceilings the connect route enforces — a latent unbounded-crawl if a future writer bypasses the route. | **Fixed** — `parseWebConfig` re-clamps to `WEB_MAX_DEPTH_CAP=5` / `WEB_MAX_PAGES_CAP=500`. Test asserts the clamp. |
| wire-obs-1 | MEDIUM | Crawl-level skips (SSRF-blocked link / robots / 404) were silent `continue`s — the load-bearing SSRF control had NO observable signal. | **Fixed** — an `onSkip({reason,url})` hook is emitted per skip; the worker wires it to `log.info('connector.web.page_skipped')`. Test asserts the ssrf_blocked event fires. |
| M16-SEC-02 | LOW (CWE-918) | The undici `connect.lookup` used `find(isPublicIp)` (first-public) vs `assertPublicUrl`'s strict all-must-be-public. | **Fixed** — `pinPublicIp` now rejects if ANY resolved address is non-public (mixed-record parity). |
| M16-SEC-03 | LOW (CWE-918) | `createRobotsChecker` fetched `/robots.txt` without `assertPublicUrl` (relied only on the pin). | **Fixed** — the robots fetch is now `assertPublicUrl`-guarded (parity), with an injectable resolver + test. |
| ARCH-M16-04 / wire | LOW | The boot comment claimed "one shared transport" but the page fetcher built its own second undici Agent; robots UA differed from the wire UA. | **Fixed** — `createUndiciPageFetcher(rawFetch)` accepts + shares the one transport; a single exported `USER_AGENT` constant is used for both the wire header and the robots matcher. |
| M16-TEST-02..08 | LOW/MEDIUM | Untested branches: native-public-IPv6 / 0.0.0.0 / multicast in isPublicIp; malformed-URL + reason-specific messages in assertPublicUrl; parseWebConfig negatives; normalizeUrl; redirect-no-Location / non-2xx in fetchPageVia; robots-fetch-throws. | **Fixed** — +~15 tests covering each branch (isPublicIp table extended; assertPublicUrl message/url assertions; normalizeUrl direct tests; parseWebConfig negatives; the fetcher branches). |
| M16-TEST-09 | LOW | A multi-behavior worker-boot mega-test. | **Fixed** — split into 3 focused tests (routing/fallback, non-OAuth→undefined, OAuth-missing→throws). |

### Accepted / documented (not merge-blocking)

- **ARCH-M16-03** (`connectorsEnabled() => true` vestigial): kept as a documented always-true
  seam ("connectors are always enabled"); it is exported + tested (`test_gate_opens_for_web_only_deploy`)
  and removing it would require dedenting the whole boot block for no behavioral gain. LOW.
- **ARCH-M16-02** (credential-less seam keyed on empty iv/tag vs authMode): the data-driven
  signal is minimal (no migration) and the fail-closed vault handling is correct; deriving from
  `authMode` is a future refactor. The vault-boundary invariant (encrypt never emits empty iv/tag)
  holds for AES-GCM. LOW/tracked.
- **ARCH-M16-05** (double HTML-parse per page): acceptable for a bounded crawl (≤500 pages); a
  parse-once optimization is a documented follow-up. LOW.
- **ARCH-M16-07** (`SourceUnavailableError` imported upward from connector-sync into adapters):
  consistent with the M15 s3-connector precedent; relocating to core is a cross-cutting follow-up. LOW.

## Quality gates (post-remediation)

- `pnpm -r typecheck`: **PASS** (0 errors)
- `pnpm --filter @usetheo/rag-api lint` + `@usetheo/rag lint`: **PASS** (0 errors, 6 pre-existing warnings)
- api unit+contract: **1028 passed** (3 todo)
- core: **584 passed**
- integration (real pgvector): **128 passed**
- `/code-quality web-crawler-connector`: **PASS** (no hard caps)
- `/deps-audit undici@8.7.0 + robots-parser@3.0.1 + ipaddr.js@1.9.1`: **PASS** (3-pkg tree, `npm audit` 0 vulnerabilities)

## Cross-validation (plan tasks → commits)

| Task | Status |
|---|---|
| T1.1 (authMode 'none' union + webDescriptor) | ✅ + descriptor assertion |
| T1.2 (credential-less branch — empty iv/tag → plaintext, skip vault+token) | ✅ + regression (credential-bearing unchanged) |
| T2.1 (SSRF guard + PageFetcher undici adapter + robots wrapper) | ✅ + injectable pin, strict parity, typed errors, full negative coverage |
| T3.1 (WebCrawlerConnector bounded BFS) | ✅ + seed fail-closed, comprehensive skip, cache eviction, onSkip |
| T4.1 (connect route, no-vault, SSRF-validated seed) | ✅ (plaintext/no-vault/rag:write/foreign/invalid-seed/ssrf-seed) |
| T4.2 (worker wiring + always-open gate + optional vault) | ✅ + shared transport, single UA |
| T5.1 (real-PG web sync + isolation + vault-optional connect) | ✅ no-credential seam proven end-to-end |

## SSRF adversarial verdict (the load-bearing control)

The security agent attempted obfuscated IPs (decimal/hex/octal — canonicalized by DNS →
blocked), IPv4-mapped IPv6 (un-mapped + re-checked → blocked), native IPv6 ULA/link-local
(blocked), mixed-record DNS-rebind (ANY-private → blocked), redirect-to-internal (per-hop
re-validation → blocked), and non-http(s) schemes (pre-DNS reject). **No bypass found.** The
undici IP-pin genuinely closes the DNS-rebind TOCTOU (fetch does no second lookup).

**Handoff decision:** READY_TO_MERGE — no BLOCKER, no unresolved HIGH; the SSRF guard is
adversarially sound and now fully tested (incl. the production pin), the seam is proven
end-to-end against real Postgres, and all plan acceptance criteria are validated with evidence.
