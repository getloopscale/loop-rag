# Implementation Summary — connector-foundation (M12)

**Plan:** `.claude/knowledge-base/plans/connector-foundation-plan.md` (SHIPPABLE_WITH_CAVEATS 70)
**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md` (SHIPPABLE 98.8)
**Milestone:** M12 — Connector foundation + Google Drive (OAuth)
**Verdict:** READY_TO_MERGE (2026-07-03)

## What shipped

The platform direction's foundation — a pluggable connector that syncs external documents into a collection via the M11 idempotent re-ingest primitive.

1. **`connections` table + credential vault** (T1) — workspace-scoped `connections` (migration 0016); AES-256-GCM vault (`node:crypto`, no KMS) with tamper-detection (typed `CredentialDecryptError`), redaction, 32-byte-key fail-fast.
2. **Domain `Connector` port + OAuth service** (T2) — DIP port (`discover`/`fetch`/`providerId`) + a Google Drive descriptor (offline+consent); OAuth refresh-before-expiry (5-min margin) behind a `TokenRefresher` port; `google-auth-library`-backed refresher maps `invalid_grant` → typed `OAuthRevokedError`.
3. **`GoogleDriveConnector` adapter** (T3) — `googleapis` behind a `DriveClient` port; first sync `files.list`+`startPageToken`, incremental `changes.list(cursor)`, removed→delete, 429/5xx→typed `DriveApiError`.
4. **`resolveIngest` extraction + sync worker + routes** (T4) — the M11 precedence (sha256 no-op → idempotency replay → external_id bump → create + 23505 race recovery) lifted into a shared `resolveIngest` returning a typed `IngestOutcome` (the HTTP handler + the sync both call it, DRY). A pg-boss `CONNECTOR_SYNC` worker syncs a connection (discover → fetch → external_id → resolveIngest → advance cursor). Scope-gated `rag:write` connect + sync routes.
5. **Cross-tenant isolation** (T5) — connections + credentials + synced docs scoped by `workspace_id`; real-PG isolation test.

## Deps (Rule 9, CVE-clean)

`googleapis@173` + `google-auth-library@10` (official Google clients; hand-rolled OAuth/Drive rejected). `node:crypto` (vault) + `pg-boss` (schedule) reused. deps-audit PASS (0 CVE via OSV).

## Review findings resolved

1 BLOCKER + 3 HIGH + 5 MEDIUM from `/review` (4 agents + 2 re-review agents), all closed:

- **BLOCKER (M12-SEC-01):** the vault fell back to a predictable source-constant key when `CONNECTOR_VAULT_KEY` was unset, and the connect route mounted unconditionally → a mis-configured prod deploy would store real OAuth tokens under a public key. Fixed: `resolveCredentialVault` fails closed (undefined) in a pool-backed app with no key; the connect route returns 503 before any encryption; the fixed key is confined to in-memory dev/test; the worker only registers the sync when the env key is present. Proven end-to-end against real Postgres (503).
- **HIGH-1 (EC-1):** atomic `claimForSync` compare-and-set (status active/error → syncing) — a revoked/expired connection fails the CAS and is skipped (no re-attempt loop); also makes single-flight real (no TOCTOU).
- **HIGH-2 (EC-2):** streaming file-by-file proven (interleave-order test).
- **HIGH-3:** `rag:write` 403 negative test for both routes (CWE-441).
- **MEDIUM:** collection-ownership 404; worker wires `emitVersionCreated` (connector bumps emit `document.version_created`); enqueue-pillar test; dead `isRetryable` branch removed; real `invalid_grant` mapping test.

## Boundary decision (ADR D2)

The per-tenant credential vault + sync + cursor live in theo-rag (data plane, workspace-scoped); the OAuth app secret comes from env; the browser OAuth redirect fronting by the edge is deferred to M13. Grounded in Nango (control/runtime split) + Composio (SDK/backend split), adapted to theo-rag being one data-plane service.

## Test totals

core 580 + api 816 (+ real-PG integration 6) green; typecheck 0; 0 lint errors; M11 documents-reingest preserved after the extraction.

## Accepted follow-ups (LOW/INFO, post-merge)

- `vault.redact()` is defined + unit-tested but not yet wired to a production log path (no credential-object is logged today).
- No `connector.sync.failed` structured log on the error path (only `connector.sync.completed` on success).
- Split-brain: the sync route returns 202 even if the worker lacks the connector env (job enqueued, no consumer) — documented inline in worker.ts; a user-facing known-limitation note is a follow-up.
- `connector-sync.ts` returns the pre-claim status on a concurrent skip (cosmetic; skip behavior is correct).
- File-size budget: 4 pre-existing files (documents.ts/app.ts/worker.ts/schema.ts) remain > 500 lines (not M12-introduced; the extraction reduced documents.ts).
