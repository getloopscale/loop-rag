# Implementation: fix-url-fetch-typed-error (issue #68)

**Date:** 2026-07-03
**Plan:** `.claude/knowledge-base/plans/fix-url-fetch-typed-error-plan.md`
**Issue:** #68

## What changed

`POST /v1/documents/url` and `PUT /v1/documents/:id/url` no longer surface an unhandled `500` when the server-side URL fetch fails. A new typed boundary error `UrlFetchError` (mirroring the existing `UrlSafetyError`) is thrown by the fetch path and mapped to a typed HTTP response at both handlers.

| Symbol (new/changed) | File | Role |
|---|---|---|
| `UrlFetchError` (NEW, exported) | `packages/api/src/server/handlers/documents.ts` | typed boundary error, `kind: 'network' \| 'upstream_status' \| 'too_large'` |
| `fetchPinned` (CHANGED, now exported + `fetchImpl` seam) | same | throws `UrlFetchError` (was generic `Error`) for non-2xx + oversize |
| `fetchDocumentContent` (NEW, exported) | same | single fetch entry; converts ANY throw to `UrlFetchError`; DRY-replaces the duplicated `deps.fetcher ? … : fetchPinned(…)` at both call-sites |
| `urlFetchErrorResponse` (NEW, private) | same | maps `UrlFetchError` → `502 url_fetch_failed` (+`upstream_status`) / `413 url_content_too_large` |
| both URL handlers (CHANGED) | same | wrap the fetch in `try/catch(UrlFetchError)`; non-`UrlFetchError` still re-thrown (fail-loud) |

## TDD trail (RED → GREEN)

- **T1.1 unit** (`packages/api/src/server/handlers/documents.fetch.test.ts`, NEW): 7 tests — `fetchDocumentContent` wraps a rejecting fetcher as `kind:network`, propagates an existing `UrlFetchError` un-doubled, returns content on happy path; `fetchPinned` throws `kind:upstream_status` (with status) on non-2xx, `kind:too_large` on content-length + decoded-body overflow, returns text on 2xx. RED first (symbols absent → 7 fail), then GREEN (7/7).
- **T2.1 contract** (`packages/api/tests/contract/documents.contract.test.ts`, +3 tests): POST /url → 502 `url_fetch_failed` (NOT 500) when the fetch rejects; PUT /:id/url → 502 same; POST /url → 413 `url_content_too_large` on oversize. Existing url happy-path + SSRF tests stay green (no regression).

## Verification

- Unit + contract: green (documents.fetch 7/7, documents.contract incl. 3 new).
- `pnpm -r typecheck`: 0 errors. Lint: 0 errors/warnings on changed files.
- (see the full-suite + code-quality + review records for the final gate.)

## Phase 3 — live evidence (issue #68 repro against the real server)

Real `@usetheo/rag-api` booted from `develop` against real Postgres + queue.

**Repro (the exact request that produced the 500 in issue #68):**
```
POST /v1/documents/url  { collection_id, url: "https://example.com", name: "example-home" }
→ HTTP 502
→ body: {"error":"url_fetch_failed","detail":"fetch failed"}
```
**Server log for that request:**
```
{"msg":"request","route":"/v1/documents/url","status":502,"duration_ms":1016,"workspace_id":"ws_livetest"}
```
`[app.onError] unhandled` lines for that request: **0** (pre-fix: `[app.onError] unhandled error: [TypeError: fetch failed]` → 500).

**Honesty note:** the live *happy-path* URL ingest could not be exercised in this environment because Node's `fetch`/undici fails the TLS handshake to public hosts here (while `curl` succeeds) — an environment/undici limitation, not a code issue. The happy path is covered by the existing url contract tests, which remain green. This same environment TLS failure is precisely what produced the original 500 and now cleanly yields the typed 502.

## Wiring triad

- **Caller:** both production URL handlers call `fetchDocumentContent` and map `UrlFetchError` (the only fetch entry — no orphan).
- **Integration test:** the contract tests exercise the real Hono route (`app.request`) end-to-end via the injected `fetcher` seam; live repro exercises the wired server.
- **Runtime signal:** the request logger already records `status:502` with route + workspace; failing fetches are now observable as 502 (not a 500 stack).
