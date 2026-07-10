# ROADMAP v4 — Connector catalogue continuation (table-stakes completion + demand-ordered SaaS tail)

> **Kind:** connector-catalogue V4 — a **continuation** of the proven M12–M18 framework, NOT a
> from-scratch inception. The `Connector` foundation (DIP port, credential vault, OAuth refresh
> service, sync worker + cursor, `resolveIngest` idempotent re-sync) shipped in M12 and generalized
> across four auth axes (OAuth-refresh, OAuth-no-refresh, API-key/IAM, no-auth). Every milestone here
> adds ONE source that **reuses** that framework — the only new code per connector is an adapter +
> provider descriptor + auth wiring. There is no new walking skeleton (that was M12).
>
> **Provenance:** demand priority is grounded in
> `.claude/knowledge-base/competitive/rag-connectors-demand-2026-07-03.md` (3 market segments, ~16
> players, the "table-stakes 7"). Framework pivot rationale:
> `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`.

## Vision

Close the remaining **table-stakes** connector gaps (Dropbox, Gmail — theo-rag has 5 of the 7 every
serious RAG platform ships), then work the **demand-ordered SaaS tail** (GitHub, Salesforce, Box,
Zendesk). This is a breadth play on a proven platform: maximize source coverage at near-zero framework
risk while keeping theo-rag's answer-quality lead (Self-RAG / CRAG / web-fallback) and edge-enforced
Model-B tenant isolation untouched.

## Scope

**In scope (V4):**
- Table-stakes completion: **Dropbox**, **Gmail**.
- Demand-ordered SaaS tail: **GitHub**, **Salesforce**, **Box**, **Zendesk**.
- Each: adapter + descriptor + auth wiring + incremental sync + tenant-isolation proof + failure
  scenarios + the established gate chain (test/typecheck/lint/code-quality/review).

**Out of scope (V4) — deliberately deferred:**
- Connector **hardening / real-time webhooks / health observability** — a separate frontier (offered
  but not chosen); catalogue breadth is this roadmap's axis.
- **Monetization / embedded-auth / whitelabel** — the product/revenue axis; separate roadmap.
- The long enterprise tail (ServiceNow, Box beyond files, Intercom, Linear, HubSpot) — beyond the top
  demand tier; add later milestones only on a demand signal.
- Any change to the M12 `Connector` port itself — if a V4 source needs a core edit, that is a
  design-review trigger, not silent scope creep (the framework must generalize).

## Constraints (inherited, non-negotiable)

- **DIP:** no concrete provider SDK in the domain layer. A domain `Connector` port; adapters per source.
- **Model-B tenancy:** a connector + its credentials + its synced documents are scoped by
  `workspace_id`; every milestone ships a cross-tenant isolation test.
- **Secrets:** OAuth tokens / API keys never logged, never returned; per the M12 boundary ADR.
- **Idempotent re-sync:** each source maps to a stable `external_id`; unchanged = no-op, changed =
  version bump (the M11 path). A cursor persists so re-sync pulls only deltas.
- **Reuse-proof per milestone:** a diff review shows the new code is an adapter + descriptor + wiring,
  not core/vault/sync edits.

## North-star metric

**Table-stakes coverage → 7/7, then demand-tier SaaS coverage.** Winning = a prospect's "do you
connect to X?" is "yes" for every source in the table-stakes 7 and the top SaaS tail, each with a
green incremental-sync + isolation e2e.

---

## M0 — [ ] Dropbox connector — complete the table-stakes 7 (file source #6)

**Objective:** Add **Dropbox** (OAuth2 + refresh) as a `Connector` adapter, reusing the M12 foundation
end-to-end. Completes a table-stakes file source alongside Drive (M12) / OneDrive (M14) / S3 (M15).
Highest-demand remaining file gap (5/5 across segments).

**Why first:** table-stakes completion beats SaaS tail (demand analysis: cloud RAG ships file sources
first). Dropbox reuses the exact OAuth2-refresh axis proven by Google Drive → near-zero framework risk;
its `/files/list_folder` + `/files/list_folder/continue` cursor mirrors Drive's `changes` page token.

**Definition of Done:**
- [ ] `DropboxConnector` adapter (infra) implementing the domain `Connector` port — `discover` (list_folder + continue cursor) / `fetch` (download → `fileToText`); no core/vault/sync edits.
- [ ] Dropbox provider descriptor (authorize/token URLs, scopes) + OAuth2 token exchange reusing the `TokenRefresher` port (Dropbox short-lived access + refresh — same axis as Google).
- [ ] Reuse proof (diff review: adapter + descriptor + wiring only).
- [ ] Incremental sync via the `list_folder/continue` cursor; `external_id` = Dropbox file id (unchanged=no-op / changed=version bump).
- [ ] Tenant-isolation test (workspace A's Dropbox connection cannot sync into B).
- [ ] Failure scenarios (`rules/testing.md § 4.1`): token expired/revoked → re-auth path; 429/5xx → backoff, no partial-corrupt sync; deleted file → tombstone/delete per plan.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never logged/returned; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M12 foundation (the framework); none within V4.
**milestone_id:** `M0`
**Top risks:** (1) framework leak (a core edit ⇒ design-review trigger); (2) Dropbox path-vs-id cursor semantics differ from Drive — a sync-correctness test pins it.

---

## M1 — [ ] Gmail connector — complete the table-stakes 7 (email knowledge, new sync shape)

**Objective:** Add **Gmail** (Google OAuth, reusing the Drive refresh axis) — the last table-stakes gap
and the first **email** source. New content + sync shape: messages/threads via the `history.list` +
`historyId` incremental cursor (message-based, not file-based).

**Why now:** completes table-stakes 7 (Gmail is 5/5 demand). Reuses the Google OAuth app family already
built for Drive → auth is near-free; the novelty is the message/thread content shape and the `historyId`
delta cursor (email is the highest-volume knowledge source in most orgs).

**Definition of Done:**
- [ ] `GmailConnector` adapter — `discover` (messages.list / threads, `historyId` cursor) / `fetch` (message → text: headers + body + attachments via `fileToText`); no core edits.
- [ ] Gmail scopes added to the Google descriptor (reuse the Google `TokenRefresher`); consent/scoping documented.
- [ ] Reuse proof; incremental sync via `historyId` (new-message delta); `external_id` = Gmail message id.
- [ ] Thread/message → text fidelity test (quoted replies, attachments, HTML→text via existing `fileToText`).
- [ ] Tenant isolation + failure scenarios (revoked grant → re-auth; 429 backoff; deleted/trashed message → tombstone).
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0 pattern; reuses the Google OAuth app from M12.
**milestone_id:** `M1`
**Top risks:** (1) message-vs-file sync shape is genuinely new (not a file `changes` cursor) — a `historyId` delta-correctness test; (2) email content fidelity (threads/quotes/attachments); (3) scope-consent friction (broad Gmail read scope) — documented, minimal-scope default.

---

## M2 — [ ] GitHub connector — dev-knowledge SaaS tail #1 (OAuth / PAT axis)

**Objective:** Add **GitHub** (OAuth2 or PAT) — repos, issues, PRs, wikis, markdown docs. Top SaaS-tail
dev-knowledge source (4/5). Introduces the **PAT sub-axis** (personal/installation token) alongside OAuth.

**Definition of Done:**
- [ ] `GitHubConnector` adapter — `discover` (repos + issues/PRs + docs) / `fetch` (content → text); handles both OAuth2 and PAT auth via the descriptor.
- [ ] Descriptor for GitHub OAuth2 **and** PAT (the `TokenRefresher` port tolerates a no-refresh PAT — like Notion's no-refresh, documented).
- [ ] Incremental sync (repo `updated_at` / issues `since` cursor); `external_id` per content unit (repo:path, issue:number).
- [ ] Reuse proof; tenant isolation; failure scenarios (rate-limit 403/429 with `Retry-After` → backoff; revoked token → re-auth; archived/deleted repo → tombstone).
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0/M1 pattern.
**milestone_id:** `M2`
**Top risks:** (1) content heterogeneity (code vs issues vs markdown) — per-content-type extraction; (2) GitHub rate limits (strict) — a backoff/`Retry-After` test; (3) PAT vs OAuth dual auth in one descriptor.

---

## M3 — [ ] Salesforce connector — CRM SaaS tail (OAuth2-refresh)

**Objective:** Add **Salesforce** (OAuth2 + refresh) — CRM records/knowledge articles. High B2B demand
(4/5); reuses the OAuth2-refresh axis.

**Definition of Done:**
- [ ] `SalesforceConnector` adapter — `discover` (SOQL over selected objects / Knowledge articles) / `fetch` (record → text); no core edits.
- [ ] Salesforce descriptor + OAuth2 refresh (reuse `TokenRefresher`); instance-URL handling documented.
- [ ] Incremental sync (`SystemModstamp` cursor); `external_id` = object:record-id; reuse proof.
- [ ] Tenant isolation + failure scenarios (session expiry → refresh; API limit → backoff; deleted record → tombstone).
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0 pattern.
**milestone_id:** `M3`
**Top risks:** (1) per-org instance URL + object-model config (which objects to sync) — a scoping decision in the plan; (2) SOQL cursor correctness; (3) API governor limits.

---

## M4 — [ ] Box connector — enterprise file source (OAuth2-refresh) — stretch

**Objective:** Add **Box** (OAuth2 + refresh) — enterprise file source, parallels Dropbox/Drive.
Demand-tier stretch; near-zero framework risk (same file-source shape + OAuth-refresh axis).

**Definition of Done:**
- [ ] `BoxConnector` adapter (`discover` via folder listing + `events`/`stream_position` cursor / `fetch` → `fileToText`); descriptor + OAuth refresh; reuse proof.
- [ ] Incremental sync via Box `events` stream position; `external_id` = Box file id; tenant isolation; failure scenarios.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (file-source pattern).
**milestone_id:** `M4`
**Top risks:** (1) Box `events` cursor semantics vs list-based; (2) enterprise-scoped app config.

---

## M5 — [ ] Zendesk connector — support-ticket knowledge (API-token axis) — stretch

**Objective:** Add **Zendesk** (API token / OAuth) — support tickets + help-center articles. Reuses the
**non-OAuth API-key axis** (proven by S3) for tickets; help-center articles are high-value RAG content.

**Definition of Done:**
- [ ] `ZendeskConnector` adapter (`discover` tickets + articles via incremental export cursor / `fetch` → text); descriptor supporting API-token auth (reuse the non-OAuth axis); reuse proof.
- [ ] Incremental sync via Zendesk incremental export (`start_time`/cursor); `external_id` = ticket/article id; tenant isolation; failure scenarios.
- [ ] Full gate chain green; `/review` = READY_TO_MERGE.

**Dependencies:** M0 pattern; S3's non-OAuth axis for API-token auth.
**milestone_id:** `M5`
**Top risks:** (1) incremental-export cursor + rate windows; (2) ticket-thread content shape (comments) → text fidelity.

---

## References (already cloned — no new SOTA clones needed)

| Peer | Path | Supports |
|---|---|---|
| Nango | `.claude/knowledge-base/references/nango/` | Multi-provider `providers.yaml` (OAuth/PAT/API-key auth shapes) — the canonical prior art for every V4 connector's auth descriptor + refresh semantics. Supports M0–M5. |
| R2R | `.claude/knowledge-base/references/r2r/` | Ingestion pipeline patterns (already used for PDF/file). Supports the `fetch → fileToText` path in M0/M1/M4. |
| LlamaIndex | `.claude/knowledge-base/references/llama-index/` | Reader/connector patterns (LlamaHub) for content-shape extraction (Gmail threads, GitHub issues). Supports M1/M2. |

## Notes on right-sizing (honesty)

- This is a **continuation roadmap**, not an inception. `/roadmap-init`'s inception guard (refuse if
  `ROADMAP.md` exists) correctly flagged that the platform is mature; this file is the versioned V4
  catalogue (like `ROADMAP-v2.md` / `ROADMAP-v3.md`), authored directly rather than via the full
  7-question inception interview (problem/users/constraints/north-star are already established).
- Milestones are demand-ordered: **M0–M1 (table-stakes: Dropbox, Gmail) are the priority**; **M2–M3
  (GitHub, Salesforce) are the top SaaS tail**; **M4–M5 (Box, Zendesk) are stretch** — cut or reorder
  freely on a demand signal. Per-connector novelty is low (the framework is proven); the value is
  prioritization + each source's specific auth/content/sync shape called out above.
