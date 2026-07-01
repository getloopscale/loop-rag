# ROADMAP — looprag → LoopScale platform edge (Level 2, Model B per-tenant)

> **v1.1** (2026-07-01) — absorbs the multi-agent `/review` (pattern-fidelity, security/invariants,
> sequencing, DoD/cross-repo). Key fixes: E1 now enumerates ALL 12 data routes incl. the
> previously-omitted webhooks/answers-stream/documents-content (BLOCKER); minted-key role pinned to
> `member` + role×scope axes reconciled (HIGH); E3 promoted to a dependency of E5/E8 (HIGH); E6/E7
> depend on E1 (HIGH); cross-repo milestones reframed as sibling-native, tracked here as external
> deps (HIGH); E6 corrected to the MCP-gateway path; E8 corrected to a hermetic container + a
> per-verb e2e case + a pinned build ref; edge priority/port/trustForwardHeader pinned. See per-
> milestone notes.
>
> **v1.0** — Second roadmap for looprag. The first (`ROADMAP.md`) delivered RAG answer quality
> (M0–M9, complete). This one delivers **platform integration**: graduating looprag into a
> tenant-isolated data-plane capability behind the LoopScale unified edge, exactly like `loopmem`
> (the reference implementation).

Milestones are prefixed **`E`** (Edge) — NOT `M` — so the two looprag roadmaps never collide on
`milestone_id`. **Flip note (review HIGH):** `flip_milestone_checkbox.py` currently rejects an
`E`-prefix + only matches `###` headers (a pre-existing latent bug — the quality `ROADMAP.md`
`## M<N>` headers were also flipped by **manual Edit**, not the script). So `E`-milestone
checkboxes are flipped by **literal Edit** on release (same as M8/M9 were), OR the tooling is
patched first (id-regex `^[EM]\d+$`, header-regex `#{2,3}`, thread `--roadmap
ROADMAP-edge-integration.md` through release SKILL Step 7.5). Until patched, drive the flip
manually.

## Vision

Any LoopScale customer can call looprag's `retrieve`/`ask` (and drive it via the platform MCP) through
the **same unified edge** as loopmem — with a single `loopscale_live_*` key, per-tenant isolation
enforced end-to-end, and **zero trust of the request body for identity**. looprag stays a bounded,
measurable RAG primitive; the edge + a Model-B broker in loop-console transparently swap the customer
key for a per-tenant `rag_live_*` key, and looprag enforces scope per verb.

## North-star metric

A hermetic ForwardAuth e2e (`make e2e-edge`) is **green**: through the real Traefik edge, tenant B
writes a document, tenant A **cannot** read it, tenant B **can**, a minted `rag:read` key gets
**403 on a write verb**, and a no-credential request is denied **at the edge** (401). Until that job
passes, the integration is not done.

## Repo ownership (review HIGH — cross-repo execution model)

This roadmap is **authored + tracked in looprag** because looprag is the capability being
integrated. But each sibling repo has its **own** `.claude` methodology + git + `cycle-release`
(single-repo). So milestones are labelled by their **native repo** — the repo whose methodology
actually drives them:

| Native repo | Milestones | How driven |
|---|---|---|
| **looprag** (here) | E0, E1, E2, E3, E10 | `/auto-plan E<N>` in this repo; full cycle here |
| **loop-console** | E4, E6, E7, E8 | loop-console's own `.claude` cycle; tracked HERE as an external dep (the themory integration was likewise built inside loop-console, not driven from loopmem) |
| **loopscale-workspace** | E5, E9 | loopscale-workspace's own `.claude` cycle; tracked HERE as an external dep |

looprag's roadmap **tracks** the sibling milestones (checkbox + dep) but does not claim to run
their release cycle. A sibling milestone's DoD names the **sibling's** green command + review token.

## The contract (source of truth — do not re-derive)

- Pattern + 9-step checklist: `loopscale-data/README.md § 5`.
- Edge-wiring guide: `loop-console/loopscale-workspace/docs/adding-a-microservice.md` (Level 1 → Level 2).
- Reference to COPY: `loopmem/packages/api/src/server/auth/**` + `app.ts`; broker at
  `loop-console/loop-console/internal/themory/{broker,admin_client}.go`; ForwardAuth at
  `loop-console/loop-console/internal/routes/forward_auth.go`; MCP at
  `loop-console/loop-console/internal/routes/mcp_resolve.go`; edge at
  `loop-console/loopscale-workspace/dev/traefik/dynamic.yml` + `dev/memory-up.sh`; hermetic e2e at
  `loop-console/loop-console/tests/e2e/edge_forward_auth_e2e_test.go`.

The **6 inviolable invariants** (`loopscale-data/CLAUDE.md`) are the review checklist for every milestone.

## Current state (gap, 2026-07-01)

looprag satisfies **invariant 2** (workspace_id tenancy, from `ROADMAP.md` M4) and a **baseline of
invariant 5** (fail-closed `bearerAuth` → 401). Missing: a **scopes model** (invariant 3 partial —
`Principal` is `{workspaceId, userId, role}` with no `scopes`, `auth-verifier.ts:40-44`), **per-verb
enforcement** (invariant 4 — data routes ungated post-auth; **webhooks currently have zero authz**),
the **admin mint surface** the broker calls, the **loop-console Model-B broker + edge wiring**, and
the **hermetic proof** (invariant 6). Model B means looprag does NOT trust `X-Remote-*` headers —
the edge injects a minted `Authorization` and looprag resolves it like any bearer key.

## Sequencing rationale

looprag foundation (scopes → per-verb → mint) unblocks the loop-console broker, which unblocks the
edge wiring, which (with per-verb + fail-closed) unblocks the hermetic proof. **Critical path (review
LOW-corrected):** `E0 → E2 → E4 → E5 → E8 → {E9 → E10}` (E1 and E3 run **in parallel** with the
E2→E4→E5 chain and rejoin at E8; E6/E7 are off-path children of E4). A capability is **NOT done**
until E1 (CWE-441 data half) + E2/E4 (mint) + E8 (proof, incl. the per-verb case) exist — shipping
the edge without per-verb + proof is the `loopmem #77` gap; do not repeat it.

---

## E0 — [ ] Scopes foundation (`Principal.scopes` + `rag:` scope hierarchy) [looprag]

**Objective:** Add a `scopes` column (JSONB `string[]`) to `api_keys`; add `scopes: string[]` to
`Principal`; resolve scopes in the api-key verifier; define `scope-hierarchy.ts` with
`SCOPE_IMPLIES = { 'rag:platform-admin': ['rag:admin'] }` (platform-admin implies ONLY admin — never
a data scope) + `scopeSatisfies(granted, required)`. Closes invariant 3. Mirrors
`loopmem/packages/api/src/server/auth/scope-hierarchy.ts:17,26`.

**Definition of Done:**
- [ ] `api_keys.scopes` column (JSONB `string[]`, non-destructive: nullable → backfill → nullable-tolerant read).
- [ ] `Principal.scopes: string[]` populated by the api-key verifier from the resolved key.
- [ ] `scope-hierarchy.ts`: `scopeSatisfies` + `SCOPE_IMPLIES` (`rag:platform-admin ⊇ rag:admin` ONLY). Unit test: `rag:platform-admin` does NOT satisfy `rag:read|write|delete`.
- [ ] **Backfill const named + asserted (review LOW):** legacy/absent-scope keys backfill to exactly `RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete']` — which **excludes `rag:admin` + `rag:platform-admin`** (so a legacy key gains NO minting/admin power once E2 scope-gates `/v1/admin/keys`). A test asserts the const excludes admin scopes.
- [ ] Legacy env-key path (`LOOPKNOWLEDGE_API_KEY`) resolves to `RAG_DATA_SCOPES` (backward-compatible single-tenant dev).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** none. **milestone_id:** `E0`
**New risks:** (1) Backfill leaving keys scope-less → 403 everywhere — mitigated by the named `RAG_DATA_SCOPES` backfill + nullable-tolerant reader. (2) Backfill over-granting `rag:admin` — mitigated by the exclusion assertion above.

---

## E1 — [ ] Per-verb scope enforcement on EVERY data route (CWE-441 data half) [looprag]

**Objective:** Mount `requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on **every** data
route, and prove completeness with a router-enumerating test. This is the non-negotiable data-plane
half of CWE-441. Mirrors `loopmem` `middleware.ts:80-97` + per-route mount in `app.ts`.

**The complete data-route inventory (review BLOCKER — all 12 registrations in `app.ts`, not 7):**
- `registerCollectionsRoutes` — GET→`rag:read`, POST/PATCH→`rag:write`, DELETE→`rag:delete`
- `registerDocumentsRoutes` — GET→`rag:read`, POST→`rag:write`, DELETE→`rag:delete`
- `registerDocumentsContentRoutes` — GET `/content|/summary`→`rag:read`, **PUT `/file`→`rag:write`** (a write — was omitted in v1.0)
- `registerRetrievalsRoutes` — POST `/v1/retrievals`→`rag:read` (read-like)
- `registerAnswersRoutes` — POST `/v1/answers`→`rag:read`
- `registerAnswersStreamRoute` — POST `/v1/answers/stream`→`rag:read` (distinct registration — was omitted)
- `registerChunksRoutes` — GET→`rag:read`
- `registerElementsRoutes` — GET→`rag:read`
- `registerWebhookRoutes` — **POST/GET/PATCH/DELETE `/v1/webhook_endpoints`, GET `/v1/webhook_deliveries`** — **currently ZERO authz** (bearerAuth only); an SSRF/exfil surface (webhook URLs). Gate per verb (`rag:read`/`rag:write`/`rag:delete`) — this closes a real open hole (was omitted).
- Role-gated admin surfaces (`registerMembersRoutes`, `registerApiKeysRoutes`, `registerAnalyticsRoutes`) — see the guard-composition rule below.

**Guard composition (review MEDIUM/HIGH — role×scope axes):** the admin surfaces `/v1/members`,
`/v1/api_keys`, `/v1/analytics` stay `requireRole('admin')` and are **NOT downgraded** to a data
scope. Analytics stays admin-only (do NOT make it `rag:read`-readable). A minted per-tenant data key
(role `member`, see E2) MUST NOT satisfy `requireRole('admin')` — asserted in the matrix test.

**Definition of Done:**
- [ ] `requireScopeOnPrincipal(required)` middleware (403 `INSUFFICIENT_SCOPE {required, actual}`).
- [ ] EVERY data route in the 12-registration inventory above gated per verb; webhooks gated (closes the current open hole).
- [ ] **Completeness DoD (review BLOCKER):** a test enumerates the live Hono router (`app.routes`) and FAILS if any mounted `/v1/*` path lacks either a `requireScopeOnPrincipal` guard OR an explicit role-gate allowlist entry (members/api_keys/analytics). This is a DoD checkbox, not a risk note.
- [ ] Scope×verb matrix test: `rag:read` key → 403 on write/delete; `rag:write` → 200 write / 403 delete; `rag:platform-admin` → 403 on ALL data verbs; a `member`-role data key → 403 on every `requireRole('admin')` surface.
- [ ] Never blanket-deny — a `rag:read` key still reads.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0. **milestone_id:** `E1`
**New risks:** (1) A new route added later ungated → the enumerating completeness test fails the build. (2) Analytics silently downgraded → prevented by the "no downgrade" composition rule + the member-key-403-on-admin test.

---

## E2 — [ ] Admin mint surface (`POST /v1/admin/keys`) with role pinned to `member` [looprag]

**Objective:** The per-tenant key-mint endpoint the loop-console broker calls: `POST /v1/admin/keys`
(gated `rag:admin`) minting a `rag_live_*` bound to `{workspace_id, scopes}` **and pinned to role
`member`**, plus rotate/revoke + a single-use bootstrap-token path for the first `rag:platform-admin`
key. Anti-escalation: a caller may NOT mint `rag:platform-admin` unless it holds it. Mirrors
`loopmem` `/v1/admin/keys` + `admin-keys-platform.test.ts`.

**Definition of Done:**
- [ ] `POST /v1/admin/keys` (auth `rag:admin`) → mints `rag_live_*` for `{workspace_id, scopes}`; returns once (hash stored).
- [ ] **Minted key role = `member` (review HIGH):** the minted key's `user_id`/membership resolves to role `member` (no `workspace_users` admin row) so it can NEVER satisfy `requireRole('admin')` (no in-tenant escalation to member-management or further key-minting). Test asserts a minted data key → 403 on `/v1/api_keys` + `/v1/members`.
- [ ] Anti-escalation: minting `rag:platform-admin` requires the caller to hold it (else 403). Test: a `rag:admin` (non-platform) key CANNOT mint `rag:platform-admin`.
- [ ] `POST /v1/admin/keys/:id/rotate` + `/revoke`; `GET /v1/admin/keys` (tenant-scoped).
- [ ] Bootstrap-token path (`LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN`) mints the first platform-admin key, single-use/documented rotation.
- [ ] Contract test: platform-admin mints a per-tenant `rag:read,write,delete` key bound to workspace X → resolves to `Principal{workspaceId: X, role: member, scopes:[…]}`; cross-tenant mint isolation.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0. **milestone_id:** `E2`
**New risks:** (1) Minted key inheriting an admin membership → escalation — mitigated by the role=`member` pin + the 403-on-admin-surface test. (2) Bootstrap token left enabled — single-use + documented rotation + review check.

---

## E3 — [ ] Fail-closed multi-tenant mode (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`) — add + prove [looprag]

**Objective:** **Add** (net-new — the env var does not exist yet, review LOW) the fail-closed
multi-tenant mode and **prove** it: with `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true`, a missing/unresolvable/
revoked credential → `401` (never a privileged default Principal), and an auth-backend outage → `503`
(never a silent fallthrough). Mirrors `loopmem` `parseRequireCredentialEnv` + `middleware.ts:116,125,154` + `middleware-fail-closed.test.ts`.

**Definition of Done:**
- [ ] `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` (truthy = `true`/`1` only) → missing credential = 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer`.
- [ ] Auth-backend (pg) unavailable during `resolvePrincipal` → 503 `SERVICE_UNAVAILABLE`, never a default Principal.
- [ ] The dev default-Principal path is UNREACHABLE when `REQUIRE_CREDENTIAL=true` (asserted, not assumed).
- [ ] Fail-closed test matrix: no-verifier+require → 401; verify-only verifier+require → 401; env parsing (`true`/`1` only).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0. **milestone_id:** `E3`
**New risks:** (1) A path collapsing to the dev default under `REQUIRE_CREDENTIAL` — mitigated by an explicit 401-not-default test on every unresolvable path.

---

## E4 — [ ] Model-B broker + ForwardAuth wiring [loop-console — native]

**Objective (native repo: loop-console):** Add `internal/rag/{admin_client,broker}.go` (copy of
`internal/themory/*`): an `AdminClient` holding `rag:platform-admin` that mints per-tenant keys via
looprag's `POST /v1/admin/keys` (E2), and a `Broker` (LRU + singleflight + fail-closed, no master
fallback), minting the **consumer's own scopes** (`intersect(want, allowed)`, never a superset).
Config `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY`. Wire `NewForwardAuthHandler(resolve, ragBroker,
AccountOwnsTenant, "rag:read", logger)` (the real **5-arg** signature, `forward_auth.go:64` — the
adding-a-microservice.md doc shows a stale 4-arg form; follow the code) at a DISTINCT path
`/internal/authz/forward-rag`.

**Definition of Done:**
- [ ] `internal/rag/admin_client.go` (`MintKey(ctx, workspaceID, name, scopes)` → `POST /v1/admin/keys`); platform key never on the data path (structural AdminClient/Client split, NIST AC-5/6).
- [ ] `internal/rag/broker.go` (`KeyForTenantScoped` with LRU + singleflight + fail-closed; scopes = `intersect(want, allowed)`).
- [ ] `internal/config/config.go`: `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY` (validate: base-url set ⇒ admin-key required in prod).
- [ ] `cmd/main.go`: construct broker + register `NewForwardAuthHandler` at `/internal/authz/forward-rag`; **refuse to start on broker construction error — with a boot-failure test asserting exit-on-`brErr` (review LOW)**.
- [ ] Go tests: `go test ./...` + `go vet` green — mint least-privilege (read-key → `[rag:read]` only), singleflight coalescing, fail-closed on mint error, minted-key ≠ platform-key, refuse-to-start on broker error.
- [ ] loop-console CHANGELOG; loop-console `/review` = READY_TO_MERGE.

**Dependencies:** E2 (looprag mint endpoint deployed). **milestone_id:** `E4`
**New risks:** (1) Platform-admin key on the data path — mitigated by the structural split + minted≠platform test. (2) Scope superset mint — mitigated by `intersect` + least-privilege test.

---

## E5 — [ ] Edge wiring (Level 1 → 2) [loopscale-workspace — native]

**Objective (native repo: loopscale-workspace):** In `dev/traefik/dynamic.yml`: `rag-edge` router (rule
`/v1/rag`, **priority 92 — non-colliding: memory=100, mcp-gateway=95, promptly=90, bff=10**, review
MEDIUM) with TWO middlewares — `forward-auth-rag` (forwardAuth → `http://loop-console:13002/internal/authz/forward-rag`,
`authResponseHeaders: ["Authorization"]`, **`trustForwardHeader: false`** review LOW) + `rag-rewrite`
(`/v1/rag/(.*)` → `/v1/$1`) — and a `looprag-host` service (→ **`host.docker.internal:18082`**, a
pinned non-colliding port: memory=18081, promptly=18083, review LOW). Add `RAG_BASE_URL` +
`RAG_PLATFORM_ADMIN_KEY` to the loop-console service env in `compose.yaml`. Add `dev/rag-up.sh` (copy
of `dev/memory-up.sh`) + the `check-compose.sh` drift-guard.

**Definition of Done:**
- [ ] `dynamic.yml`: `rag-edge` (priority 92) + `forward-auth-rag` (`trustForwardHeader: false`) + `rag-rewrite` + `looprag-host` (`host.docker.internal:18082`).
- [ ] `compose.yaml`: loop-console service gets `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY`.
- [ ] `dev/rag-up.sh`: mints/exports `RAG_PLATFORM_ADMIN_KEY` against looprag's bootstrap token; recreates traefik (single-file bind-mount + `watch:true` misses inode changes — documented).
- [ ] `dev/check-compose.sh`: drift-guard asserting `rag-edge` + `forward-auth-rag` + `host.docker.internal:18082`.
- [ ] Manual smoke: no key → 401 at edge; `loopscale_live_*` → 200 with a minted key differing from the client key.
- [ ] loopscale-workspace CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E4, **E3** (harden the service before exposing it — review HIGH: looprag is directly reachable at `host.docker.internal:18082`, so fail-closed must be live before the edge goes up). **milestone_id:** `E5`
**New risks:** (1) Traefik missing the middleware (inode caveat) — documented recreate step. (2) Wrong forward-auth path → open route — drift-guard + E8 proof.

---

## E6 — [ ] MCP proxy end-to-end via the MCP gateway [loop-console — native]

**Objective (native repo: loop-console):** Expose looprag's MCP tools (`looprag-mcp`, ROADMAP.md
M6) per-tenant. **Correction (review MEDIUM): MCP is NOT fronted by the REST forward-auth edge —
it goes through the separate LoopScale MCP Gateway (`loopmcp`) at `/mcp/*`, which calls
`/internal/authz/mcp-resolve` (`mcp_resolve.go:22`).** So E6 delivers THREE things: (a) the loop-console
`MCPCapabilityBinding["rag"]` (`Minter: ragBroker`, `RequiredScope: "rag:read"`, `ScopeTools` map);
(b) the MCP-gateway upstream config pointing `/mcp/rag` at looprag's MCP listener; (c) the
`looprag-mcp` **streamable-HTTP + dev-TLS listener** (today it is stdio — README §4.1/§7 needs
the HTTP transport for gateway reachability).

**Definition of Done:**
- [ ] `MCPCapabilityBinding["rag"]` in `cmd/main.go`: `ScopeTools` covering every `looprag-mcp` tool under the correct data scope (`rag:read` → retrieve/ask/list; `rag:write` → ingest/create; `rag:delete` → delete).
- [ ] `looprag-mcp` gains a streamable-HTTP transport + dev-TLS listener (net-new; tracked as a looprag sub-task consumed here).
- [ ] MCP-gateway upstream routes `/mcp/rag` → the looprag MCP listener, per-tenant key via the broker.
- [ ] Go test: scope→tool allowlist (a `rag:read` key exposes NO write tool); every advertised tool appears in exactly one scope bucket.
- [ ] loop-console CHANGELOG; `/review` = READY_TO_MERGE (+ looprag CHANGELOG for the HTTP-transport sub-task).

**Dependencies:** E4, **E1** (review HIGH — the MCP path exposes write/delete tools; without looprag's per-verb enforcement a minted read key reaching a write path is not rejected → the #77 single-layer gap). **milestone_id:** `E6`
**New risks:** (1) A write tool under `rag:read` → the allowlist test fails. (2) Tool drift — the "every tool in exactly one bucket" test catches a new unmapped tool.

---

## E7 — [ ] BFF dashboard read routes [loop-console — native]

**Objective (native repo: loop-console):** `/v1/dashboard/rag/*` read-only BFF routes so the dashboard
renders workspace-scoped rag data (collections list + the M5 `/v1/analytics` summary) via the minted
per-tenant key. Mirrors memory's dashboard BFF.

**Definition of Done:**
- [ ] `/v1/dashboard/rag/*` read-only routes, workspace-scoped via the minted key (`rag:read` only, no write path).
- [ ] Go test: no mutating verb mounted under `/v1/dashboard/rag`; cross-tenant read isolation.
- [ ] loop-console CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E4, **E1** (review MEDIUM — read exposure is only safe if looprag enforces the read scope). **milestone_id:** `E7`
**New risks:** (1) BFF exposing a write path — prevented by the read-only route-set test.

---

## E8 — [ ] Hermetic ForwardAuth e2e — the proof [loop-console — native] [KEYSTONE]

**Objective (native repo: loop-console):** The non-negotiable proof of invariant 6. Add the rag case
to `tests/e2e` with **real Traefik + real ForwardAuth + a real looprag CONTAINER** (review MEDIUM:
the hermetic stack routes to **container** upstreams — `dynamic.e2e.yml` uses `http://themory:8080`
backed by a `themory` service; a `looprag-host`/`host.docker.internal` service would break the
hermetic property). Two tenants; write as B through the edge; A cannot read; B can; **a minted
`rag:read` key → 403 on a write verb through Traefik (review MEDIUM — proves the per-verb wall e2e,
not just at unit level)**; no-credential → 401 at edge; **a direct-to-service no-credential request →
401 (proves E3 fail-closed under the edge, review MEDIUM)**.

**Definition of Done:**
- [ ] `tests/e2e/docker-compose.e2e.yaml`: add a **`rag` container service** (`http://rag:8080`) + its pg + seed; the edge overlay `docker-compose.edge.e2e.yaml` adds `depends_on: rag`.
- [ ] **looprag built from a pinned source ref containing E1/E2/E3 (review MEDIUM — NOT a floating GHCR `:develop` tag, which lags source per CLAUDE.md).**
- [ ] `tests/e2e/traefik/dynamic.e2e.yml`: add `rag-edge` + `forward-auth-rag` + `rag-rewrite` → `http://rag:8080`.
- [ ] `edge_forward_auth_e2e_test.go` rag case: seed 2 tenants + consumer keys + rag platform-admin key; write as B; A read → not found; B read → found; **minted `rag:read` → 403 on write through Traefik**; no-key → 401 at edge; direct-to-service no-key → 401; minted key ≠ customer key.
- [ ] `make e2e-edge` runs the rag case green in CI (hermetic; no secrets, no real network, no host process).
- [ ] loop-console CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E1, E2, E3, E4, E5 (review HIGH — added E2 the mint, E3 the fail-closed mode the proof must exercise). **milestone_id:** `E8`
**New risks:** (1) A "passing" e2e not actually routing through ForwardAuth — mitigated by the minted≠customer assertion + the no-key-401-at-edge + the direct-to-service-401 cases (only real ForwardAuth + real E3 produce them).

---

## E9 — [ ] Dogfood live in the local-env [loopscale-workspace — native]

**Objective (native repo: loopscale-workspace):** Prove the whole flow live in the browser on owned infra
— `make up-local` + `make rag-up`, then exercise `retrieve`/`ask` + an MCP tool through the real edge
with a real `loopscale_live_*` key against the real LLM/Postgres (no mocks), recording a dogfood evidence
file. The loopmem 2026-06-25 discipline.

**Definition of Done:**
- [ ] `make up-local` + `make rag-up` bring the platform + looprag up; documented per-role workflow.
- [ ] Live: ingest a doc + `ask` returns a cited answer through the edge with a real key; an MCP tool runs per-tenant.
- [ ] Dogfood evidence file recorded (`knowledge-base/dogfood/evidence/`), anchor = "rag through the unified edge".
- [ ] Honest caveats documented (GHCR `:develop` lag — run control-plane from source; single-file bind-mount recreate; real provider).
- [ ] loopscale-workspace CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E8. **milestone_id:** `E9`
**New risks:** (1) "Works on my machine" — mitigated by the documented `make` targets + the dated evidence file (dogfood golden rule).

---

## E10 — [ ] Register the capability + close the loop [looprag + loopscale-data docs]

**Objective:** Register looprag as a graduated Level-2 capability: add its row to
`loopscale-data/README.md § 1`; update looprag `CLAUDE.md`/`README.md` to point at the integration;
record a decision note (Model-B choice + 6-invariant closure).

**Definition of Done:**
- [ ] `loopscale-data/README.md § 1` lists looprag as Level 2 (Model B), edge path `/v1/rag` + the scopes.
- [ ] looprag `CLAUDE.md`/`README.md` point at the edge integration + this roadmap.
- [ ] A decision note (`knowledge-base/adrs/` or `decisions/`) recording the Model-B choice + the 6-invariant closure.
- [ ] CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** **E9** (review MEDIUM — an "integrated / production" capability claim needs recorded LIVE dogfood evidence per the dogfood golden rule, i.e. E9, not just the hermetic CI proof E8). **milestone_id:** `E10`
**New risks:** (1) Docs drifting from the shipped path/scopes — mitigated by citing the drift-guard (E5) + the e2e (E8) as sources of truth.

---

## How to drive this roadmap

- **looprag milestones (E0–E3, E10):** `/auto-plan E<N>` here; full cycle in this repo.
- **loop-console milestones (E4, E6, E7, E8) + loopscale-workspace milestones (E5, E9):** run in the sibling repo's own `.claude` methodology + release cycle; this roadmap **tracks** them (checkbox + dep) but does not drive their release. The themory integration set the precedent — built inside loop-console, not driven from loopmem.
- **Checkbox flip:** manual literal Edit on this file (the flip tooling doesn't match `##`/`E`-prefix — same as M8/M9 were flipped), OR patch `flip_milestone_checkbox.py` (id-regex `^[EM]\d+$`, header-regex `#{2,3}`, `--roadmap` thread) first.
- **Keystone = E8** — the hermetic ForwardAuth proof (incl. the per-verb 403 case + the direct-to-service 401 case). Nothing is "integrated" until it is green.
- loopmem is the reference — **copy it**, do not re-derive (Unbreakable Rule 9).

## Out of scope (explicit)

- **Redesigning looprag's internal RAG pipeline** — the quality roadmap (`ROADMAP.md` M0–M9) is done; this roadmap is integration-only.
- **Account/billing tenancy inside looprag** — the data plane isolates by `workspace_id` and does NOT know about accounts (`loopscale-data/CLAUDE.md` invariant 2).
- **Trusting `X-Remote-*` headers / an edge-mode header path** — Model B swaps the key transparently; looprag stays a bearer-auth service.
- **A new gateway framework** — reuse loop-console's generic `ForwardAuthHandler` + `MCPResolveHandler` (Rule 9).
- **Moving looprag into a monorepo with loop-console** — each capability stays its own repo.

## State-of-the-art references (the pattern to copy)

| Reference | Path | Supports |
|---|---|---|
| Integration pattern (SoT) | `loopscale-data/README.md § 5` | E0–E10 |
| Edge-wiring guide | `loop-console/loopscale-workspace/docs/adding-a-microservice.md` | E5, E8 |
| Reference module auth | `loopmem/packages/api/src/server/auth/**` + `app.ts` | E0–E3 |
| Model-B broker | `loop-console/loop-console/internal/themory/{broker,admin_client}.go` | E4 |
| ForwardAuth handler (5-arg) | `loop-console/loop-console/internal/routes/forward_auth.go:64` + `cmd/main.go` | E4, E8 |
| MCP resolve + binding | `loop-console/loop-console/internal/routes/mcp_resolve.go` | E6 |
| Edge dynamic config + provisioning | `loop-console/loopscale-workspace/dev/traefik/dynamic.yml` + `dev/memory-up.sh` | E5, E9 |
| Hermetic edge e2e (container upstream) | `loop-console/loop-console/tests/e2e/edge_forward_auth_e2e_test.go` + `dynamic.e2e.yml` | E8 |
