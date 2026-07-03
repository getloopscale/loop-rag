# looprag → LoopScale platform edge (Level 2, Model B) — Roadmap

> Authored 2026-07-01 (slug `edge-integration`). Second roadmap for looprag — the first
> (`ROADMAP.md`) delivered RAG answer quality (M0–M9, complete); this one delivers **platform
> integration**. This is a **macro** roadmap. Decomposition into tasks is the job of `/to-plan` per
> milestone.
>
> **Milestones are numbered M10–M20 — continuing from the quality roadmap's M9 so the two files never
> share a number.** The completed quality `ROADMAP.md` owns M0–M9; this roadmap owns M10–M20. Disjoint
> ranges mean `milestone_id: M<N>` is globally unambiguous, `roadmap-runs/M<N>-<date>.md` files never
> collide, and no checkbox flip can ever touch the wrong roadmap. (This resolves the shared-numbering
> collision the delta `/review` flagged.) The two roadmaps stay in separate files; the checkbox flip
> here is a manual Edit (the quality roadmap's own M8/M9 were also flipped manually).
>
> **v1.2** — renumbered M0–M10 → M10–M20 (delta `/review` C1–C4: eliminate the collision with the
> quality roadmap's M0–M9 at the root). **v1.1** — absorbed the multi-agent `/review`: M11 enumerates
> ALL 12 data routes incl. the previously-omitted webhooks/answers-stream/documents-content;
> minted-key role pinned to `member`; M13 is a dependency of M15/M18; M16/M17 depend on M11;
> cross-repo milestones are sibling-native (tracked here as deps).

## Vision

Any LoopScale customer can call looprag's `retrieve`/`ask` (and drive it via the platform MCP) through
the **same unified edge** as loopmem — with a single `loopscale_live_*` key, per-tenant isolation
enforced end-to-end, and **zero trust of the request body for identity**. looprag stays a bounded,
measurable RAG primitive; the edge + a Model-B broker in loop-console transparently swap the customer
key for a per-tenant `rag_live_*` key, and looprag enforces scope per verb.

## Problem

**Root problem:** looprag is a stand-alone data-plane service — it cannot plug into the LoopScale unified
edge the way loopmem does. Today it has no scopes model, no per-verb authorization on data
routes (its webhook routes have **zero** authz — an SSRF/exfil surface), no admin key-mint surface
for a gateway broker to call, and no proof of cross-tenant isolation through the real edge.

**Whose pain:** LoopScale platform customers (who want one `loopscale_live_*` key + per-tenant RAG behind the
same edge as memory), platform operators (who need a uniform tenancy/authz story across
capabilities), and the next capability author (who copies looprag's integration the way looprag
copies loopmem).

**Current state (gap, 2026-07-01):** looprag already satisfies invariant 2 (`workspace_id` tenancy,
from the quality roadmap `ROADMAP.md` M4) and a baseline of invariant 5 (fail-closed `bearerAuth` →
401). Missing: the scopes model (invariant 3 partial — `Principal` is `{workspaceId, userId, role}`,
no `scopes`, `auth-verifier.ts:40-44`), per-verb enforcement (invariant 4), the mint surface, the
loop-console broker + edge wiring, and the hermetic proof (invariant 6).

## Users

- **Primary:** LoopScale platform customers calling `/v1/rag/*` (and `/mcp/rag`) with a `loopscale_live_*`
  key (external; multi-tenant SaaS) + the platform gateway/broker (internal control-plane, mints
  per-tenant keys).
- **Secondary:** Platform operators + the dashboard BFF (read-only, aggregated rag usage); future
  capability authors using looprag's integration as the next reference.

## Scope

### In scope (V1 — required to call the integration alive)

- A `rag:` scopes model + per-verb `requireScopeOnPrincipal` on **every** data route (CWE-441 data half).
- A `POST /v1/admin/keys` mint surface (role-pinned to `member`, anti-escalation) for the broker.
- Fail-closed multi-tenant mode (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`).
- The loop-console Model-B broker + `/internal/authz/forward-rag` ForwardAuth wiring.
- The loopscale-workspace edge route (`rag-edge` + `forward-auth-rag` + `rag-rewrite`) + provisioning.
- MCP tools exposed per-tenant via the MCP gateway; a read-only dashboard BFF.
- A hermetic ForwardAuth e2e (`make e2e-edge`) proving cross-tenant isolation + the per-verb wall + fail-closed-at-edge.
- A live dogfood in the local-env; capability registered in `loopscale-data/README.md § 1`.

### Explicitly out of scope

- **Redesigning looprag's internal RAG pipeline** — *why excluded:* the quality roadmap (`ROADMAP.md` M0–M9) is done; this roadmap is integration-only.
- **Account/billing tenancy inside looprag** — *why excluded:* the data plane isolates by `workspace_id` and does NOT know about accounts (`loopscale-data/CLAUDE.md` invariant 2).
- **Trusting `X-Remote-*` headers / an edge-mode header path** — *why excluded:* Model B swaps the key transparently; looprag stays a bearer-auth service.
- **A new gateway framework** — *why excluded:* reuse loop-console's generic `ForwardAuthHandler` + `MCPResolveHandler` (Unbreakable Rule 9).
- **Moving looprag into a monorepo with loop-console** — *why excluded:* each capability stays its own repo.

> Items in this list are off-limits for V1. To reconsider, write a new roadmap revision — do not silently expand scope.

## Constraints

| Category | Constraint |
|---|---|
| Stack | looprag: TypeScript / Hono / Postgres (existing). loop-console: Go / chi + the generic `ForwardAuthHandler`. loopscale-workspace: Traefik dynamic config + docker-compose. **Copy loopmem — do not re-derive (Rule 9).** |
| Compliance / legal | The **6 inviolable data-plane invariants** (`loopscale-data/CLAUDE.md`) are mandatory on every milestone: (1) CWE-441 both halves; (2) `workspace_id==tenant_id`, no account knowledge; (3) resolve a Principal, never trust the body; (4) per-verb scope (platform-admin implies ONLY admin — 403 on data verbs); (5) fail-closed; (6) prove isolation through the REAL edge. Least privilege (NIST AC-6). |
| Deadline | None (quality-gated, not date-gated). |
| Team | Solo (paulohenriquevn) across looprag + loop-console + loopscale-workspace. |
| Runtime target | Local-env behind Traefik (`make up-local`); k8s-native cloud for the control plane. |
| Budget (infra, tooling) | **Zero new runtime dependency preferred** — reuse the existing Postgres + the generic Go handlers; no new framework. |

## Success criteria

**V1 ship criterion (measurable):** the hermetic ForwardAuth e2e (`make e2e-edge`) is **green** —
through the real Traefik edge: tenant B writes a document, tenant A **cannot** read it, tenant B
**can**, a minted `rag:read` key gets **403 on a write verb**, a no-credential request is denied **at
the edge** (401), and a direct-to-service no-credential request is **401** (fail-closed under the
edge). All 6 invariants closed. NOT "auth feels secure".

> The capability is **NOT done** until M11 (CWE-441 data half) + M12/M14 (mint) + M18 (proof) exist —
> shipping the edge without per-verb + proof is the `loopmem #77` gap; do not repeat it.

**North-star metric (tracked post-launch):** number of LoopScale customers actively calling `/v1/rag`
(and `/mcp/rag`) through the unified edge with per-tenant isolation — i.e. rag graduated from a
stand-alone service to a first-class platform capability people reach for.

---

## Milestones

> Each milestone has a checkbox in its header. Flip `[ ]` → `[x]` as you complete it. Status lives in
> this document; no external tracker required. Numbering is **M10–M20** (disjoint from the quality
> `ROADMAP.md` M0–M9), so a plan's `milestone_id: M<N>` is globally unambiguous.
>
> **Native repo (cross-repo execution model):** each sibling repo has its own `.claude` methodology +
> git + single-repo `cycle-release`, so milestones are labelled by the repo whose methodology drives
> them — **looprag** (M10–M13, M20): driven here (`/auto-plan M<N>` + cite this file in the plan);
> **loop-console** (M14, M16, M17, M18) + **loopscale-workspace** (M15, M19): driven in the sibling's own
> cycle, tracked HERE as external deps (the themory integration was likewise built inside loop-console,
> not driven from loopmem).
>
> **Critical path:** `M10 → M12 → M14 → M15 → M18 → M19 → M20` (M11 and M13 run in parallel with the
> M12→M14→M15 chain; M13 also feeds M15; M16/M17 are off-path children of M14+M11; all rejoin at M18).
> Keystone = **M18**.
>
> **Checkbox flip:** manual literal Edit on this file. The M10–M20 range shares no number with the
> quality roadmap, so even an automated flip could not touch the wrong file; the manual flip is the
> current convention (the quality roadmap's M8/M9 were also flipped manually).

### M10 — [x] Scopes foundation (`Principal.scopes` + `rag:` scope hierarchy) [looprag]

**Objective:** Add a `scopes` column to `api_keys`, a `scopes: string[]` to `Principal`, resolution
in the api-key verifier, and a `scope-hierarchy.ts` (`SCOPE_IMPLIES = { 'rag:platform-admin':
['rag:admin'] }` — platform-admin implies ONLY admin) + `scopeSatisfies`; closes invariant 3.

**Definition of done:**

- [ ] `api_keys.scopes` (JSONB `string[]`, non-destructive: nullable → backfill → nullable-tolerant read); `Principal.scopes` populated by the verifier.
- [ ] `scope-hierarchy.ts` mirrors `loopmem/scope-hierarchy.ts:17,26`; unit test: `rag:platform-admin` does NOT satisfy `rag:read|write|delete`.
- [ ] Backfill const `RAG_DATA_SCOPES = ['rag:read','rag:write','rag:delete']` — **excludes** `rag:admin`/`rag:platform-admin` (asserted); legacy env-key (`LOOPKNOWLEDGE_API_KEY`) resolves to it.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** none (this is the foundation).

**Top risks:**

1. Backfill leaving keys scope-less → 403 everywhere — mitigated by the named `RAG_DATA_SCOPES` backfill + nullable-tolerant reader.
2. Backfill over-granting `rag:admin` — mitigated by the exclusion assertion.

---

### M11 — [x] Per-verb scope enforcement on EVERY data route (CWE-441 data half) [looprag]

**Objective:** Mount `requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on every data
route and prove completeness with a router-enumerating test (the non-negotiable data-plane half of
CWE-441). Mirrors `loopmem` `middleware.ts:80-97`.

**Definition of done:**

- [ ] `requireScopeOnPrincipal(required)` middleware (403 `INSUFFICIENT_SCOPE {required, actual}`).
- [ ] ALL 12 `app.ts` data registrations gated per verb: collections, documents, **documents-content (incl. `PUT /file`→write)**, retrievals→read, answers→read, **answers-stream→read**, chunks→read, elements→read, and **`registerWebhookRoutes` (`/v1/webhook_endpoints` — currently ZERO authz) per verb** (closes a real open hole).
- [ ] Guard-composition rule: the admin surfaces `/v1/members`, `/v1/api_keys`, `/v1/analytics` STAY `requireRole('admin')` (analytics NOT downgraded to `rag:read`); a `member`-role data key can never satisfy `requireRole('admin')`.
- [ ] Router-completeness test: enumerates `app.routes` and FAILS if any mounted `/v1/*` lacks a scope guard OR a role-gate allowlist entry (a DoD checkbox, not a note).
- [ ] Scope×verb matrix test: read→403 on write/delete; write→200 write/403 delete; platform-admin→403 all data verbs; member-role key→403 on every admin surface.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M10.

**Top risks:**

1. A later route added ungated → the enumerating completeness test fails the build.
2. Analytics silently downgraded → prevented by the "no downgrade" rule + the member-key-403 test.

---

### M12 — [x] Admin mint surface (`POST /v1/admin/keys`, role pinned to `member`) [looprag]

**Objective:** The per-tenant key-mint endpoint the broker calls — `POST /v1/admin/keys` (gated
`rag:admin`) minting a `rag_live_*` bound to `{workspace_id, scopes}` pinned to role `member`, plus
rotate/revoke + a single-use bootstrap-token path; anti-escalation on `rag:platform-admin`.

**Definition of done:**

- [ ] `POST /v1/admin/keys` (auth `rag:admin`) mints `rag_live_*` for `{workspace_id, scopes}`; returned once (hash stored).
- [ ] Minted key role = `member` (no admin membership) → can NEVER satisfy `requireRole('admin')`; test: minted data key → 403 on `/v1/api_keys` + `/v1/members`.
- [ ] Anti-escalation: minting `rag:platform-admin` requires holding it (403 otherwise); test: a `rag:admin` (non-platform) key CANNOT mint it.
- [ ] `/rotate` + `/revoke` + `GET /v1/admin/keys` (tenant-scoped); bootstrap token (`LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN`) single-use/documented.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M10.

**Top risks:**

1. Minted key inheriting an admin membership → escalation — mitigated by the role=`member` pin + the 403-on-admin-surface test.
2. Bootstrap token left enabled — single-use + documented rotation + review check.

---

### M13 — [x] Fail-closed multi-tenant mode (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`) — add + prove [looprag]

**Objective:** Add (net-new — the env var does not exist yet) + prove the fail-closed multi-tenant
mode: `REQUIRE_CREDENTIAL=true` → 401 on missing/unresolvable, 503 on auth-backend outage, never a
privileged default. Mirrors `loopmem` `middleware.ts:116,125,154`.

**Definition of done:**

- [ ] `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` (truthy = `true`/`1`) → missing credential = 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer`.
- [ ] Auth-backend unavailable during `resolvePrincipal` → 503, never a default Principal; the dev default path is UNREACHABLE when required (asserted).
- [ ] Fail-closed test matrix: no-verifier+require→401; verify-only+require→401; env parsing (`true`/`1` only).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M10.

**Top risks:**

1. A path collapsing to the dev default under `REQUIRE_CREDENTIAL` — mitigated by an explicit 401-not-default test on every unresolvable path.

---

### M14 — [x] Model-B broker + ForwardAuth wiring [loop-console — native]

**Objective:** Add `internal/rag/{admin_client,broker}.go` (copy of `internal/themory/*`) — an
`AdminClient` (holds `rag:platform-admin`, mints via looprag's `POST /v1/admin/keys`) + a `Broker`
(LRU + singleflight + fail-closed, minting the consumer's own scopes `intersect(want, allowed)`) —
config `RAG_BASE_URL`/`RAG_PLATFORM_ADMIN_KEY`, and wire `NewForwardAuthHandler(resolve, ragBroker,
AccountOwnsTenant, "rag:read", logger)` (real 5-arg form, `forward_auth.go:64`) at
`/internal/authz/forward-rag`.

**Definition of done:**

- [ ] `admin_client.go` (`MintKey(ctx, workspaceID, name, scopes)`; platform key never on the data path — structural AdminClient/Client split, NIST AC-5/6).
- [ ] `broker.go` (`KeyForTenantScoped` LRU + singleflight + fail-closed; scopes = `intersect(want, allowed)`).
- [ ] `config.go`: `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY` (base-url set ⇒ admin-key required in prod).
- [ ] `cmd/main.go`: construct broker + register the handler; refuse to start on broker error (boot-failure test).
- [ ] `go test ./...` + `go vet` green — least-privilege mint, singleflight, fail-closed, minted≠platform, refuse-to-start.
- [ ] loop-console CHANGELOG; loop-console `/review` = READY_TO_MERGE.

**Dependencies:** M12 (looprag mint endpoint deployed).

**Top risks:**

1. Platform-admin key on the data path — mitigated by the structural split + minted≠platform test.
2. Scope superset mint — mitigated by `intersect` + least-privilege test.

---

### M15 — [x] Edge wiring (Level 1 → 2) [loopscale-workspace — native]

**Objective:** In `dev/traefik/dynamic.yml`: `rag-edge` router (rule `/v1/rag`, priority 92 —
non-colliding: memory=100, mcp-gateway=95, promptly=90) with `forward-auth-rag` (→
`loop-console:13002/internal/authz/forward-rag`, `authResponseHeaders:["Authorization"]`,
`trustForwardHeader:false`) + `rag-rewrite` + a `looprag-host` service (`host.docker.internal:18082`);
`compose.yaml` env; `dev/rag-up.sh` + the `check-compose.sh` drift-guard.

**Definition of done:**

- [ ] `dynamic.yml`: `rag-edge` (priority 92) + `forward-auth-rag` (`trustForwardHeader:false`) + `rag-rewrite` + `looprag-host` (`host.docker.internal:18082`).
- [ ] `compose.yaml`: loop-console service gets `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY`.
- [ ] `dev/rag-up.sh` mints/exports `RAG_PLATFORM_ADMIN_KEY`; recreates traefik (inode bind-mount caveat documented); `check-compose.sh` drift-guard.
- [ ] Manual smoke: no key → 401 at edge; `loopscale_live_*` → 200 with a minted key ≠ client key.
- [ ] loopscale-workspace CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M14, M13 (harden the service before exposing it — looprag is directly reachable at `host.docker.internal:18082`).

**Top risks:**

1. Traefik missing the middleware (inode caveat) — documented recreate step.
2. Wrong forward-auth path → open route — drift-guard + M18 proof.

---

### M16 — [x] MCP proxy end-to-end via the MCP gateway [loop-console — native]

**Objective:** Expose looprag's MCP tools per-tenant. MCP is fronted by the separate LoopScale MCP
Gateway (`loopmcp` `/mcp/*` → `/internal/authz/mcp-resolve`, `mcp_resolve.go:22`), NOT the
REST forward-auth edge. Deliver: (a) `MCPCapabilityBinding["rag"]` (`Minter`, `RequiredScope`,
`ScopeTools`); (b) the MCP-gateway upstream for `/mcp/rag`; (c) a `looprag-mcp` streamable-HTTP
+ dev-TLS listener (today it is stdio).

**Definition of done:**

- [ ] `MCPCapabilityBinding["rag"]` in `cmd/main.go` — `ScopeTools` covering every `looprag-mcp` tool under the correct data scope (read/write/delete).
- [ ] `looprag-mcp` streamable-HTTP + dev-TLS listener (looprag sub-task); MCP-gateway upstream `/mcp/rag` → the listener, per-tenant via the broker.
- [ ] Go test: a `rag:read` key exposes NO write tool; every tool in exactly one scope bucket.
- [ ] loop-console CHANGELOG + looprag CHANGELOG (HTTP transport); `/review` = READY_TO_MERGE.

**Dependencies:** M14, M11 (the MCP path exposes write/delete tools — without looprag's per-verb enforcement a minted read key reaching a write path is not rejected: the #77 gap).

**Top risks:**

1. A write tool under `rag:read` → the allowlist test fails.
2. Tool drift — the "every tool in exactly one bucket" test catches a new unmapped tool.

---

### M17 — [x] BFF dashboard read routes [loop-console — native]

**Objective:** `/v1/dashboard/rag/*` read-only BFF routes (collections list + the quality-roadmap M5
analytics summary), workspace-scoped via the minted per-tenant key. Mirrors memory's dashboard BFF.

**Definition of done:**

- [ ] `/v1/dashboard/rag/*` read-only (`rag:read` only, no write path).
- [ ] Go test: no mutating verb under `/v1/dashboard/rag`; cross-tenant read isolation.
- [ ] loop-console CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M14, M11 (read exposure is only safe if looprag enforces the read scope).

**Top risks:**

1. BFF exposing a write path — prevented by the read-only route-set test.

---

### M18 — [x] Hermetic ForwardAuth e2e — the proof [loop-console — native] [KEYSTONE]

**Objective:** The non-negotiable proof of invariant 6. Add the rag case to `tests/e2e` with real
Traefik + real ForwardAuth + a real looprag **container** (`http://rag:8080` — the hermetic stack
uses container upstreams like `http://themory:8080`, NOT `host.docker.internal`). Prove isolation +
the per-verb wall + fail-closed-at-edge + fail-closed-direct-to-service.

**Definition of done:**

- [ ] `docker-compose.e2e.yaml`: a `rag` container + its pg + seed; edge overlay `depends_on: rag`.
- [ ] looprag built from a pinned source ref containing M11/M12/M13 (NOT a floating GHCR `:develop` tag).
- [ ] `dynamic.e2e.yml`: `rag-edge` + `forward-auth-rag` + `rag-rewrite` → `http://rag:8080`.
- [ ] `edge_forward_auth_e2e_test.go` rag case: 2 tenants; write as B; A read→not found; B read→found; **minted `rag:read` → 403 on write through Traefik**; no-key → 401 at edge; direct-to-service no-key → 401; minted ≠ customer key.
- [ ] `make e2e-edge` green in CI (hermetic; no secrets/real-network/host process).
- [ ] loop-console CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M11, M12, M13, M14, M15.

**Top risks:**

1. A "passing" e2e not actually routing through ForwardAuth — mitigated by minted≠customer + no-key-401-at-edge + direct-to-service-401 (only real ForwardAuth + real M13 produce them).

---

### M19 — [x] Dogfood live in the local-env [loopscale-workspace — native]

**Objective:** Prove the flow live in the browser on owned infra — `make up-local` + `make rag-up`,
exercise `retrieve`/`ask` + an MCP tool through the real edge with a real `loopscale_live_*` key against
the real LLM/Postgres, recording a dogfood evidence file. The loopmem 2026-06-25 discipline.

**Definition of done:**

- [ ] `make up-local` + `make rag-up` bring the platform + looprag up; documented per-role workflow.
- [ ] Live: ingest a doc + `ask` returns a cited answer through the edge; an MCP tool runs per-tenant.
- [ ] Dogfood evidence file (`knowledge-base/dogfood/evidence/`), anchor = "rag through the unified edge"; honest caveats (GHCR lag → run from source; recreate traefik; real provider).
- [ ] loopscale-workspace CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M18.

**Top risks:**

1. "Works on my machine" — mitigated by the documented `make` targets + the dated evidence file (dogfood golden rule).

---

### M20 — [x] Register the capability + close the loop [looprag + loopscale-data docs]

**Objective:** Register looprag as a graduated Level-2 capability — a row in `loopscale-data/README.md
§ 1`, pointers in looprag `CLAUDE.md`/`README.md`, and a decision note (Model-B + 6-invariant
closure).

**Definition of done:**

- [ ] `loopscale-data/README.md § 1` lists looprag as Level 2 (Model B), edge path `/v1/rag` + scopes.
- [ ] looprag `CLAUDE.md`/`README.md` point at the edge integration + this roadmap.
- [ ] A decision note (`knowledge-base/adrs/` or `decisions/`) recording the Model-B choice + the 6-invariant closure.
- [ ] CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M19 (an "integrated / production" claim needs recorded LIVE dogfood evidence per the dogfood golden rule — M19, not just the hermetic CI proof M18).

**Top risks:**

1. Docs drifting from the shipped path/scopes — mitigated by citing the drift-guard (M15) + the e2e (M18) as sources of truth.

---

### M21 — [x] Full RAG management dashboard UI [loop-console + dashboard — native]

**Objective:** Ship the user-facing **RAG dashboard UI** in loop-console so a human manages looprag
end-to-end from the browser — create/list/delete collections, upload/list/status/delete documents,
ask (query → cited answer), and view analytics — **mirroring loopmem's dashboard pattern
exactly** (Unbreakable Rule 9). Extends the M17 **read-only** BFF (`GET /v1/dashboard/rag/*`, mints
`rag:read`) to **read+write+delete** per-tenant for dashboard sessions, identical to how the memory
dashboard mints `memory:read`+`memory:write` via its per-tenant broker.

**Definition of done:**

- [ ] Frontend pages under `dashboard/src/pages/rag/` (mirroring `pages/memory/`): **Collections** (create/list/delete), **Documents** (upload/ingest with async status / list / delete), **Ask/Playground** (query → cited answer with sources), **Analytics** (usage/cost/latency = the M5 summary).
- [ ] Frontend consumes the BFF via `cloudFetch` to `/v1/dashboard/rag/*` (read via `useQuery`, mutate via `useMutation` + `ConfirmDialog` on destructive actions) — same shape as `pages/memory/entities.tsx`.
- [ ] BFF write routes on `/v1/dashboard/rag` (loop-console): `POST /collections`, `POST /documents` (upload/ingest), `DELETE /collections/:id`, `DELETE /documents/:id`, `POST /answers` (ask), plus the existing `GET /collections` + `GET /analytics`. Browser JWT (`requireJWT`).
- [ ] The dashboard broker mints a per-tenant `rag:read`+`rag:write`+`rag:delete` key for the session (vs the M17 read-only key) — mirroring `internal/themory/broker.go` + `api_keys.go`. `workspace_id == tenant_id` preserved.
- [ ] The **6 data-plane invariants** hold on every BFF write route: Principal-resolved (never body), per-verb `rag:*` scope enforced at looprag, fail-closed, workspace-isolated, and the write path proven through the real edge (extend the M18 hermetic e2e OR a dashboard-BFF e2e asserting a tenant-A session cannot write/read tenant-B data).
- [ ] Tests: frontend component/e2e (Playwright, mirroring the memory dashboard e2e) + loop-console BFF route tests (per-tenant write proxied with the minted key; fail-closed on missing JWT).
- [ ] CHANGELOG (loop-console + dashboard); `/review` = READY_TO_MERGE.

**Dependencies:** M17 (the read-only dashboard BFF to extend) + M20 (looprag registered/graduated). Both `[x]`.

**Top risks:**

1. **BFF write posture** — a dashboard session minting `rag:write`/`rag:delete` means a compromised browser token can mutate data. *Mitigation:* mirror loopmem's proven read+write dashboard broker exactly (short-lived JWT, workspace-scoped minted key, `ConfirmDialog` on destructive actions); the 6 invariants still gate every write.
2. **Async ingestion UX** — document upload → embedding is asynchronous (pg-boss worker); the UI must surface real ingestion status/errors, not a fake "done". *Mitigation:* reuse looprag's document status model + poll, mirroring the memory dashboard's async patterns.

---

### M22 — [x] Local-env dogfood parity for the RAG dashboard (`make up-local && make rag-up`) [loopscale-workspace — native]

**Objective:** Make the M21 RAG dashboard **locally dogfood-able through the real edge** the same way
loopmem is (`make up-local` → provision → browser click-through), so unreleased dashboard code can
be validated live before it reaches app-dev. Fix the one tooling gap that silently discarded the
locally-built loop-console under test, and prove the full browser flow end-to-end.

**Definition of done:**

- [x] `dev/rag-up.sh` preserves `LOOP_CONSOLE_IMAGE`/`LOOPSCALE_DASHBOARD_IMAGE` on the loop-console recreate (mirrors `dev/provision-model-b.sh`), so `make up-local && make rag-up` no longer defaults to the GHCR `:develop` image and fails to pull ("denied"), silently discarding the M21 dashboard BFF under test. (loopscale-workspace `2fdca68`)
- [x] `make rag-up` completes end-to-end on an `up-local` stack: mint rag platform-admin → wire loop-console broker → reload edge → `GET /v1/rag/healthz` un-keyed = **401** (forward-auth-rag fail-closed).
- [x] Live browser dogfood (real Chrome via `chrome-devtools-mcp`) — **ALL journeys**: login → RAG nav → **Collections** (create → `201` real `col_` id / list / **delete** via ConfirmDialog) → **Documents** (upload → async status **PENDING → READY** via the ingest worker + OpenAI embed / **delete**) → **Ask** (query → cited answer *"…is teal. [146wc5f]"*) → **Analytics** (real usage: ANSWERS 1, latency 9150 ms). Backend cross-check confirms the collection row in looprag pgvector scoped to the **caller's tenant** (Model B isolation from the Principal, not the body). Evidence: `knowledge-base/dogfood/evidence/2026-07-03-m21-rag-dashboard-live/`.
- [x] **Bug caught + fixed in-cycle** (loop-console `c377d93`): M21 document ingest was broken — the BFF `data_client.IngestDocument` sent `text` where looprag's `/v1/documents/raw` requires `content` → `422` → `502` to the UI. Fixed (dedicated `ragRawIngestBody{content,…}`) + regression tests. The M21 BFF contract tests missed it (stubbed data client, never hit looprag's real schema). **Released in loop-console v0.20.1** (2026-07-03) — reaches app-dev on its next redeploy.
- [ ] Follow-up (non-blocking): the local **register-proxy** returns a "verify email" redirect and the resulting identity cannot sign in when the local Kratos has email-verification disabled (had to create the identity via the Kratos admin API). Polish loop-console's register-proxy for the local (verification-off) case OR document the Kratos-admin dev-login step in the runbook. Also: the local full stack needs BOTH the api AND the `worker` process (`pnpm --filter looprag-api worker`) — without the worker, uploads stay `PENDING`.

**Dependencies:** M21 (the dashboard to dogfood) + M15/M14 (the edge + broker `make rag-up` drives). All `[x]`.

**Top risks:**

1. **`up-local` vs GHCR drift** — the fix defaults to `:local`; an operator running the GHCR flow (`make up`) then `make rag-up` now also gets `:local`. *Mitigation:* acceptable — the GHCR image cannot carry unreleased code under test anyway; the whole point of `rag-up` in this context is to validate local builds.

---

### M23 — [x] RAG dashboard design standardization (coherence with loopmem) [loop-console + dashboard — native]

**Objective:** Standardize the M21 RAG dashboard screens so they are **coherent with the rest of the
dashboard** (the loopmem section is the reference — Unbreakable Rule 9). A live-dogfood design
critique scored the RAG section **62/100** on coherence: the pages use the `@getloopscale/ui` primitives
correctly, but three genuine incoherences remain. This milestone closes them — NOT a redesign, a
standardization to the existing memory pattern.

**Definition of done:**

- [x] **P0 — RAG Overview landing page.** Add `dashboard/src/pages/rag.tsx` (`RagOverviewPage`) mirroring `pages/memory.tsx`: `PageShell` + KPI `StatTile` strip from `/v1/dashboard/rag/analytics` (loading skeleton + `intent="warning"` error) + a "Getting started" card + an "Explore" grid of cards (Collections / Documents / Ask / Analytics). Route `/rag` → Overview; Collections moves to `/rag/collections`. The RAG sidebar gains **Overview** as the first item. Every capability section opens on an Overview; RAG must too.
- [x] **P1a — native `<select>` → design-system `Select`.** Replace the native `<select>` in `rag/documents.tsx` + `rag/ask.tsx` with `@getloopscale/ui` `Select` (Radix — focus ring, keyboard nav, checkmarks). The rest of the dashboard uses zero native selects on data pages.
- [x] **P1b — Alert intent semantics.** The 4 service-**load**-error Alerts (collections/documents/ask/analytics) change `intent="destructive"` → `intent="warning"` (matches memory; red is reserved for destructive user actions — the create-error Alert + ConfirmDialog stay `destructive`).
- [x] **P2 — polish.** Short page titles matching memory (drop the "RAG " prefix → Collections/Documents/Ask/Analytics); analytics inline `style={}` grid → Tailwind; `DataTable` action column `align:'right'` (collections/documents); Ask "Answer" `<h3>` → `Card.Header`.
- [x] Tests: component tests updated for the Overview page + the `Select` control + the route change; `tsc`/`eslint`/`vitest` green. Re-run the design-critic on the updated screens (design-critic re-score 90/100 SHIP) + live re-verify (all 5 screens navigated in Chrome). CHANGELOG; released as loop-console **v0.21.0** (PR #139, tag `v0.21.0`). Remaining non-blocking coherence item → loop-console #138.

**Dependencies:** M21 (the dashboard being standardized). `[x]`.

**Top risks:**

1. **Route change breaks bookmarks/tests** — moving Collections from `/rag` to `/rag/collections`. *Mitigation:* keep `/rag` as the Overview + a redirect/route for `/rag/collections`; update the existing rag route/sidebar tests in the same commit.

---

## State-of-the-art references

The reference pattern to **copy** (Unbreakable Rule 9) — loopmem is the validated implementation;
these are sibling repos + docs, not cloned peers under `knowledge-base/references/`.

| Peer | License | Why it's here | Supports milestone(s) |
|---|---|---|---|
| `loopscale-data/README.md § 5` (integration pattern) | internal | The 9-step checklist + Level 1→2 graduation — SoT | M10–M20 |
| `loop-console/loopscale-workspace/docs/adding-a-microservice.md` | internal | Edge-wiring guide (dynamic.yml + provisioning) | M15, M18 |
| `loopmem/packages/api/src/server/auth/**` + `app.ts` | internal | Reference auth: scope-hierarchy, `requireScopeOnPrincipal`, `/v1/admin/keys`, fail-closed | M10–M13 |
| `loop-console/loop-console/internal/themory/{broker,admin_client}.go` + `routes/{forward_auth,mcp_resolve}.go` | internal | Model-B broker + 5-arg ForwardAuth + MCP binding | M14, M16, M18 |
| `loop-console/loop-console/tests/e2e/edge_forward_auth_e2e_test.go` | internal | Hermetic edge proof (container upstream) — the #113 pattern | M18 |
| `loop-console/dashboard/src/pages/memory/**` + `internal/routes/{memory_*,api_keys}.go` + `internal/themory/broker.go` | internal | The dashboard UI + read/write BFF + per-tenant broker to **copy** for the rag UI (8-page memory dashboard) | M21 |

---

## Revision protocol

This roadmap is a living document but NOT a freeform scratchpad. To modify:

- **Marking progress:** flip the checkbox in the milestone header (manual Edit on this file). No commit ceremony required.
- **Adjusting a milestone's DoD:** edit in place, note the date in `CHANGELOG.md`.
- **Adding a milestone post-M20:** the integration has outgrown its scope — write a new roadmap revision rather than inflating this one.
- **Removing a milestone:** mark it `~~M17 — [-] {name} (cancelled YYYY-MM-DD — reason)~~` rather than deleting. History matters.

## Unresolved at inception

- **Cross-repo release coordination:** M14/M16/M17/M18 (loop-console) + M15/M19 (loopscale-workspace) run their own `cycle-release`; the looprag-side milestones (M10–M13, M20) run here. The checkbox flip on this file is manual. Confirm the sibling repos' owners/branch-protection before starting M14. Resolve before M14.

Resolve this before starting the milestone it affects.
