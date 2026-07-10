---
slug: v4-github-connector
created_at: 2026-07-10
goal: Add a GitHub connector on the api-key axis so a workspace can sync text/markdown files from configured repositories into a collection, proven end-to-end without live GitHub credentials.
roadmap: ROADMAP-v4.md
milestone: M2
---

# Plan — GitHub connector (ROADMAP-v4 M2 — dev-knowledge SaaS tail)

## Context

ROADMAP-v4 M2 adds GitHub (top SaaS-tail dev-knowledge source, 4/5 demand). A GitHub PAT / OAuth token is a STATIC credential — it fits the **api-key axis** proven by S3 (M15), NOT the OAuth-refresh axis. The connector reuses the M12 framework + the S3 config-JSON pattern (`parseS3Config`/`serializeS3Config`) + the Dropbox raw-fetch pattern (M0). Scope: **text/markdown files from configured repositories** (the RAG-primary GitHub content — READMEs, docs). Issues/PRs are a documented follow-up (not this slice — KISS).

## Goal

Ship a `github` `Connector` (descriptor + adapter + raw-fetch client + config parse + worker dispatch + connect route) that discovers text/markdown files across the configured repos (Git Trees API, recursive) and fetches file text, syncing via the existing idempotent path (full sweep + sha-dedup, S3 model) — such that the full connector test lane is green WITHOUT live GitHub credentials.

**Single observable metric:** `pnpm --filter @usetheo/rag-api test` exits 0 with new GitHub unit + sync + contract tests passing (hermetic: fake client / injected fetch), AND the GitHub PG isolation test passes with `THEORAG_PG_URI` (skips otherwise) — zero live GitHub env.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~262 | v4 M1 | ADD `githubDescriptor` (api-key axis, no OAuth endpoints). |
| `packages/api/src/server/connectors/github-connector.ts` | (NEW) | — | `createGithubConnector(config)` + `parseGithubConfig`/`serializeGithubConfig` + `GithubClient` port. |
| `packages/api/src/server/connectors/github-client.ts` | (NEW) | — | `createGithubClient({token, fetchImpl?})` — raw-fetch REST client (trees + contents). |
| `packages/api/src/worker.ts` | (dispatch) | v4 M1 | ADD `github` to `ConnectorBuilderSet` + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder. |
| `packages/api/src/server/handlers/connectors.ts` | (routes) | v4 M1 | ADD `POST /v1/connectors/github/connect`. |
| `packages/api/src/server/handlers/connectors.ts` (ConnectBody) | — | — | ADD `token`, `repos` fields to the connect body type. |
| `packages/api/src/server/connectors/connector-sync.test.ts` | (sync) | v4 M1 | ADD a GitHub branch. |
| `packages/api/tests/contract/connectors.contract.test.ts` | (contract) | v4 M1 | ADD GitHub connect cases. |
| `packages/api/tests/integration/github-connector-isolation-pg.integration.test.ts` | (NEW) | — | PG isolation + encryption-at-rest. |
| `CHANGELOG.md` | — | — | `### Added` entry (ROADMAP-v4 M2). |

### Current callers / dependents

- The `Connector` port + `syncConnection` + `resolveIngest` + vault — reused UNCHANGED (M0/M1 proved it).
- `NON_OAUTH_PROVIDERS` (`worker.ts`) — GitHub joins it (api-key, no token service — like S3/web).
- `fileToText` — converts downloaded file bytes to text.
- The `connections` table — provider-agnostic; NO migration.

### Domain glossary

- **config credential** — the encrypted JSON `{token, repos}` (S3-style config blob, not an OAuth credential).
- **api-key axis** — a static token; the sync skips the OAuth token service entirely (S3/web precedent).
- **full sweep** — no delta cursor; each run lists all files; the sha-dedup makes unchanged files cheap no-ops (S3 ADR-2).
- **external_id** — `owner/repo:path` — the stable per-file identity.

### Architecture boundaries affected

DIP preserved: the domain declares the descriptor; GitHub HTTP lives only in `github-client.ts`. Model-B isolation + Rule-8 secret handling (token encrypted, never echoed; rag:write; 503 fail-closed). The token is a static credential → NON_OAUTH_PROVIDERS (no refresher).

## Prior Art & Related Work

- **api-key axis template:** `packages/api/src/server/connectors/s3-connector.ts` + `s3-client.ts` (M15) — the config-JSON parse/serialize + full-sweep + sha-dedup + NON_OAUTH pattern.
- **Raw-fetch client template:** `packages/api/src/server/connectors/dropbox-client.ts` (M0) — the injectable-fetch REST client + typed error.
- **Descriptor prior art:** `.claude/knowledge-base/references/nango/packages/providers/providers.yaml` (GitHub REST base + auth).

## ADRs

### ADR-1 — GitHub is the api-key axis (static token), NOT OAuth-refresh

**Decision:** `github` uses `authMode:'api-key'`; the credential is an encrypted JSON `{token, repos}` (S3-style); GitHub joins `NON_OAUTH_PROVIDERS` (no token service).
**Rejected alternative — model GitHub as OAuth2-refresh (like Dropbox):** rejected — a GitHub PAT / installation token is a static credential that does not refresh; forcing it through the OAuth token service would add a no-op refresher. The S3 api-key pattern is the exact fit (proven M15).

### ADR-2 — Raw `fetch` client + full-sweep sha-dedup (NOT the `@octokit` SDK, NOT a delta cursor)

**Decision:** `github-client.ts` calls the GitHub REST API via stdlib `fetch` (injectable for tests); `discover` does a full sweep (Git Trees recursive) each run, relying on the M11 sha-dedup for idempotence (no per-repo delta cursor).
**Rejected alternatives:** (a) the `@octokit/rest` SDK — a heavy tree for ~3 REST calls (parsimony rung 2/4, Rule 9 thin-abstraction; injectable fetch gives hermetic tests — Dropbox precedent, zero new dep); (b) a commit-delta cursor — added complexity the sha-dedup already covers cheaply (S3 ADR-2 precedent). Deletion propagation (a file removed from a repo) is a documented follow-up, exactly like S3.

## Dependencies

**No new runtime or dev dependencies** (ADR-2). The client uses stdlib `fetch`; `fileToText` converts bytes.

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added | GitHub REST via stdlib fetch; `@octokit` is the rejected heavyweight alternative (ADR-2). |

## Dependency Graph

```
Phase 1 (adapter, TDD unit)     →  Phase 2 (wiring + contract)         →  Phase 3 (isolation + integration)
  T1.1 githubDescriptor ─┐
  T1.2 connector+client+config ┴─ hermetic  →  T2.1 worker dispatch  →  T3.1 PG isolation
                                                T2.2 connect route      T3.2 full-gate + CHANGELOG
                                                T2.3 sync-lifecycle
```
Phase 1 → Phase 2 → Phase 3.

## Phase 1 — GitHub adapter (descriptor + connector + client + config)

### T1.1 — `githubDescriptor` (api-key axis)

#### Why this step
The declarative descriptor for the api-key axis (no OAuth endpoints), mirroring `s3Descriptor` (`connector.ts`). Rationale: GitHub token is static (ADR-1).

#### Files to edit
- `packages/core/src/domain/connectors/connector.ts` — add `githubDescriptor`.
- `packages/core/src/domain/connectors/connector.test.ts` — RED assertion.

#### TDD
- RED `test_github_descriptor_declares_api_key_axis`: asserts `githubDescriptor.authMode === 'api-key'`, `authorizationUrl === ''`, `tokenUrl === ''`, `apiBaseUrl === 'https://api.github.com'`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_github_descriptor_declares_api_key_axis` asserts the four field values via `expect`.

#### DoD
- `pnpm --filter @usetheo/rag test connector` exits 0; typecheck + lint clean.

### T1.2 — `GithubClient` port + `createGithubConnector` + `createGithubClient` + config parse/serialize

#### Why this step
The adapter implements the `Connector` port over a `GithubClient` port (hermetic-testable); the client hides GitHub REST behind raw fetch (injectable). `discover` lists text/markdown blobs across configured repos (full sweep); `fetch` downloads a blob → `fileToText`. Config parse/serialize keep the credential-blob contract in one module (S3 DRY precedent). Rationale: mirror S3 (config/sweep) + Dropbox (raw fetch).

#### Files to edit
- `packages/api/src/server/connectors/github-connector.ts` (NEW) — `GithubClient` port (`listTextFiles(repo)`/`downloadText(repo,path,mime,name)`), `createGithubConnector(config)`, `parseGithubConfig`/`serializeGithubConfig`, `GithubApiError`.
- `packages/api/src/server/connectors/github-client.ts` (NEW) — `createGithubClient({token, fetchImpl?})` (default-branch → trees recursive → filter by ext; contents download).
- `packages/api/src/server/connectors/github-connector.test.ts` (NEW) — RED cases (fake client).
- `packages/api/src/server/connectors/github-client.test.ts` (NEW) — RED cases (injected fetch).

#### TDD
- RED `test_discover_lists_text_files_across_repos`: fake client `listTextFiles`→[{path:'README.md'}]; `discover()` yields SourceRef `externalId==='o/r:README.md'`, `mimeType==='text/markdown'`, `nextCursor===''`.
- RED `test_unsupported_extension_is_skipped`: a `.png` blob → skipped.
- RED `test_fetch_downloads_and_converts_to_text`: `fetch(ref)` returns the client's downloaded text.
- RED `test_parse_github_config_validates_token_and_repos`: `parseGithubConfig` accepts `{token, repos:["o/r"]}`, rejects missing token / empty repos with a typed error.
- RED `test_client_builds_trees_request_and_parses_blobs` (injected fetch): `createGithubClient` calls the trees endpoint with `Authorization: Bearer` + `User-Agent`; a 403 maps to a typed `GithubApiError` (status 403).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_discover_lists_text_files_across_repos` asserts the externalId/mimeType/cursor.
- `test_parse_github_config_validates_token_and_repos` asserts accept + typed reject.
- `test_client_builds_trees_request_and_parses_blobs` asserts the request headers and that a 403 throws `GithubApiError` (status 403).

#### DoD
- `pnpm --filter @usetheo/rag-api test github` exits 0; typecheck + lint clean.

## Phase 2 — Wiring (worker dispatch + connect route + sync lifecycle)

### T2.1 — Worker dispatch (builder + factory + NON_OAUTH)

#### Why this step
Register `github` so a connection builds a `GithubConnector` from the parsed config; GitHub joins `NON_OAUTH_PROVIDERS` (no token service). Rationale: mirror the S3 dispatch.

#### Files to edit
- `packages/api/src/worker.ts` — add `github` to `ConnectorBuilderSet` + factory branch + `NON_OAUTH_PROVIDERS` + `bootWorker` builder (parse config → client → connector).
- `packages/api/src/worker-boot.test.ts` — RED cases.

#### TDD
- RED `test_factory_builds_github_connector`: `buildConnectorFactory(builders)('github', '{"token":"t","repos":["o/r"]}').providerId === 'github'`.
- RED `test_github_is_non_oauth`: `buildTokenServiceFor({google})('github')` is `undefined`.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_factory_builds_github_connector` asserts `providerId === 'github'`.
- `test_github_is_non_oauth` asserts `undefined`.

#### DoD
- `pnpm --filter @usetheo/rag-api test worker` exits 0; typecheck + lint clean.

### T2.2 — `POST /v1/connectors/github/connect`

#### Why this step
Create a GitHub connection: validate `token` + `repos`, encrypt the config JSON, persist scoped to the workspace, return no token. Rationale: mirror the S3 connect route.

#### Files to edit
- `packages/api/src/server/handlers/connectors.ts` — add the GitHub connect route + `token`/`repos` on `ConnectBody`.
- `packages/api/tests/contract/connectors.contract.test.ts` — RED cases.

#### TDD
- RED `test_github_connect_requires_write_scope`: read-only key → 403.
- RED `test_github_connect_missing_token_is_422`: empty token → 422.
- RED `test_github_connect_persists_encrypted_and_returns_no_token`: 201, no token in body, ciphertext excludes plaintext token.
- RED `test_github_connect_fails_closed_without_vault_503`: no vault → 503.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- Vault unconfigured → 503 `connector_vault_unconfigured`.

#### Acceptance criteria
- The four RED cases assert 403 / 422 / (201 + no-token + ciphertext-excludes-plaintext) / 503.

#### DoD
- `pnpm --filter @usetheo/rag-api test connectors.contract` exits 0; typecheck + lint clean.

### T2.3 — GitHub sync lifecycle (fake client + real vault)

#### Why this step
Prove the end-to-end sync (decrypt config → build connector → discover → fetch → idempotent ingest → status active), incl. version bump on change. Rationale: mirror the S3/Dropbox sync cases.

#### Files to edit
- `packages/api/src/server/connectors/connector-sync.test.ts` — add a GitHub branch + cases.

#### TDD
- RED `test_github_sync_ingests_each_file_with_external_id`: 2 files → `ingested===2`, each external_id present, status `active`.
- RED `test_github_resync_unchanged_is_noop_changed_bumps_version`: re-sweep same file unchanged → no bump; changed → `bumped===1`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
- A single file that fails to download (`SourceUnavailableError`) → per-source skip, sweep continues.

#### Acceptance criteria
- The two RED cases assert `ingested===2`; `bumped===1` + version 2.

#### DoD
- `pnpm --filter @usetheo/rag-api test connector-sync` exits 0; typecheck + lint clean.

## Phase 3 — Isolation + Integration Validation

### T3.1 — GitHub PG isolation + encryption-at-rest

#### Why this step
Prove Model-B tenancy against real Postgres: a `github` connection is workspace-scoped, the token encrypted at rest. Rationale: mirror the S3/Dropbox isolation test; gated on `THEORAG_PG_URI`.

#### Files to edit
- `packages/api/tests/integration/github-connector-isolation-pg.integration.test.ts` (NEW).

#### TDD
- RED `test_github_connection_is_workspace_scoped`: a `github` connection for `default` readable by `default`, undefined for `ws_b`; the stored credentials column excludes the plaintext token. Skips without `THEORAG_PG_URI`.

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — the test reads a stable DB state; no external provider I/O)

#### Acceptance criteria
- `test_github_connection_is_workspace_scoped` asserts owner-read defined, cross-tenant-read undefined, plaintext token absent; skips cleanly without `THEORAG_PG_URI`.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration github` passes with `THEORAG_PG_URI`, skips without.

### T3.2 — Integration Validation (full gate chain)

#### Why this step
The connector is not done until the full chain is green + CHANGELOG records it.

#### Files to edit
- `CHANGELOG.md` — `### Added` entry (ROADMAP-v4 M2 GitHub).

#### TDD
- No new unit; aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` each exit 0.
- typecheck + lint (both packages) exit 0; `pnpm --filter @usetheo/rag-api test:integration` GitHub isolation passes with `THEORAG_PG_URI` (or skips).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.

#### DoD
- All gates green; CHANGELOG updated; `/review` = READY_TO_MERGE.

## Coverage Matrix

| Goal claim / element | Task(s) |
|---|---|
| GitHub descriptor (api-key axis) | T1.1 |
| Discover text/markdown files across repos | T1.2, T2.3 |
| Fetch file → text | T1.2 |
| Config JSON parse/serialize (token, repos) | T1.2 |
| Raw-fetch client, zero new dep | T1.2, ADR-2, Dependencies |
| NON_OAUTH dispatch (no token service) | T2.1, ADR-1 |
| Connect route (scope, no-token, encrypted, 503) | T2.2 |
| Idempotent sweep (no-op / version bump) | T2.3 |
| Model-B isolation + encryption at rest | T3.1 |
| 100% functional WITHOUT live creds | all tests hermetic; T3.2 |
| Full-chain green | T3.2 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| File DELETIONS in a repo not propagated (full-sweep, no set-diff) | MEDIUM | Documented follow-up exactly like S3 (ADR-2); the sha-dedup keeps unchanged files cheap; a full set-diff is a later slice. | plan |
| GitHub rate limits (403 with Retry-After) | MEDIUM | Typed `GithubApiError` carries the status; the sync leaves the cursor intact (full sweep restarts next run); a client test asserts 403 mapping. | plan |
| Large repos → large trees (memory) | LOW | The trees API is one recursive call per repo; text/markdown filter bounds the downloaded set; per-file fetch streams via fileToText. | plan |
| `owner/repo:path` external_id parsing (a path containing `:`) | MEDIUM | Split on the FIRST `:` only (repo has no colon; the remainder is the path); a unit test covers a path with a colon. | plan |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O = the GitHub REST API (via injected `fetch`) + Postgres (integration only). Scenarios:
- **Invalid/expired token (401/403)** → typed `GithubApiError`; the sync surfaces `error` status (no data loss; the token is static — re-connect fixes it) — T1.2.
- **GitHub 429/5xx** → typed `GithubApiError`; full sweep restarts next run (cursor intact) — T1.2.
- **A file vanished between list and download** → `SourceUnavailableError` per-source skip — T2.3.
- **Vault unconfigured** → connect route 503 — T2.2.

## Global Definition of Done

- All Phase 1–3 task DoD met.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` exit 0; typecheck + lint (both) exit 0.
- `pnpm --filter @usetheo/rag-api test:integration` GitHub isolation passes with `THEORAG_PG_URI` (skips without) — zero live GitHub env.
- File-size budget: each new file < 250 LoC.
- CHANGELOG `### Added` entry (ROADMAP-v4 M2).
- `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; `/review` = READY_TO_MERGE.
- No new dependency (ADR-2).
