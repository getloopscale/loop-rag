# Discovery Plan: Connector Foundation + Google Drive (OAuth) — how mature systems structure integrations

**Slug:** `connector-foundation`
**Owner:** M12 CYCLE
**Created:** 2026-07-03
**Milestone:** M12 — Connector foundation + Google Drive (OAuth)

## Context

M12 opens the **platform** direction (native data-source connectors) chosen after the Ragie
analysis ([[project-connectors-platform-pivot]]). Before writing any code we must understand how
the field's most mature OSS integration runtimes structure connectors, OAuth, credential vaulting,
and incremental sync — and, critically, **where the boundary sits** (control plane holding
OAuth/credentials/scheduling vs the runtime that executes syncs). The `/goal` mandate names three
references: **Nango** (the most mature OSS integration runtime), **Composio** (OSS SDK, closed
platform), **Superglue** (AI-native, less mature). A 2026-07-03 structural map of all three is the
input to this plan. The blueprint MUST fix the theo-rag **data-plane-vs-edge boundary** via an ADR
before `/to-plan`.

## Objective

Produce a blueprint that (a) locks the `Connector` port shape theo-rag will adopt, (b) fixes where
OAuth + credential vaulting + scheduling live (theo-rag data plane vs theo-cloud/edge) with an ADR
citing ≥ 2 independent references, (c) specifies the incremental-sync mechanism (cursor + schedule)
reusing M11's `external_id` idempotent re-ingest, and (d) names the Google Drive adapter surface
(OAuth scopes, `files.list`/export, `changes` incremental sync). Success = every research question
answered with a verified `.claude/knowledge-base/references/**` citation.

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

- **nango** — `packages/{types,providers,server,shared,kms,keystore,scheduler,orchestrator,runner,jobs}/`
- **composio** — `ts/packages/core/src/{models,types}/`
- **superglue** — `packages/{shared,core}/` (`types.ts`, `core/utils/oauth-token-refresh.ts`, `core/systems/`)
- **theo-rag (self)** — the M11 ingest surface (`packages/api/src/server/handlers/documents.ts` external_id re-ingest) as the sync ingest target.

### Out-of-Scope (explicit)

- Nango UI (`packages/webapp`), docs, marketing.
- Composio Python SDK (`python/`) — the TS `core` SDK is the reference (theo-rag is TS).
- Superglue web UI beyond the agent-prompt distinctive-angle file.
- Building any connector code (that is `/to-plan` → `/implement`). This plan only investigates.
- Connectors beyond Google Drive (Notion/Slack/S3 are M13+).

## ADRs

### D1 — Time budget + stop conditions

Nango 4h (deepest — the only full OSS runtime), Composio 1.5h, Superglue 1h. Per-question stop: once a verified path answers the question, stop (do not spelunk the whole monorepo). On budget exhaustion, mark remaining questions BLOCKED with reason and advance. **Alternative rejected:** unbounded exploration of all three monorepos — rejected (Nango alone is 40+ packages; the question budget + per-project cap keep the blueprint focused).

### D2 — Reference roles: Nango primary, Composio corroborates the boundary, Superglue the lighter angle

Nango is the primary reference (full OSS control plane + data plane). Composio's OSS SDK is a thin client whose backend-only credential storage is itself the strongest boundary evidence. Superglue (YC W25, early) supplies the minimal token-refresh-without-KMS angle. **Alternative rejected:** treating all three as equal-weight — rejected (Composio's runtime is closed, Superglue is pre-enterprise; weighting by maturity avoids over-fitting to an immature pattern).

### D3 — The boundary question (Q7) is the keystone; single-source boundary claims are blocked

Every other finding feeds Q7 (where OAuth/credentials/scheduling live vs where syncs run). Q7 MUST cite BOTH a Nango control/runtime-split path AND a Composio SDK/backend path before it is `done`. If the references cannot answer it, escalate to the human before `/discover-execute` emits a boundary ADR. **Alternative rejected:** deriving the boundary from theo-rag's own architecture alone — rejected (the whole point of the mandate is to learn from how mature systems split it).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — grep/map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How do Nango / Composio **deterministically test** OAuth token refresh + a sync run (mocked token endpoint, fixture provider, fake clock)? | tests | `.claude/knowledge-base/references/nango/packages/shared/lib/clients/oauth2.client.ts`, `.claude/knowledge-base/references/composio/ts/packages/core/src/models/ConnectedAccounts.ts` | `grep -rn 'test\|mock\|nock\|clock' references/nango/packages/shared/lib/clients/ ; find references/composio/ts/packages/core -name '*.test.ts'` | Read the nearest `*.test.ts` around oauth2.client + a ConnectedAccounts test: capture the mock-token-URL + injected-clock + fixture-credentials seams | Test-seam list (mock token URL, injected clock, fixture creds) theo-rag mirrors for a hermetic OAuth + sync test |
| Q2 | What libraries do the three use for **OAuth, encryption, scheduling, and the Google API**, and which should theo-rag reuse vs build (Rule 9)? | deps | `.claude/knowledge-base/references/nango/packages/server/lib/controllers/oauth.controller.ts`, `.claude/knowledge-base/references/nango/packages/kms/lib/envelope.ts`, `.claude/knowledge-base/references/nango/packages/scheduler/lib/models/schedules.ts` | `grep -n 'simple-oauth2\|import' references/nango/packages/server/lib/controllers/oauth.controller.ts ; grep -n 'aws-crypto\|KmsKeyring' references/nango/packages/kms/lib/envelope.ts` | Read `oauth.controller.ts:5` (`simple-oauth2`), `kms/envelope.ts:1-28` (AWS Encryption SDK), `scheduler/schedules.ts:1-54` | Dependency table (OAuth client, crypto, scheduler, `googleapis`/`google-auth-library`) + a Rule-9 keep/build verdict for theo-rag's TS/pnpm/pg-boss/drizzle stack |
| Q3 | What is Superglue's **lighter** token-refresh + credential model (no KMS), and is it a viable minimal v1 alternative to Nango's AES-GCM+KMS vaulting? | deps | `.claude/knowledge-base/references/superglue/packages/core/utils/oauth-token-refresh.ts`, `.claude/knowledge-base/references/superglue/packages/shared/types.ts` | `grep -n 'isTokenExpired\|refreshOAuthToken\|credentials' references/superglue/packages/core/utils/oauth-token-refresh.ts` | Read `oauth-token-refresh.ts:19,30` + `types.ts:401` (`System.credentials`) | Minimal-viable credential/refresh shape + the security trade-off vs Nango's KMS |
| Q4 | What is the **declarative provider catalog** format + the **Google Drive incremental-sync** primitives theo-rag's Connector config + Drive adapter need? | tools | `.claude/knowledge-base/references/nango/packages/providers/providers.yaml`, `.claude/knowledge-base/references/nango/packages/types/lib/providers/provider.ts` | `grep -n '^google:\|^google-drive:\|access_type\|prompt: consent' references/nango/packages/providers/providers.yaml` | Read `providers.yaml:8860` (google) + `:9027` (google-drive) + `provider.ts:47-80` (`BaseProvider`) | Provider-config fields (auth_mode, authorization_url, token_url, `access_type=offline`+`prompt=consent`, scopes, base_url) + the Drive `changes` API + `startPageToken` cursor mechanics |
| Q5 | What **`Connector`/provider abstraction** (port shape) should theo-rag adopt — declarative catalog vs code, and the `discover`/`fetch`/`cursor` surface? | techniques | `.claude/knowledge-base/references/nango/packages/types/lib/integration/api.ts`, `.claude/knowledge-base/references/nango/packages/types/lib/providers/provider.ts`, `.claude/knowledge-base/references/composio/ts/packages/core/src/models/Toolkits.ts`, `.claude/knowledge-base/references/superglue/packages/shared/types.ts` | `grep -n 'ApiPublicIntegration\|BaseProvider\|class Toolkits\|interface System' <the four paths>` | Read `integration/api.ts:9`, `provider.ts:47`, `Toolkits.ts:31`, `superglue/types.ts:401` | A recommended domain `Connector` interface (DIP) — declarative provider config + a code adapter per source, no provider SDK in the domain layer |
| Q6 | How is **OAuth2 authorize + refresh + credential vaulting** done (encrypt-at-rest, never-log, refresh-before-expiry, status model)? | techniques | `.claude/knowledge-base/references/nango/packages/shared/lib/clients/oauth2.client.ts`, `.claude/knowledge-base/references/nango/packages/types/lib/connection/db.ts`, `.claude/knowledge-base/references/nango/packages/server/lib/controllers/oauth.controller.ts`, `.claude/knowledge-base/references/composio/ts/packages/core/src/models/AuthScheme.ts` | `grep -n 'getFreshOAuth2Credentials\|encrypted_credentials\|redactHeaders\|OAUTH2' <the four paths>` | Read `oauth2.client.ts:84` (refresh), `connection/db.ts:19` (encrypted_credentials + iv + tag), `oauth.controller.ts:32` (redactHeaders), `AuthScheme.ts:17` | OAuth-refresh + at-rest-encryption + secret-redaction pattern + connection status model (ACTIVE/EXPIRED/REVOKED) theo-rag adopts |
| Q7 | **KEYSTONE:** Where is the **control-plane vs data-plane boundary** — what holds OAuth/credentials/scheduling vs what runs syncs — and what does it imply for theo-rag (data plane) vs theo-cloud/edge (control plane)? | techniques | `.claude/knowledge-base/references/nango/packages/server/lib/server.ts`, `.claude/knowledge-base/references/nango/packages/runner/lib/server.ts`, `.claude/knowledge-base/references/nango/packages/jobs/lib/processor/processor.ts`, `.claude/knowledge-base/references/composio/ts/packages/core/src/models/ConnectedAccounts.ts`, `.claude/knowledge-base/references/nango/packages/shared/lib/services/sync/sync.service.ts` | `grep -n 'oauth\|cron\|credentials' references/nango/packages/server/lib/server.ts ; grep -n 'start\|execute' references/nango/packages/runner/lib/server.ts ; grep -n 'setLastSyncDate' references/nango/packages/shared/lib/services/sync/sync.service.ts` | Read `server.ts:1` (control plane: OAuth/config/creds/crons) vs `runner/server.ts:20` + `jobs/processor.ts:1` (data plane: runs syncs); `ConnectedAccounts.ts:71` (SDK/backend split); `sync.service.ts:125` (`setLastSyncDate` cursor) | An ADR-ready boundary recommendation for theo-rag — which side owns OAuth/credential-vaulting/scheduling — reusing M11 `external_id` re-ingest as the sync ingest primitive |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2, Q3 | Covered |
| Tools | Q4 | Covered |
| Techniques | Q5, Q6, Q7 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `references/{project}/{path}` in the row exists | Mark Qx BLOCKED "path not found", continue |
| Q7 keystone | Q7 cites BOTH a Nango control/runtime path AND a Composio SDK/backend path | Mark Q7 BLOCKED "single-source boundary claim", re-iterate |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Per-project time budget | nango ≤ 4h, composio ≤ 1.5h, superglue ≤ 1h | On exhaustion, mark remaining BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners populated + boundary ADR present with a rejected alternative | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 7 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR synthesizes decisions (the `Connector` port; the data-plane-vs-edge boundary; the incremental-sync mechanism)
- [ ] The boundary ADR is present with ≥ 1 rejected alternative
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md`

## Global Definition of Done

- `/discover-plan-confidence` ≥ SHIPPABLE_WITH_CAVEATS on this plan (no fabricated citation, corners non-empty, ≤ 15 questions).
- `/discover-execute` produces `connector-foundation-blueprint.md`; `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS.

## Related

- Competitive source: `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`
- Strategic pivot: [[project-connectors-platform-pivot]]
- M11 (the re-sync primitive): `.claude/knowledge-base/plans/ingest-robustness-plan.md`
- Rules: `.claude/rules/architecture.md` (DIP boundary), `.claude/rules/parsimony-ladder.md` (reuse `googleapis`/`simple-oauth2`, don't rebuild OAuth), `.claude/rules/error-handling.md` (typed OAuth errors), `.claude/rules/testing.md` (hermetic OAuth test)
