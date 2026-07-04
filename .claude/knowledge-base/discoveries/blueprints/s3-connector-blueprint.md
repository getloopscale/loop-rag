# Blueprint — Amazon S3 source connector (M15)

**Slug:** `s3-connector`
**Date:** 2026-07-04
**Milestone:** M15 — prove the `Connector` framework generalizes to the NON-OAuth (IAM/API-key) auth axis.
**Terminal artifact of:** cycle-discover. Consumed by `/to-plan`.

## Objective

Add an **Amazon S3** source connector that reuses the M12 connector foundation
(sync worker, `resolveIngest`, cursor, credential vault, isolation store) UNCHANGED,
but authenticated by **static IAM access-key/secret (not OAuth)**. The single new
framework seam is making the OAuth token-resolution step **conditional** on the
provider's auth mode, proving `OAuthTokenService` + `TokenRefresher` are OPTIONAL.

## Prior Art & Related Work

Deep research over `knowledge-base/references/` (llama-index, r2r, nango, anythingllm,
composio) + authoritative AWS SDK v3 docs. Honest scope: **no reference implements a
correct native `ListObjectsV2` pagination loop** — llama-index delegates to `s3fs` /
the boto3 resource collection; r2r's raw `list_objects_v2` is **first-page-only (a bug
to NOT copy)**; nango is the only source of a rigorous incremental-cursor + delete model.

## § 1 — S3 → `Connector` port mapping (the core technique)

The domain `Connector` port (`packages/core/src/domain/connectors/connector.ts`) is
`discover(cursor?: string) → {sources: AsyncIterable<SourceRef>, nextCursor: string}` +
`fetch(ref) → {text, mimeType}`. S3 keyset pagination is a near-perfect fit:

- `discover(undefined)` → `ListObjectsV2({ Bucket, Prefix, MaxKeys })` (first page).
- Map each `Contents[i]` → `SourceRef{ externalId: Key, name: basename(Key), mimeType: fromExt(Key), modifiedTime: LastModified, removed: false }`. **Skip `Key.endsWith('/')`** (pseudo-folders — llama-index-minio precedent, `readers-minio/.../base.py:120`).
- **Skip unsupported MIME** (reuse `isSupportedMime` from the M8 `file-to-text` pipeline).
- If `IsTruncated` → `nextCursor = NextContinuationToken`; else `nextCursor = ''` (sweep complete).
- **Loop `IsTruncated` YOURSELF** — do not repeat r2r's first-page bug (`r2r/py/core/providers/file/s3.py:267-274`). To bound memory on large buckets (M15 risk #3), each `discover()` returns ONE page (`MaxKeys ≤ 1000`) and the sync pipeline resumes via the opaque token across runs.

**Cursor semantics (ADR-2):** the cursor is the S3 `NextContinuationToken` — an
opaque, server-STATELESS token that S3 encodes the resume position into, safe to
persist and resume in a separate process invocation (authoritative: aws-sdk-js-v3
`ListObjectsV2` — the token carries no server session). Empty `''` = sweep done →
next `discover` restarts a fresh full sweep. Content change-detection is delegated to
the existing `resolveIngest` **sha256 dedup** (unchanged objects re-listed are a cheap
no-op — no re-embed), so the connector needs NO watermark and NO ETag comparison
(ETag ≠ MD5 for multipart uploads — nango's `etagMatchesContent` is only single-part
correct, `nango/packages/shared/lib/services/file/remote.service.ts:102-113`).

**Deletion detection (ADR-5):** S3 has NO changes-since API; detecting an object
removed-from-bucket requires a full-sweep set-diff against the prior key-set (nango's
`track_deletes` re-emits the ENTIRE set and diffs on the persistence side,
`nango/packages/runner-sdk/lib/sync.ts:86-96`). With a bounded per-run cursor that
spans multiple runs, this needs a per-sweep generation marker in the DB — **OUT of
scope for M15, deferred** (documented gap, same posture as llama-index + r2r-as-source
which detect NEW+CHANGED only). What M15 DOES handle: a `NoSuchKey` during `fetch` (an
object concurrently deleted between list and fetch) → skip gracefully, no crash.

## § 2 — The auth seam (the one framework edit)

Today `syncConnection` (`packages/api/src/server/connectors/connector-sync.ts:93-120`)
UNCONDITIONALLY decrypts → `tokenService(provider_id).resolveAccessToken(cred)` →
passes the `accessToken` string to `connectorFactory(provider_id, accessToken)`.

**Minimal seam (ADR-1):** widen `tokenService` to return `OAuthTokenService | undefined`.
- OAuth providers (google-drive / notion / microsoft-365): unchanged — service resolves a token; the connector gets the access token. **Byte-unchanged behavior — proven by a test.**
- Non-OAuth (s3): `tokenService('s3')` returns `undefined` → the token step is SKIPPED; the connector receives the **raw decrypted credential JSON string** as the second `connectorFactory` arg. The S3 connector parses `{accessKeyId, secretAccessKey, region, bucket, prefix?, sessionToken?, endpointUrl?}` from it.

This makes `connectorFactory`'s second arg "the credential material" (an access token
for OAuth, the raw credential JSON for api-key). No new dependency, no descriptor
lookup in the api layer — the `undefined` return IS the auth-mode signal. The descriptor
`authMode` union is widened `'oauth2' → 'oauth2' | 'api-key'` for the s3 descriptor +
the connect-route surface.

## § 3 — Coverage Corner 1 — Integration Tests

- **Hermetic unit tests** for the S3 connector: inject a fake `S3SourceClient` port
  (list/fetch). Assert: multi-page listing threads `ContinuationToken` → `nextCursor`;
  `Key.endsWith('/')` + unsupported-MIME skipped; `fetch` maps `GetObject` bytes → text
  via `fileToText`; `NoSuchKey` on fetch → skip; empty bucket → `[]` + `nextCursor:''`.
- **Adapter unit tests** for the real `S3Client` wrapper: inject a `{ send }`-shaped
  seam; assert error mapping — `NoSuchBucket`→typed config error, `AccessDenied`→typed
  auth error, `SlowDown`/503→typed retryable error (the SDK's adaptive retry handles the
  backoff; the adapter maps the terminal escape). Byte-cap on oversized objects.
- **Real-PG integration** (mirror `microsoft365-connector-isolation-pg.integration.test.ts`):
  an `s3` connection owned by `default` is not resolvable by tenant B; static creds
  encrypted at rest (ciphertext ≠ plaintext secret).
- **connector-sync in-memory parity** (mirror the M14 T5.1 case): a fake `S3SourceClient`
  → real `S3Connector` dispatched by `provider_id='s3'`, `tokenService('s3')===undefined`
  → ingests by `external_id=Key`; unchanged re-sync = no-op; changed = version bump.
- **OAuth-unchanged regression:** assert `tokenService('google-drive')` still resolves a
  token and google/notion/microsoft-365 sync is byte-unchanged (the seam did not regress OAuth).

## § 4 — Coverage Corner 2 — Dependencies

- **`@aws-sdk/client-s3`** (recent stable patch — pin exact). Node engines `>=18` (Node 22 OK), ESM+CJS dual. **Static creds only → NO `@aws-sdk/credential-providers`** (role-ARN deferred; config carries an optional `roleArn` for future OCP).
- **CVE watch (for `/deps-audit`):** no direct CVE in `client-s3`; live risk is transitive via **`fast-xml-parser`** — CVE-2026-41650 (moderate, `<5.7.0`) + CVE-2026-26278 (high). Mitigation: pin a recent `@aws-sdk/client-s3` patch that resolves the transitive to a fixed `fast-xml-parser`. `/deps-audit` gates this.
- **No test-only dep** (no `aws-sdk-client-mock`): hermetic tests inject the narrow port / a `{send}` seam, mirroring the project's `fetch`-injection convention.
- **Reuse (Rule 9 / parsimony rung 4):** `@aws-sdk/client-s3` official SDK over hand-rolled SigV4 (`aws4fetch`) — this is a Node SERVER connector (not an edge Worker), so the SDK's typed models + typed error taxonomy + adaptive retry + `sdkStreamMixin` transforms are exactly the correctness surface we must not reinvent. `aws4fetch` reserved for a future edge deploy only.

## § 5 — Coverage Corner 3 — Tools

- **Body → text:** SDK v3 Node runtime — `await res.Body.transformToByteArray()` → `Buffer.from(...)` → `fileToText(buf, mime, key)`. One-shot (stream can't rewind); `transformToByteArray` returns `Uint8Array` not `Buffer` (wrap). Do NOT `transformToString` binary (corrupts). Enforce a **max-object-size** guard (`res.ContentLength`) before buffering (OOM guard — no reference does this).
- **Static client:** `new S3Client({ region, credentials: { accessKeyId, secretAccessKey, sessionToken? }, endpoint?, maxAttempts: 5, retryMode: 'adaptive' })`. A literal `credentials` object DISABLES the ambient provider chain (no env/`~/.aws`/IMDS) — correct for tenant-config-only creds.
- **Pagination:** loop `IsTruncated` feeding `NextContinuationToken`; `MaxKeys ≤ 1000` (S3 hard cap). `Contents` is `undefined` (not `[]`) on an empty page — code `?? []`.
- **Vitest hermetic:** inject the fake port; no AWS network in the suite.

## § 6 — Coverage Corner 4 — Techniques

- **Error taxonomy (SDK v3):** `error.name` === S3 `Code`; `error.$metadata.httpStatusCode` === HTTP status; `error.$retryable?.throttling === true` marks `SlowDown`. Mapping: `NoSuchBucket`(404)/`AccessDenied`(403)/`InvalidAccessKeyId`(403)/`SignatureDoesNotMatch`(403) → terminal typed error (fail-closed, connection→`error`); `SlowDown`(503)/`ServiceUnavailable`(503) → retryable (SDK adaptive retry absorbs, the adapter surfaces a typed error only on terminal exhaustion); `NoSuchKey`(404) on fetch → skip the object.
- **DIP boundary:** narrow domain-shaped port `S3SourceClient { list(input) → {objects, nextCursor}; fetch(key) → Buffer }`; production adapter wraps `S3Client` (does the paging loop + transform + error mapping); the connector depends on the port. Tests inject a fake. Mirrors r2r's mockable `self.s3_client` (`r2r/py/core/providers/file/s3.py:26-42`) but as a narrow interface, not the raw SDK client.
- **Prefix scoping:** `Prefix` passed to `ListObjectsV2` (uniform across all references).

## § 7 — ADRs

- **ADR-1 — auth seam via `tokenService` returning `undefined`.** *Alternatives:* (a) a separate `authModeFor(providerId)` dep — rejected: pulls descriptor knowledge into the api layer; (b) a second `staticCredentialFactory` dep — rejected: two parallel seams for one decision. *Chosen:* `undefined` return is the single auth-mode signal; minimal, keeps OAuth byte-unchanged. Cited: `connector-sync.ts:93-120`.
- **ADR-2 — cursor = S3 `NextContinuationToken` (opaque, per-page).** *Alternatives:* (a) `StartAfter=lastKey` (more human-meaningful, robust to token-format change) — viable, but the continuation token is the S3-native resume primitive and the port already models an opaque string; (b) a `LastModified` watermark — rejected: S3 has no server-side "since" filter, would still list everything. *Chosen:* continuation token; empty = sweep done; sha-dedup handles unchanged.
- **ADR-3 — official `@aws-sdk/client-s3`, static-creds only.** *Alternatives:* `aws4fetch` (hand-rolled SigV4) — rejected for a Node server (Rule 9); role-ARN via `@aws-sdk/credential-providers` — deferred (config carries optional `roleArn` for future).
- **ADR-4 — narrow injected `S3SourceClient` port.** *Alternatives:* `aws-sdk-client-mock` test-dep — rejected (adds a dev dep; project convention is DIP injection); inject the raw `S3Client` — rejected (leaks the SDK's broad Body types + error classes into the connector). *Chosen:* narrow port, SDK quarantined in the adapter.
- **ADR-5 — v1 detects NEW+CHANGED, NOT deletions.** *Alternative:* full-sweep `external_id` set-diff (nango `track_deletes`, `sync.ts:86-96`) — rejected for M15: needs a cross-run per-sweep generation marker + a repo "list external_ids for collection" method; disproportionate for a first non-OAuth proof. *Chosen:* NEW+CHANGED via sha-dedup + graceful `NoSuchKey`-on-fetch; deletion reconciliation documented as a deferred follow-up.

## § 8 — Failure scenarios (mapped to the M15 DoD)

| Scenario | S3 signal | Handling |
|---|---|---|
| Invalid credentials | `InvalidAccessKeyId`/`SignatureDoesNotMatch`/`AccessDenied` (403) | typed terminal error → connection `error`, no retry |
| Bucket not found | `NoSuchBucket` (404) | typed terminal config error → connection `error` |
| Throttling | `SlowDown` (503, `$retryable.throttling`) | SDK adaptive retry; terminal exhaustion → typed retryable error, cursor NOT advanced |
| Object deleted mid-sync | `NoSuchKey` (404) on `fetch` | skip the object, continue the sweep |
| Oversized object | `ContentLength > cap` | typed error / skip (OOM guard) |

## Cross-references

- Reference (paging bug to avoid): `knowledge-base/references/r2r/py/core/providers/file/s3.py`
- Reference (skip-folders + static creds): `knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-s3/llama_index/readers/s3/base.py`
- Reference (incremental cursor + delete model): `knowledge-base/references/nango/packages/runner-sdk/lib/sync.ts`
- Reference (ETag/stream/creds): `knowledge-base/references/nango/packages/shared/lib/services/file/remote.service.ts`
- The seam: `packages/api/src/server/connectors/connector-sync.ts`
- The port: `packages/core/src/domain/connectors/connector.ts`
- The M14 precedent to copy: `packages/api/src/server/connectors/microsoft365-connector.ts` + `.test.ts`
