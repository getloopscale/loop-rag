# Review: s3-connector (M15)

**Date:** 2026-07-04
**Reviewers (spawned agents):** 4 — architecture, test-quality, wiring+cross-validation, security+connector-domain
**Diff base:** `32dbef0` (parent of the first M15 code commit) → HEAD
**Verdict:** READY_TO_MERGE (after remediation)

## Summary

M15 adds the first NON-OAuth connector (Amazon S3, static IAM key), proving the connector
framework is auth-model-agnostic: the single core seam is making the OAuth token step
conditional (`tokenService(providerId) => OAuthTokenService | undefined`). The connector
maps S3 keyset pagination onto the port's opaque cursor, quarantines `@aws-sdk/client-s3`
behind a narrow `S3SourceClient` port, and reuses the vault / connections store /
`resolveIngest` / isolation store UNCHANGED. The first review round found 1 HIGH security
defect + 1 HIGH invariant defect + several MEDIUM resilience/correctness issues. **All
HIGH and merge-blocking findings were remediated**; the review re-verified green.

## Findings & remediation

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| M15-SEC-01 | HIGH (CWE-918) | Tenant-supplied `endpoint_url` (for MinIO) passed to the S3Client with no validation → worker-side SSRF: a tenant could point it at internal hosts / the IMDS metadata endpoint and exfiltrate the worker's own cloud role creds into their collection. | **Fixed** — `endpointUrl` removed entirely from the config, connect body, and `parseS3Config` (YAGNI — S3-compatible endpoints deferred to a future milestone behind an operator egress allowlist, never a tenant field). Test asserts a tenant `endpointUrl` is NOT parsed. |
| M15-ARCH-01 | HIGH | `buildTokenServiceFor` removed the pre-M15 fail-fast guard; in an S3-only deploy an OAuth provider resolved to `undefined` and its encrypted refresh-token JSON would be handed to the connector as raw material. The "undefined ⟺ non-OAuth" invariant was false. | **Fixed** — `undefined` now returned ONLY for `api-key` providers (`API_KEY_PROVIDERS` set); an OAuth provider with no configured service THROWS (Rule 8 fail-fast). worker-boot tests assert the throw for notion/google/microsoft in an S3-only deploy. |
| M15-PIPE-01 / XV-01 | MEDIUM (CWE-754) | Only `NoSuchKey` was a per-source skip; an oversized or unparseable object (`S3ObjectTooLargeError` / `FileParseError`) failed the WHOLE run and froze the cursor → a poison-pill re-hit every sync. | **Fixed** — the connector's `fetch` downgrades all three object-scoped errors to `SourceUnavailableError` (skip); connection-scoped errors (403/NoSuchBucket/throttle) still propagate fail-closed. 3 connector tests + 1 e2e sync test (oversized skip, sweep stays active). |
| M15-PIPE-02 | MEDIUM (CWE-459) | `connectorFactory` (which calls `parseS3Config`) ran OUTSIDE the sync try/catch → a corrupt stored credential threw uncaught, leaving the connection wedged in `syncing` forever. | **Fixed** — the factory call moved inside the try; a parse failure flips the connection to `error` (recoverable). Test: corrupt blob → rejects `S3ApiError`, status `error` not `syncing`. |
| M15-DOS-01 | MEDIUM (CWE-770) | The byte cap trusted the server-reported `ContentLength` (spoofable/absent→0) before buffering. | **Fixed** — re-checks the ACTUAL `bytes.byteLength` after `transformToByteArray` (defense in depth), AND asserts the pre-buffer guard never reads the body when `ContentLength` is honest. 2 tests. |
| M15-ARCH-03 | LOW (DRY) | The S3 credential-blob schema was duplicated on the write path (handler literal) and read path (`parseS3Config`). | **Fixed** — shared `serializeS3Config` paired with `parseS3Config`; the connect route builds the blob through it (adding a field now fails to compile on both sides). Round-trip test added. |
| M15-ARCH-02 / TEST-*| LOW | `defaultSend` had two identical ternary branches; several error-mapping aliases (`NotFound`/404, `ServiceUnavailable`/503), `parseS3Config` null/non-object/empty-string, and defensive list branches (empty-Key, truncated-without-token) were untested. | **Fixed** — ternary simplified to one expression; +10 negative/edge tests covering every alias + defensive branch. |
| M15-XV-02 | LOW | The non-OAuth seam test had a vacuous assertion (spy not wired into deps). | **Fixed** — a real `tokenServiceSpy` is injected; asserts it was consulted for `'s3'`, returned undefined, and `resolveAccessToken` was never called. |
| M15-TEST-04 | LOW | The unchanged/changed S3 re-sync was a multi-behavior test. | **Fixed** — split into two focused tests. |

### Accepted / documented (not merge-blocking)

- **M15-DATA-01 (deletions not propagated, ADR-5):** documented explicitly — S3 has no
  changes-since API; full-sweep set-diff deletion reconciliation is a deferred follow-up
  (same posture as llama-index + r2r-as-source). Added a KNOWN LIMITATION note in the
  connector doc-comment flagging the erasure/retention implication.
- **M15-XV-03 (s3Descriptor test-only in source):** matches the M12/M13/M14 descriptor
  precedent — descriptors are declarative, consumed by an OAuth authorize flow outside
  this repo; S3 has no such flow. Not a new defect.
- **TEST-09 (endpointUrl/sessionToken construction path):** endpointUrl removed (SEC-01);
  sessionToken pass-through is covered via parseS3Config round-trip.

## Quality gates (post-remediation)

- `pnpm -r typecheck`: **PASS** (0 errors)
- `pnpm --filter @usetheo/rag-api lint`: **PASS** (0 errors, 6 pre-existing project-wide warnings)
- `pnpm --filter @usetheo/rag lint`: **PASS**
- api unit+contract: **966 passed** (3 todo)
- core: **583 passed**
- integration (real pgvector): **125 passed**
- `/code-quality s3-connector`: **PASS** (no hard caps)
- `/deps-audit @aws-sdk/client-s3@3.1079.0`: **PASS** (26-pkg tree, `npm audit` 0 vulnerabilities)

## Cross-validation (plan tasks → commits)

| Task | Status |
|---|---|
| T1.1 (authMode union + s3Descriptor) | ✅ + descriptor assertion |
| T1.2 (conditional OAuth token step — the seam) | ✅ + seam skips token / OAuth-unchanged regression |
| T2.1 (S3SourceClient adapter) | ✅ + full error taxonomy + byte-cap + parseS3Config/serializeS3Config |
| T3.1 (S3Connector) | ✅ + object-scoped skip (NoSuchKey/oversized/unparseable) |
| T4.1 (connect route) | ✅ (encrypted/never-echo/rag:write/foreign/missing-field/no-vault) |
| T4.2 (worker wiring + vault-only gate) | ✅ + invariant-upholding tokenServiceFor |
| T5.1 (real-PG sync + isolation) | ✅ non-OAuth seam proven end-to-end + cross-tenant isolation |

## Reuse-unchanged verification (the M15 thesis)

The vault, connections store, `resolveIngest`, and isolation store are used UNCHANGED —
the only core edits are (a) the `tokenService` return type widened to `| undefined` with
the conditional OAuth branch (T1.2), and (b) the generic `SourceUnavailableError`
per-source skip (a justified generic resilience addition, fail-closed for real errors).
Cross-tenant isolation is proven against real Postgres for the new provider.

**Handoff decision:** READY_TO_MERGE — no BLOCKER, no unresolved HIGH; the SSRF vector and
the auth-invariant defect are fixed and re-verified, all plan acceptance criteria validated
with evidence against real Postgres.
