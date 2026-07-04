# Review: microsoft365-connector (M14)

**Date:** 2026-07-04
**Reviewers (spawned agents):** 4 — architecture, test-quality, wiring+cross-validation, security+connector-domain
**Diff base:** `59d9810` (parent of the first M14 commit) → HEAD
**Verdict:** READY_TO_MERGE (after remediation)

## Summary

The M14 Microsoft 365 connector (SharePoint + OneDrive via Microsoft Graph) faithfully
copies the M12 (google-drive) / M13 (notion) connector pattern: DIP boundary intact
(client + token-refresher behind ports with injected `fetch`; domain descriptor imports no
SDK), per-verb scope enforcement + fail-closed tenancy on the connect route, and the
multi-drive `{driveId:deltaLink}` JSON cursor is a correct use of the port's opaque
`nextCursor`. The first review round surfaced 2 HIGH + several MEDIUM findings (2 of them
plan acceptance criteria). **All BLOCKER-eligible and plan-AC findings were remediated**;
the review re-verified green.

## Findings & remediation

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| M14-WIRE-01 | HIGH | MS sync wiring nested inside the Google-OAuth env gate → a Microsoft-only deployment got a dead connector (connect route works, no sync consumer). | **Fixed** — outer gate now opens for EITHER provider (`vaultKey && (gConfigured \|\| mConfigured)`); `gTokenService`/`mTokenService` each env-gated independently; `buildTokenServiceFor` derives a fallback so notion (never-refreshes) works in a single-provider deploy. New worker-boot tests cover MS-only + no-provider-throws. |
| M14-TQ-01 | HIGH | `listDrives` graceful-degradation branches (403/404 on `/me/drive`; 403 per site) had zero tests. | **Fixed** — 3 client tests: 404-on-OneDrive still enumerates SharePoint; 403-on-one-site skips it & keeps others; non-403 propagates (swallow is scoped). |
| M14-XVAL-01 | MEDIUM (plan AC, T3.1) | Plan promised "a 403 on one drive is skipped (logged), others continue" — not implemented. | **Fixed** — per-drive 403 caught in the discover loop → skipped + `onWarn` hook (observability), cursor untouched; non-403 fails the sync closed. 2 connector tests added. |
| M14-XVAL-02 | MEDIUM (plan AC, T1.1) | `microsoft365Descriptor` had no asserting test. | **Fixed** — core test asserts Entra endpoints + `offline` access + Files/Sites read scopes. |
| M14-SEC-01 | MEDIUM (CWE-918/522) | Bearer token attached to server-controlled `nextLink`/`deltaLink` without host validation. | **Fixed** — `assertGraphHost` refuses to send the token to any host ≠ `graph.microsoft.com`, on both the stored deltaLink and every followed nextLink. 2 client tests. |
| M14-DOM-01 | MEDIUM (CWE-706) | Composite `externalId` split on first colon assumed a colon-free driveId (undocumented). | **Fixed** — fail-loud guard on driveId-with-colon at build time + malformed-externalId guard in `fetch`. 2 connector tests. |
| M14-ARCH-03 | MEDIUM | `buildConnectorFactory`/`buildTokenServiceFor` silently defaulted an unknown provider_id to google. | **Fixed** — `buildConnectorFactory` now throws on an unrecognized provider_id (Rule 8 fail-fast); test asserts the throw. |
| M14-SEC-02 | LOW (CWE-400) | Uncapped `Retry-After` could hang the worker. | **Fixed** — clamped to `MAX_RETRY_AFTER_S=300`. Test asserts the clamp. |
| M14-TQ-02 | MEDIUM | 503 throttle branch untested (only 429). | **Fixed** — client 503 test + connector 503 covered by the shared throttle path. |
| M14-TQ-03 | MEDIUM | Retry-After backoff duration + retry bound not asserted. | **Fixed** — spy-sleep test asserts `sleep(retryAfter*1000)` × exactly `maxRetries-1` then propagates. |
| M14-TQ-04 | MEDIUM | T5.1 was a 4-behavior mega-test. | **Fixed** — split into 4 focused tests over a shared `seedMs` helper. |
| M14-TQ-05 | MEDIUM | Refresher default-55min-expiry branch untested. | **Fixed** — test asserts the fallback expiry when `expires_in` absent. |
| M14-TQ-06/07/08 | LOW | EC-4 assertion loose; downloadContent + fetch negative cases missing. | **Fixed** — EC-4 tightened to `toBe(10)`; downloadContent non-ok test; malformed-externalId test. |

### Accepted / documented (LOW, consistent with M12/M13 precedent — not merge-blocking)

- **M14-ARCH-02 (DRY):** the Graph status→typed-error mapping is inlined at 3 client call
  sites rather than a single `guarded()`-style choke point. Consistent with the connector's
  three distinct response shapes (JSON / paginated delta / arrayBuffer); a future refactor
  can extract a shared `throwOnGraphError`. Tracked, not blocking.
- **M14-DOM-02 (paging buffers a drive's items in memory):** matches the google/notion
  connectors and the plan's accepted sequential-per-drive design. Streaming per-page is a
  larger cross-connector change — deferred.
- **M14-DOM-03 (non-410 stale cursor):** `410 Gone` is Microsoft's documented resync signal;
  treating a `400` as resync is speculative (YAGNI) — deferred.

## Quality gates (post-remediation)

- `pnpm -r typecheck`: **PASS** (0 errors)
- `pnpm --filter @usetheo/rag-api lint`: **PASS** (0 errors, 6 pre-existing project-wide warnings)
- `pnpm --filter @usetheo/rag lint`: **PASS**
- api unit+contract: **919 passed** (3 todo)
- core: **582 passed**
- integration (real pgvector): **122 passed**
- `/code-quality microsoft365-connector`: **PASS** (no hard caps)

## Cross-validation (plan tasks → commits)

| Task | Status |
|---|---|
| T1.1 (descriptor + Entra refresher) | ✅ + AC-3 assertion added |
| T1.2 (per-provider tokenService factory) | ✅ |
| T2.1 (Graph client) | ✅ + 503/host/clamp/negative tests |
| T3.1 (connector) | ✅ + per-drive 403 skip, id guards |
| T4.1 (connect route) | ✅ (encrypted/never-echo/rag:write/foreign/no-vault) |
| T4.2 (worker wiring) | ✅ + decoupled from Google gate |
| T5.1 (real-PG sync + isolation) | ✅ split into focused cases |

**Handoff decision:** READY_TO_MERGE — no BLOCKER, no unresolved HIGH; all plan acceptance
criteria validated with evidence against real Postgres.
