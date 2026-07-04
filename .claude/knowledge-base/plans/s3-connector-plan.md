---
slug: s3-connector
milestone_id: M15
created_at: 2026-07-04
goal: Add an Amazon S3 (static IAM key) source connector reusing the M12 Connector foundation, proven by a real-PG sync test ingesting an S3 object by external_id=Key + a cross-tenant isolation test, with OAuth providers byte-unchanged.
---

# Plan: Amazon S3 connector — non-OAuth (IAM/API-key) auth axis — M15

## Goal

Add an `s3` source connector that ingests bucket objects by key, authenticated by
static IAM access-key/secret (NOT OAuth), reusing the M12 sync/`resolveIngest`/vault/
isolation foundation UNCHANGED — proven by a real-Postgres sync test that ingests an S3
object by `external_id=Key` and a cross-tenant isolation test, with OAuth connectors
(google-drive/notion/microsoft-365) provably byte-unchanged.

## Context

theo-rag has proven only OAuth connectors (M12 google-drive, M13 notion, M14
microsoft-365). M15 is the design test that the credential vault + sync worker are
auth-model-agnostic: a non-OAuth connector must make the `OAuthTokenService` /
`TokenRefresher` step OPTIONAL. If S3 forces an OAuth-shaped change to the core, the
abstraction leaked. Grounded by the discovery blueprint
(`.claude/knowledge-base/discoveries/blueprints/s3-connector-blueprint.md`,
2 research agents: reference prior art + authoritative AWS SDK v3 mechanics).

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Why it exists / role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | 138 | b9200fa (M14) | Domain `Connector` port + `ProviderDescriptor` (authMode) + provider descriptors |
| `packages/core/src/domain/connectors/connector.test.ts` | ~75 | b1bbfe9 (M14) | Descriptor assertions |
| `packages/api/src/server/connectors/connector-sync.ts` | ~175 | c65363e (M14) | `syncConnection` — the OAuth token step is the seam |
| `packages/api/src/server/connectors/connector-sync.test.ts` | ~440 | b1bbfe9 (M14) | Sync unit tests (parity per provider) |
| `packages/api/src/server/handlers/connectors.ts` | ~190 | 2b3bfd1 (M14) | Connect routes (google/notion/microsoft-365) |
| `packages/api/tests/contract/connectors.contract.test.ts` | ~250 | 38b525d (M14) | Connect-route contract tests |
| `packages/api/src/worker.ts` | ~760 | f95311b (M14) | Composition root: `buildConnectorFactory` / `buildTokenServiceFor` + gate |
| `packages/api/src/worker-boot.test.ts` | ~260 | f95311b (M14) | Pure-helper wiring tests |
| `packages/api/src/server/connectors/s3-client.ts` | (NEW) | — | `S3SourceClient` port + `@aws-sdk/client-s3` adapter |
| `packages/api/src/server/connectors/s3-connector.ts` | (NEW) | — | `S3Connector` implementing the Connector port |
| `packages/api/package.json` | — | — | add `@aws-sdk/client-s3` dependency |
| `CHANGELOG.md` | — | — | `[Unreleased] § Added` entry (#M15) |

### Current callers / dependents

- `syncConnection` (`connector-sync.ts:74`) is called by the worker's `connectorSync` closure (`worker.ts` composition root) and by `connector-sync.test.ts`. Signature UNCHANGED (only the `ConnectorSyncDeps.tokenService` return type widens).
- `buildConnectorFactory` / `buildTokenServiceFor` (`worker.ts`) are called by `bootWorker` (composition root) and `worker-boot.test.ts`. The `ConnectorBuilderSet` gains an `s3` key; `buildTokenServiceFor` gains an `s3→undefined` branch.
- `ProviderDescriptor.authMode` (`connector.ts:65`) is asserted in `connector.test.ts`; widening the union is additive.
- `registerConnectorsRoutes` (`connectors.ts:60`) is wired at `app.ts:493`; the new route is additive.

### Domain glossary

- **`SourceRef`** — `{externalId, name, mimeType, modifiedTime?, removed?}`; a discovered source. For S3, `externalId = Key`.
- **`Connector` port** — `discover(cursor?) → {sources, nextCursor}` + `fetch(ref) → {text, mimeType}`.
- **`S3SourceClient`** (NEW) — narrow DIP port: `list({prefix?, cursor?}) → {objects, nextCursor}` + `fetch(key) → Buffer`. The `@aws-sdk/client-s3` seam.
- **`ContinuationToken`** — S3's opaque, stateless keyset-pagination token; the connector cursor (ADR-2).
- **`resolveIngest`** — the M11 content-sha256 dedup / version-bump primitive; unchanged.
- **`fileToText` / `isSupportedMime`** — the M8 text-extraction pipeline; reused.

### Architecture boundaries affected

- DIP: the `S3SourceClient` port lives in the api connectors layer; the adapter wraps the SDK (SDK types + error classes quarantined inside the adapter). The connector depends on the port (`rules/architecture.md § 2`).
- The domain (`connector.ts`) gains no SDK import (descriptor only) — DIP boundary held.

## Prior Art & Related Work

- Discovery blueprint: `.claude/knowledge-base/discoveries/blueprints/s3-connector-blueprint.md` (4 coverage corners + 5 ADRs).
- Reference (paging bug to AVOID — first-page-only): `.claude/knowledge-base/references/r2r/py/core/providers/file/s3.py`.
- Reference (skip-folders + static creds): `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-s3/llama_index/readers/s3/base.py`.
- Reference (incremental cursor + delete model, informs ADR-5): `.claude/knowledge-base/references/nango/packages/runner-sdk/lib/sync.ts`.
- The M14 precedent to copy (connector + tests + wiring shape): `packages/api/src/server/connectors/microsoft365-connector.ts`.

## ADRs

### ADR-1 — Conditional OAuth token step via `tokenService` returning `undefined`

The seam: `ConnectorSyncDeps.tokenService` widens from `(providerId) => OAuthTokenService`
to `(providerId) => OAuthTokenService | undefined`. `undefined` ⟺ **intrinsically
non-OAuth provider** (s3) → `syncConnection` SKIPS `resolveAccessToken` and passes the
raw decrypted credential JSON to the connector. The composition root guarantees
`undefined` is returned ONLY for `s3` (never for an OAuth-but-unconfigured provider —
those get a fallback service), so the signal is unambiguous.
*Rejected alternatives:* (a) a separate `authModeFor(providerId)` / `usesOAuth` dep — two
seams for one decision, and the `undefined` return already carries the signal once the
composition-root invariant holds; (b) a second `staticCredentialFactory` dep — redundant
with `connectorFactory`'s existing credential-material arg. *Rule:* `rules/error-handling.md`
(fail-fast typed) + `rules/architecture.md` (composition root owns wiring).

### ADR-2 — Cursor = S3 `NextContinuationToken` (opaque, one page per `discover`)

`discover(cursor)` returns ONE bounded page (`MaxKeys ≤ 1000`); `nextCursor =
NextContinuationToken` while `IsTruncated`, else `''` (sweep complete → next run restarts
a full sweep). The token is server-stateless and safe to persist across runs. Content
change-detection is delegated to `resolveIngest` sha256 dedup (re-listing unchanged
objects is a cheap no-op — no re-embed), so NO watermark and NO ETag comparison.
*Rejected:* (a) `StartAfter=lastKey` watermark — viable and more human-meaningful, but the
continuation token is S3's native resume primitive and the port models an opaque string;
(b) `LastModified` "since" filter — S3 has no server-side since-filter, would still list
everything. Bounding per page satisfies M15 risk #3 (large buckets, no unbounded memory).

### ADR-3 — Official `@aws-sdk/client-s3`, static-creds only

Use the official SDK (typed models + typed error taxonomy + adaptive `SlowDown`/503 retry
+ `sdkStreamMixin` transforms) over hand-rolled SigV4 (`aws4fetch`) — this is a Node
SERVER connector, so the SDK's ~MB footprint is irrelevant and hand-rolling SigV4 + XML
parsing + retry is a Rule 9 violation. Static `credentials: {accessKeyId, secretAccessKey,
sessionToken?}` needs ZERO extra packages and disables the ambient provider chain (tenant-
config-only creds). *Rejected:* `aws4fetch` (reinvents SigV4/XML/retry; reserve for a future
edge deploy); role-ARN via `@aws-sdk/credential-providers` — DEFERRED (config carries an
optional `roleArn` field for future OCP; not implemented in M15).

### ADR-4 — Narrow injected `S3SourceClient` port (no test-only dep)

Define a narrow port `S3SourceClient { list, fetch }`; the production adapter wraps
`S3Client` (paging loop + `transformToByteArray` + error mapping + byte cap); the connector
depends on the port; tests inject a fake. The adapter itself is tested against an injected
`{ send }`-shaped seam. *Rejected:* `aws-sdk-client-mock` test-dep — the project convention
is DIP injection (its OAuth connectors inject `fetch`); injecting the raw `S3Client` — leaks
the SDK's broad `Body` types + error classes into the connector.

### ADR-5 — v1 detects NEW + CHANGED, NOT bucket deletions

S3 has no changes-since API; detecting an object removed-from-bucket needs a full-sweep
`external_id` set-diff against the prior key-set (nango `track_deletes`,
`references/nango/packages/runner-sdk/lib/sync.ts:86-96`), which requires a cross-run
per-sweep generation marker + a repo "list external_ids" method — disproportionate for a
first non-OAuth proof. *Chosen:* NEW+CHANGED via sha-dedup + graceful `NoSuchKey`-on-fetch
(an object concurrently deleted between list and fetch → skip). *Rejected:* full-sweep
diff (deferred follow-up). Same posture as llama-index + r2r-as-source (NEW+CHANGED only).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The non-OAuth seam (widening `tokenService` to `\| undefined` + branching in `syncConnection`) is the first core edit since M12 and could regress the 3 OAuth providers. | MEDIUM | A regression test asserts OAuth providers still resolve+rotate tokens AND the revoked-token path is unchanged; the diff review shows the only OAuth-path change is the `if (oauthService !== undefined)` wrapper. | impl |
| `@aws-sdk/client-s3` transitive CVE (historically via `fast-xml-parser`). | MEDIUM → **RESOLVED** | `/deps-audit` verified `@aws-sdk/client-s3@3.1079.0`: 26-package tree, uses `@aws-sdk/xml-builder` (NOT `fast-xml-parser`), `npm audit` = **0 vulnerabilities** (info/low/moderate/high/critical all 0). No allowlist needed. | deps-audit (done) |
| Large buckets → unbounded memory. | MEDIUM | One page per `discover` (`MaxKeys ≤ 1000`), resume via cursor; a per-object byte cap on `fetch` (OOM guard). Unit-tested via the pagination + oversized cases. | impl |
| Static credential rotation: no refresh — a revoked/expired key cannot self-heal. | LOW | Fails-closed to `error` on the next sync (same posture as Notion revocation); documented, no re-auth path in M15. | docs |

## Unresolved Questions

(none — every decision is resolved at plan time; deletion reconciliation is explicitly
deferred per ADR-5, role-ARN deferred per ADR-3.)

## Failure scenarios

- **Invalid credentials** (`InvalidAccessKeyId`/`SignatureDoesNotMatch`/`AccessDenied`, 403):
  the adapter maps to a typed terminal error; `syncConnection` flips the connection to
  `error`, cursor NOT advanced. Reproduced by a fake `send` that throws a `{name:'AccessDenied', $metadata:{httpStatusCode:403}}`.
- **Bucket not found** (`NoSuchBucket`, 404): typed terminal config error → connection
  `error`. Reproduced by a fake `send` throwing `NoSuchBucket`.
- **Throttling** (`SlowDown`, 503): the SDK's adaptive retry absorbs transient throttles;
  on terminal exhaustion the adapter surfaces a typed retryable error and the cursor is not
  advanced. Reproduced by a fake `send` throwing `{name:'SlowDown', $metadata:{httpStatusCode:503}}`.
- **Object deleted mid-sync** (`NoSuchKey`, 404) on `fetch`: skip the object, continue the
  sweep. Reproduced by a fake `fetch` throwing `NoSuchKey` for one key.
- **Oversized object** (`ContentLength > cap`): typed error / skip before buffering (OOM
  guard). Reproduced by a fake object whose size exceeds the cap.

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why (Rule 9) |
|---|---|---|---|
| `pg` / `drizzle-orm` | installed | npm | connections store (unchanged) |
| `@paralleldrive/cuid2` | installed | npm | connection ids (unchanged) |
| (Node built-in `Buffer`/`Readable`) | node 22 | — | object bytes → text |

### New — to be introduced

| Package | Version | Ecosystem | Why (Rule 9 — don't reinvent) |
|---|---|---|---|
| `@aws-sdk/client-s3` | `3.1079.0` (pin exact; `/deps-audit`-verified) | npm | Official S3 SDK — typed models, error taxonomy, adaptive retry, stream transforms; hand-rolling SigV4/XML/retry is a Rule 9 violation (ADR-3). Static creds only → no `@aws-sdk/credential-providers`. |

### Removed

(none)

## Dependency Graph

```
Phase 1 (auth seam + s3 descriptor) ──┬─> Phase 3 (S3Connector)
Phase 2 (S3 client adapter) ──────────┘        │
                                               v
                                     Phase 4 (wiring: route + factory + gate)
                                               │
                                               v
                                     Phase 5 (real-PG integration validation)
```

Phase 1 and Phase 2 are independent (parallelizable). Phase 3 needs both. Phase 4 needs Phase 3. Phase 5 needs Phase 4.

## Phase 1: the auth seam + s3 descriptor

### T1.1 — widen `authMode` union + add `s3Descriptor` (api-key)

#### Objective
Declare `s3` as an `api-key` provider in the domain (no OAuth endpoints).

#### Why this step (action + reasoning)
1. **What:** widen `ProviderDescriptor.authMode` from `'oauth2'` to `'oauth2' | 'api-key'`; add `s3Descriptor = { providerId: 's3', displayName: 'Amazon S3', authMode: 'api-key', authorizationUrl: '', tokenUrl: '', authorizeParams: {...}, defaultScopes: [], apiBaseUrl: '' }` (or a minimal api-key-shaped descriptor with an optional `roleArn` note). No SDK import in the domain.
2. **Why now:** the descriptor is the declarative identity `connectorFactory` + the connect route key against; `api-key` is the intrinsic auth-mode signal.

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts (widen union + s3Descriptor)
packages/core/src/domain/connectors/connector.test.ts (assert the s3 descriptor)
```

#### Deep file dependency analysis
`ProviderDescriptor.authMode` (`connector.ts:65`) is a literal union; widening is additive and back-compatible with the 3 OAuth descriptors. `connector.test.ts` asserts each descriptor.

#### TDD
RED: `test_s3_descriptor_declares_api_key_auth_no_oauth_endpoints` — `s3Descriptor.providerId==='s3'`, `authMode==='api-key'`, no non-empty `authorizationUrl`/`tokenUrl` (S3 has no OAuth), `defaultScopes` empty.
GREEN: widen the union + add the descriptor.
REFACTOR: none.
VERIFY: `pnpm --filter @usetheo/rag test connector`

#### Concurrency tests
(none — single-threaded). A pure declarative constant.

#### Acceptance Criteria
- [ ] `microsoft365Descriptor`/`googleDriveDescriptor`/`notionDescriptor` still typecheck (union widened, not narrowed) — asserted.
- [ ] `s3Descriptor.authMode === 'api-key'` and no OAuth endpoints — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag test connector` reports 0 failing tests.

### T1.2 — conditional OAuth token step in `syncConnection` (the framework seam, ADR-1)

#### Objective
Make the OAuth token-resolution step optional; a non-OAuth provider receives the raw decrypted credential.

#### Why this step (action + reasoning)
1. **What:** widen `ConnectorSyncDeps.tokenService` to `(providerId) => OAuthTokenService | undefined`. In `syncConnection`: decrypt to a raw JSON string once; `const oauthService = deps.tokenService(conn.provider_id)`; if `oauthService !== undefined` → the existing OAuth branch (parse `OAuthCredential`, `resolveAccessToken`, persist rotation) sets `credentialMaterial = accessToken`; else → `credentialMaterial = decryptedJson` (raw). Pass `credentialMaterial` to `connectorFactory(provider_id, credentialMaterial)`. The `OAuthRevokedError` handling stays inside the OAuth branch.
2. **Why now:** this is the single core edit that proves the token service is OPTIONAL (M15 thesis).

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.ts (conditional token step)
packages/api/src/server/connectors/connector-sync.test.ts (non-OAuth skip + OAuth-unchanged)
```

#### Deep file dependency analysis
`connector-sync.ts:93-120` is the OAuth block; the decrypt at :96-100 becomes a raw-string decrypt, `JSON.parse` moves inside the OAuth branch. The 3 OAuth providers keep resolving a token (composition root returns a service for them). `connectorFactory`'s second arg is now "credential material" (access token OR raw JSON) — a doc-comment change, no signature change.

#### TDD
RED: `test_non_oauth_provider_skips_token_resolution_and_passes_raw_credential` — `tokenService` returns `undefined` for `'s3'`; a spy connector factory asserts it received the raw decrypted credential JSON (not a resolved token); `resolveAccessToken` never called.
RED: `test_oauth_provider_still_resolves_token_unchanged` — `tokenService('google-drive')` returns a real service; the google sync still resolves + passes the access token (regression: OAuth byte-unchanged).
RED (negative): `test_oauth_revoked_still_flips_status` — the existing revoked-token test stays green (OAuth branch unchanged).
GREEN: wrap the OAuth block in `if (oauthService !== undefined)`.
REFACTOR: extract `credentialMaterial` resolution if it clarifies.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync`

#### Concurrency tests
(none — single-threaded). The single-flight `claimForSync` CAS is unchanged; existing concurrent test is the regression guard.

#### Acceptance Criteria
- [ ] A non-OAuth provider (`tokenService`→undefined) skips `resolveAccessToken` and the connector receives the raw decrypted credential — asserted.
- [ ] All 3 OAuth providers still resolve + rotate tokens unchanged; the revoked-token fail-closed path is unchanged — asserted (regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connector-sync` reports 0 failing tests.

## Phase 2: the S3 client adapter (port + SDK wrapper)

### T2.1 — `S3SourceClient` port + `createS3Client` adapter (`@aws-sdk/client-s3`)

#### Objective
A narrow, hermetically-testable S3 port over the official SDK: paginated list + byte-capped fetch + typed error mapping.

#### Why this step (action + reasoning)
1. **What:** add `s3-client.ts` — a domain-shaped port `S3SourceClient { list(input:{cursor?:string}) → {objects: S3ObjectRef[], nextCursor?: string}; fetch(key:string) → Buffer }` where `S3ObjectRef = {key, size, lastModified?}`. `createS3Client(config: S3ConnectorConfig, deps?: { send?: (cmd)=>Promise<unknown>; maxBytes?: number })` builds an `S3Client({ region, credentials, endpoint?, maxAttempts:5, retryMode:'adaptive' })` and exposes: `list` → `ListObjectsV2Command({Bucket, Prefix, MaxKeys, ContinuationToken:cursor})`, returns `objects` (skip `Key.endsWith('/')`) + `nextCursor = IsTruncated ? NextContinuationToken : undefined`; `fetch` → `GetObjectCommand`, `ContentLength > maxBytes` → typed `S3ObjectTooLargeError`, else `Buffer.from(await Body.transformToByteArray())`. Error mapping via `err.name` + `$metadata.httpStatusCode`: `NoSuchBucket`/`AccessDenied`/`InvalidAccessKeyId`/`SignatureDoesNotMatch` → `S3ApiError` (terminal, carries status); `NoSuchKey` → `S3ObjectNotFoundError`; `SlowDown`/503 → `S3ApiError` (retryable flag). The `deps.send` seam makes it hermetic (default: the real `S3Client.send`).
2. **Why now:** the SDK types + error taxonomy must be quarantined here before the connector consumes them.

#### Files to edit
```
packages/api/src/server/connectors/s3-client.ts (NEW)
packages/api/src/server/connectors/s3-client.test.ts (NEW)
packages/api/package.json (add @aws-sdk/client-s3@3.1079.0)
```

#### Deep file dependency analysis
New module; imports `@aws-sdk/client-s3` (ListObjectsV2Command, GetObjectCommand, S3Client) — the ONLY SDK import site. Exposes typed errors reused by the connector. No existing caller until Phase 3/4.

#### TDD
RED: `test_list_maps_objects_and_skips_folder_keys` — fake `send` returns `Contents:[{Key:'a.txt',Size:3,LastModified},{Key:'sub/'}]`, `IsTruncated:false` → `objects` has only `a.txt`, `nextCursor` undefined.
RED: `test_list_threads_continuation_token` — `IsTruncated:true, NextContinuationToken:'CT'` → `nextCursor==='CT'`; a second `list({cursor:'CT'})` passes `ContinuationToken:'CT'` to the command.
RED: `test_list_empty_page_no_contents` — `Contents` undefined → `objects:[]`, no crash.
RED (EC): `test_fetch_returns_object_bytes` — fake `send` returns a Body whose `transformToByteArray` yields the payload → `Buffer` equals it.
RED (negative): `test_fetch_oversized_object_throws_typed` — `ContentLength` > cap → `S3ObjectTooLargeError`.
RED (negative): `test_error_mapping` — `send` throws `{name:'NoSuchBucket',$metadata:{httpStatusCode:404}}` → `S3ApiError{status:404}`; `AccessDenied`(403) → `S3ApiError{status:403}`; `SlowDown`(503) → `S3ApiError{status:503, retryable:true}`; `NoSuchKey`(404) on fetch → `S3ObjectNotFoundError`.
GREEN: implement the adapter.
REFACTOR: extract the error-mapping into one helper (avoid the M14 DRY finding — a single `mapS3Error`).
VERIFY: `pnpm --filter @usetheo/rag-api test s3-client`

#### Concurrency tests
(none — single-threaded). Stateless per-call adapter; no shared mutable state.

#### Failure scenarios
Covered by the `test_error_mapping` + `test_fetch_oversized` negative cases above (403/404/503/NoSuchKey/oversize each assert the SPECIFIC typed error).

#### Acceptance Criteria
- [ ] `list` pages via `ContinuationToken`, skips folder keys, empty page → `[]` — asserted.
- [ ] `fetch` returns object bytes; oversized → typed error — asserted.
- [ ] Error mapping: NoSuchBucket/AccessDenied/SlowDown → typed `S3ApiError` with status; NoSuchKey → `S3ObjectNotFoundError` — asserted (negative cases).
- [ ] `@aws-sdk/client-s3` is the only SDK import; `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test s3-client` reports 0 failing tests.

## Phase 3: the S3 connector adapter

### T3.1 — `S3Connector` — paginated discover + fetch→fileToText

#### Objective
Implement the `Connector` port over `S3SourceClient`: one-page discover + content extraction.

#### Why this step (action + reasoning)
1. **What:** add `s3-connector.ts` — `createS3Connector(client: S3SourceClient)` returns `{ providerId:'s3', discover(cursor?), fetch(ref) }`. `discover(cursor)`: `client.list({cursor})`; for each object emit `SourceRef{ externalId: obj.key, name: basename(obj.key), mimeType: mimeFromExt(obj.key), modifiedTime: obj.lastModified?.toISOString(), removed:false }` ONLY when `isSupportedMime(mimeFromExt(key))` (skip unsupported); `nextCursor = result.nextCursor ?? ''`. `fetch(ref)`: `client.fetch(ref.externalId)` → `fileToText(buf, ref.mimeType, ref.name)`; a `S3ObjectNotFoundError` (concurrently deleted) → rethrow as a skip-signal OR return empty — decision: **let it propagate a typed error caught by the sync loop as a per-object skip** (add a `fetch` guard in the connector that swallows `S3ObjectNotFoundError` into a sentinel the sync treats as skip; simplest: the connector's `fetch` rethrows and Phase 5 verifies the sync skips it — mirror the graceful path). `mimeFromExt` maps extension → MIME (reuse or a tiny map; no new dep).
2. **Why now:** this is the M15 core; hermetic-testable with the fake `S3SourceClient`.

#### Files to edit
```
packages/api/src/server/connectors/s3-connector.ts (NEW)
packages/api/src/server/connectors/s3-connector.test.ts (NEW)
```

#### Deep file dependency analysis
Implements `Connector` (`@usetheo/rag/connectors`). Imports `fileToText`/`isSupportedMime` (`../ingest/file-to-text.js`) + the `S3SourceClient` port (T2.1). `external_id = Key` is the contract with `resolveIngest`.

#### TDD
RED: `test_first_discover_lists_objects_as_sourcerefs` — fake client returns 2 supported objects → 2 SourceRefs with `externalId=key`, `nextCursor` from the client.
RED: `test_discover_threads_continuation_cursor` — cursor passed through to `client.list({cursor})`; `nextCursor` surfaced; empty (`undefined`) → `''`.
RED (EC): `test_discover_skips_unsupported_mime` — a `.zip` key is not emitted.
RED: `test_fetch_downloads_and_extracts_text` — `fetch({externalId:'a.txt', mimeType:'text/plain'})` → `client.fetch('a.txt')` → text.
RED (negative): `test_fetch_missing_object_surfaces_typed_skip` — `client.fetch` throws `S3ObjectNotFoundError` → the connector surfaces it as the documented skip signal.
RED (EC): `test_discover_empty_bucket` — no objects → `[]` + `nextCursor:''`.
GREEN: implement the connector.
REFACTOR: extract `mimeFromExt` if used in >1 place.
VERIFY: `pnpm --filter @usetheo/rag-api test s3-connector`

#### Concurrency tests
(none — single-threaded). A pure transform over the client; the single-flight proof is at the sync layer (T5.1).

#### Failure scenarios
`test_fetch_missing_object_surfaces_typed_skip` (a concurrently-deleted object) — asserts the typed skip, no crash.

#### Acceptance Criteria
- [ ] `discover` maps objects → SourceRefs by `external_id=Key`, threads the continuation cursor, skips unsupported MIME + folders (folders skipped in the client) — asserted.
- [ ] `fetch` downloads + extracts text via `fileToText`; a missing object surfaces a typed skip — asserted (negative case).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test s3-connector` reports 0 failing tests.

## Phase 4: wiring — connect route + factory branch + gate

### T4.1 — `POST /v1/connectors/s3/connect` (static-credential axis)

#### Objective
A connect route that stores encrypted static S3 credentials + bucket config, workspace-scoped, fail-closed.

#### Why this step (action + reasoning)
1. **What:** add the route to `connectors.ts` — body `{collection_id, access_key_id, secret_access_key, region, bucket, prefix?, session_token?, endpoint_url?}`; vault-fail-closed 503; collection-ownership 404; validate required fields (422 on missing access_key_id/secret_access_key/region/bucket); store the credential JSON `{accessKeyId, secretAccessKey, region, bucket, prefix?, sessionToken?, endpointUrl?}` encrypted; `provider_id:'s3'`; NEVER echo the secret. (Non-secret bucket/region/prefix live in the encrypted blob → no schema migration; KISS.)
2. **Why now:** the API surface to create an S3 connection.

#### Files to edit
```
packages/api/src/server/handlers/connectors.ts (add the s3 connect route)
packages/api/tests/contract/connectors.contract.test.ts (s3 connect contract tests)
```

#### Deep file dependency analysis
Reuses the vault + collection-ownership guards + `presentConnection` — same as the OAuth routes. `provider_id:'s3'` matches the connectorFactory + `tokenServiceFor` keys. A new `ConnectBody` field set (S3 fields) — extend the interface.

#### TDD
RED: `test_s3_connect_stores_encrypted_never_echoes_secret` — POST valid body → 201, response has no secret; stored ciphertext ≠ the secret_access_key plaintext; `provider_id==='s3'`.
RED (negative): `test_s3_connect_requires_rag_write` — a read key → 403.
RED (negative): `test_s3_connect_rejects_foreign_collection` — 404.
RED (negative): `test_s3_connect_rejects_missing_required_fields` — missing `bucket`/`region`/`secret_access_key` → 422.
RED (negative): `test_s3_connect_fail_closed_without_vault` — pool + no vault key → 503.
GREEN: add the route.
VERIFY: `pnpm --filter @usetheo/rag-api test connectors.contract`

#### Concurrency tests
(none — single-threaded). Stateless request handler.

#### Failure scenarios
The 422/403/404/503 negative cases above each assert the specific typed error body.

#### Acceptance Criteria
- [ ] Valid POST → 201, secret never echoed, ciphertext ≠ plaintext secret — asserted.
- [ ] `rag:write` gated (403); foreign collection (404); missing required field (422); no vault (503) — asserted (negative cases).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test connectors.contract` reports 0 failing tests.

### T4.2 — connectorFactory `s3` branch + `tokenServiceFor('s3')→undefined` + vault-only gate

#### Objective
Wire the S3 connector into the worker composition root; enable S3 with only the vault (no OAuth env).

#### Why this step (action + reasoning)
1. **What:** in `worker.ts`: add an `s3` builder to `ConnectorBuilderSet` — `s3: (cred) => createS3Connector(createS3Client(parseS3Config(cred)))` where `parseS3Config` JSON-parses + validates the raw credential material (typed error on malformed); add `'s3'` to `buildConnectorFactory`'s dispatch; `buildTokenServiceFor` returns `undefined` for `'s3'` (before the OAuth branches) and no longer throws when no OAuth service exists (an S3-only deploy has no fallback but never reaches it); OPEN the connector-sync gate to run when `vaultKey` is present (S3 needs no OAuth app env) — build the google/microsoft token services conditionally as today. Import `createS3Client`/`createS3Connector` in the dynamic batch. CHANGELOG `(#M15)`.
2. **Why now:** the composition root binds provider→adapter + provider→(optional)tokenService.

#### Files to edit
```
packages/api/src/worker.ts (s3 builder + tokenServiceFor s3-undefined + vault-only gate + imports)
packages/api/src/worker-boot.test.ts (dispatch + undefined-for-s3 + s3-only gate assertions)
CHANGELOG.md ([Unreleased] § Added, #M15)
```

#### Deep file dependency analysis
`buildConnectorFactory` (`worker.ts`) gains an `s3` dispatch; `ConnectorBuilderSet` gains `s3`. `buildTokenServiceFor` return type widens to `| undefined` and adds the `s3→undefined` branch (remove the no-service throw — an S3-only deploy is valid). The gate `if (vaultKey && (gConfigured || mConfigured))` → `if (vaultKey)`.

#### TDD
RED: `test_connector_factory_dispatches_s3` — `buildConnectorFactory` with a fake `s3` builder → `factory('s3', cred)` returns the S3 connector; unknown still throws.
RED: `test_token_service_for_s3_is_undefined` — `buildTokenServiceFor({...})('s3') === undefined`; OAuth providers still resolve; an S3-only `buildTokenServiceFor({})` does NOT throw and `('s3')===undefined`.
RED: `test_worker_gate_opens_on_vault_only` — the gate predicate is true with only the vault key set (S3-only deploy wires the sync consumer). (Asserted via the extracted gate predicate or a bootWorker path.)
GREEN: add the branch + widen + open the gate.
VERIFY: `pnpm --filter @usetheo/rag-api test worker-boot`

#### Concurrency tests
(none — single-threaded). Boot-time wiring.

#### Acceptance Criteria
- [ ] `connectorFactory('s3', cred)` returns an `S3Connector`; `tokenServiceFor('s3')===undefined`; an S3-only config (no OAuth env) still wires the sync consumer — asserted.
- [ ] OAuth dispatch + token services unchanged; unknown provider still fails loud — asserted (regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0; `CHANGELOG.md [Unreleased] § Added` contains a `(#M15)` entry — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test worker-boot` reports 0 failing tests.

## Phase 5: integration validation + evidence (real Postgres)

### T5.1 — real-PG sync (S3 discover→fetch→resolveIngest by external_id) + cross-tenant isolation

#### Objective
Prove the whole non-OAuth path against real Postgres: an `s3` connection syncs an object by `external_id=Key` (version bump on change), workspace-isolated, with the token step skipped.

#### Why this step (action + reasoning)
1. **What:** (a) an in-memory `connector-sync` case (mirror the M14 T5.1): seed an `s3` connection; run `syncConnection` with `tokenService:()=>undefined`, a fake `S3SourceClient` → real `S3Connector` via `connectorFactory('s3',...)`, real in-memory repos; assert the object is ingested by `external_id=Key` (created), unchanged re-sync = no-op, changed = version bump, a `NoSuchKey`-on-fetch object is skipped (sync continues), and the token step was NOT invoked. (b) a real-PG cross-tenant isolation test (`s3-connector-isolation-pg.integration.test.ts`, copy `microsoft365-connector-isolation-pg`): an `s3` connection owned by `default` is not resolvable by tenant B; the static secret is encrypted at rest; the s3 connect route fail-closes (503) without a vault.
2. **Why now:** the mandate requires 100%-functional evidence against real PG for the non-OAuth framework path.

#### Files to edit
```
packages/api/src/server/connectors/connector-sync.test.ts (an s3 sync case, in-memory)
packages/api/tests/integration/s3-connector-isolation-pg.integration.test.ts (NEW)
```

#### Deep file dependency analysis
Reuses `syncConnection`, the in-memory repos, and the real-PG connections store + vault. The `s3` case exercises the ADR-1 seam end-to-end (undefined token service → raw credential → S3Connector).

#### TDD
RED (pre-seam): an `s3` connection with a required `tokenService` cannot skip the token step.
GREEN (post Phases 1-4): the sync ingests the object by external_id (created), re-sync unchanged = no-op, changed = version bump, NoSuchKey-on-fetch = skip (sync completes), token step skipped; real-PG: tenant B `get` of tenant A's `s3` connection → undefined; secret encrypted at rest; connect fail-closed 503.
VERIFY: `pnpm --filter @usetheo/rag-api test connector-sync` + `pnpm --filter @usetheo/rag-api test:integration s3-connector-isolation`

#### Concurrency tests
The single-flight `claimForSync` concurrent test is exercised across the new provider by the existing suite (regression guard).

#### Failure scenarios
`NoSuchKey`-on-fetch skip is asserted in the in-memory sync case (a real removed/absent object).

#### Acceptance Criteria
- [ ] Real path: an S3 `discover→fetch→resolveIngest` ingests an object by `external_id=Key`; unchanged re-sync = no-op; changed = version bump; a `NoSuchKey` object is skipped; the OAuth token step was NOT invoked — asserted (in-memory repos + fake client).
- [ ] Real-PG: an `s3` connection owned by `default` is not resolvable by tenant B; stored ciphertext contains no plaintext secret; connect fail-closes 503 without a vault — asserted.
- [ ] Full suite green (incl. all existing connector tests) — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against real pgvector.

## Coverage Matrix

| Requirement (from ROADMAP M15 DoD) | Task(s) |
|---|---|
| `S3Connector` adapter (ListObjectsV2 + continuation cursor, GetObject → text) | T2.1, T3.1 |
| Static-credential path: `s3` descriptor `authMode:'api-key'`, connect stores encrypted creds, sync skips `OAuthTokenService` | T1.1, T1.2, T4.1 |
| Reuse proof: vault/connections/sync/cursor/resolveIngest/isolation UNCHANGED; only new framework touch = conditional OAuth step | T1.2 (seam), T5.1 (proof) |
| Incremental (continuation cursor) + isolation + failure scenarios (403/404/503 SlowDown/deleted object typed) | T2.1, T3.1, T5.1 |
| Real-PG cross-tenant isolation; static creds encrypted at rest | T5.1 |
| `pnpm -r test`+typecheck+lint green; `/code-quality` PASS; per-verb `rag:write` + fail-closed vault; secrets never logged/returned; CHANGELOG; `/review` READY_TO_MERGE | T4.1, T4.2, Final Phase |
| `@aws-sdk/client-s3` evaluated at `/deps-audit`; text extraction reuses M8 | Dependencies + T3.1 |
| Large buckets bounded per run + resume via cursor (no unbounded memory) | ADR-2, T2.1 (MaxKeys), T3.1 (one page) |
| Static credential rotation: revoked key fails-closed to `error` (documented, no re-auth) | R4, T1.2 |

## Global DoD

- [ ] All 5 phases' task DoDs met.
- [ ] `pnpm -r test` (unit+contract) + `pnpm --filter @usetheo/rag-api test:integration` (real pgvector) green — 0 failures.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` exit 0 (no new errors; pre-existing warnings only).
- [ ] `/deps-audit` on `@aws-sdk/client-s3` ∈ {PASS, PASS_WITH_CAVEATS} (no unallowlisted HIGH/CRITICAL CVE).
- [ ] `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Per-verb `rag:write` scope on the connect route; fail-closed vault (503); secrets never logged or returned.
- [ ] `CHANGELOG.md [Unreleased] § Added` has the `(#M15)` entry.
- [ ] Files stay within the ~500 LoC budget per `rules/architecture.md`.
- [ ] `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

The plan is NOT complete until the full chain passes:
1. `pnpm -r typecheck` + `pnpm -r lint` — 0 errors.
2. `pnpm -r test` — all unit+contract green.
3. `THEORAG_PG_URI=… pnpm --filter @usetheo/rag-api test:integration` — all real-PG green (incl. the new S3 isolation test).
4. `/deps-audit s3-connector` — no unallowlisted HIGH/CRITICAL on `@aws-sdk/client-s3`.
5. `/code-quality s3-connector` — verdict ∈ {PASS, PASS_WITH_CAVEATS}.
6. `/review s3-connector` — READY_TO_MERGE.

If any step fails, the plan failed — loop back, do not ship.
