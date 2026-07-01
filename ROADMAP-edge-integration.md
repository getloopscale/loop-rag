# ROADMAP — looprag → LoopScale platform edge (Level 2, Model B per-tenant)

> **Second roadmap for looprag.** The first (`ROADMAP.md`) delivered RAG answer
> quality (M0–M9, complete). This one delivers **platform integration**: graduating
> looprag into a tenant-isolated data-plane capability behind the LoopScale unified edge,
> exactly like `loopmem` (the reference implementation). Milestones are prefixed
> **`E`** (Edge) — NOT `M` — so the two roadmaps never collide on `milestone_id`
> (single-flip traceability invariant, `cycle-roadmap § Hard gates`). Drive with
> `/auto-plan E<N>` (or the cycle skills manually) + `--roadmap ROADMAP-edge-integration.md`
> for the post-release checkbox flip.

## Vision

Any LoopScale customer can call looprag's `retrieve`/`ask` (and drive it via the platform
MCP) through the **same unified edge** as loopmem — with a single `loopscale_live_*`
key, per-tenant isolation enforced end-to-end, and **zero trust of the request body
for identity**. looprag stays a bounded, measurable RAG primitive; the edge + a
Model-B broker in loop-console transparently swap the customer key for a per-tenant
`rag_live_*` key, and looprag enforces scope per verb.

## North-star metric

A hermetic ForwardAuth e2e (`make e2e-edge`) is **green**: through the real Traefik
edge, tenant B writes a document, tenant A **cannot** read it, tenant B **can**, and a
no-credential request is denied **at the edge** (401). Until that job passes, the
integration is not done.

## The contract (source of truth — do not re-derive)

- Pattern + 9-step checklist: `loopscale-data/README.md § 5` (this repo's parent workspace).
- Edge-wiring guide: `loop-console/loopscale-workspace/docs/adding-a-microservice.md` (Level 1 → Level 2).
- Reference implementation to COPY: `loopmem/packages/api/src/server/auth/**` + `app.ts`; broker at `loop-console/internal/themory/{broker,admin_client}.go`; ForwardAuth at `loop-console/internal/routes/forward_auth.go`; edge at `loopscale-workspace/dev/traefik/dynamic.yml` + `dev/memory-up.sh`.

The **6 inviolable invariants** (`loopscale-data/CLAUDE.md`) are the review checklist for
every milestone: (1) CWE-441 both halves; (2) `workspace_id == tenant_id`; (3) resolve
a Principal, never trust the body; (4) per-verb scope enforcement; (5) fail-closed; (6)
prove isolation through the REAL edge.

## Current state (gap, 2026-07-01)

looprag already satisfies **invariant 2** (workspace_id tenancy, from `ROADMAP.md` M4)
and **invariant 5** (fail-closed `bearerAuth` → 401). What is missing: a **scopes
model** (invariant 3 is partial — Principal has `workspaceId`/`role` but no `scopes`),
**per-verb enforcement** (invariant 4 — data routes are ungated post-auth), the
**admin mint surface** the broker calls, the **loop-console Model-B broker + edge
wiring**, and the **hermetic proof** (invariant 6). Model B means looprag does NOT
trust `X-Remote-*` headers — the edge injects a minted `Authorization` and looprag
resolves it like any bearer key (this is why the module-side change is scopes + guards,
not an edge-header trust path).

## Sequencing rationale

The looprag foundation (scopes → per-verb → mint) unblocks the loop-console broker,
which unblocks the edge wiring, which (with per-verb) unblocks the hermetic proof. The
proof is the keystone. MCP-proxy + BFF + dogfood are value-adds gated on the broker/edge
being live. A capability is **NOT done** until E1 (CWE-441 data half) + E2/E4 (mint) +
E8 (proof) exist — shipping the edge without per-verb + proof is the `loopmem #77`
gap; do not repeat it.

---

## E0 — [ ] Scopes foundation (`Principal.scopes` + `rag:` scope hierarchy)

**Objective:** Give looprag a first-class scopes model. Add a `scopes` column (JSONB
array) to the `api_keys` table; add `scopes: string[]` to the `Principal` type; resolve
scopes in the api-key verifier; define the scope hierarchy `scope-hierarchy.ts` with
`SCOPE_IMPLIES = { 'rag:platform-admin': ['rag:admin'] }` (platform-admin implies ONLY
admin — never a data scope) and a `scopeSatisfies(granted, required)` helper. Closes
invariant 3 (Principal now carries scopes).

**Why now:** Every downstream milestone (per-verb guards, mint, broker) depends on a
scope on the Principal. Today `Principal` is `{workspaceId, userId, role}` with no
scopes (`packages/api/src/server/auth/auth-verifier.ts`), so there is nothing to enforce.
Mirrors `loopmem/packages/api/src/server/auth/scope-hierarchy.ts`.

**Definition of Done:**
- [ ] `api_keys.scopes` column (JSONB `string[]`, non-destructive migration: nullable → backfill legacy keys to full data scopes → keep nullable-tolerant read).
- [ ] `Principal.scopes: string[]` populated by the api-key verifier from the resolved key.
- [ ] `scope-hierarchy.ts`: `scopeSatisfies` + `SCOPE_IMPLIES` (`rag:platform-admin ⊇ rag:admin` ONLY). Unit test: `platform-admin` does NOT satisfy `rag:read|write|delete`.
- [ ] Legacy/env-key path (`LOOPKNOWLEDGE_API_KEY`) resolves to a full-scope Principal (backward-compatible single-tenant dev).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** none (builds on the existing `api_keys` + `Principal` from ROADMAP.md M4).
**milestone_id:** `E0`
**New risks:** (1) Backfill leaving existing keys scope-less → 403 everywhere — mitigated by backfilling legacy keys to the full data-scope set + a nullable-tolerant reader that treats absent scopes as full-data (never platform-admin). (2) Scope-string typos — mitigated by a central `RAG_SCOPES` const + the scope×verb test in E1.

---

## E1 — [ ] Per-verb scope enforcement (CWE-441 data half)

**Objective:** Mount `requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on
**every** data route — collections, documents, retrievals, answers, chunks, elements,
analytics — reads gate on `:read`, writes on `:write`, deletes on `:delete`. Add a
scope×verb contract test proving a read-only key cannot write and a `rag:platform-admin`
key is 403 on every data verb. This is the **data-plane half of CWE-441** and the
non-negotiable core of the integration.

**Why now:** Today any authenticated member with a workspace key can read/write/delete
any resource in their workspace — data routes have zero scope gates
(`handlers/{collections,documents,retrievals,answers,chunks,elements}.ts`). Without this,
the minted per-tenant key's scopes are meaningless. Mirrors `loopmem`
`requireScopeOnPrincipal` + the per-route mount in `app.ts`.

**Definition of Done:**
- [ ] `requireScopeOnPrincipal(required)` middleware (403 `INSUFFICIENT_SCOPE` when `!scopeSatisfies`).
- [ ] EVERY data route gated per verb: GET → `rag:read`, POST/PATCH → `rag:write`, DELETE → `rag:delete`; retrievals/answers (read-like) → `rag:read`; ingest/upload → `rag:write`.
- [ ] Scope×verb contract test: read-key → 403 on write/delete; write-key → 200 on write, 403 on delete; `rag:platform-admin` → 403 on ALL data verbs; full-scope key → 200 everywhere.
- [ ] Never blanket-deny — a `rag:read` key still reads. Per-verb, not all-or-nothing.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0 (needs `Principal.scopes` + `scopeSatisfies`).
**milestone_id:** `E1`
**New risks:** (1) Missing a route → a gap in the CWE-441 wall — mitigated by an enumerating test that asserts every mounted data path has a scope guard (fail if a new route is added ungated). (2) Over-gating a read as write → breaks read-only keys — mitigated by the scope×verb matrix test.

---

## E2 — [ ] Admin mint surface (`POST /v1/admin/keys` for the broker)

**Objective:** Provide the per-tenant key-mint endpoint the loop-console broker calls:
`POST /v1/admin/keys` (gated `rag:admin`) that mints a `rag_live_*` key bound to a
given `workspace_id` with a given scope set, plus rotate/revoke, plus a one-time
bootstrap-token path for provisioning the first `rag:platform-admin` key. Enforce
anti-escalation: a caller may NOT mint `rag:platform-admin` unless it already holds it.

**Why now:** Model B's broker (E4) mints a per-tenant key by calling this endpoint with
its `rag:platform-admin` credential. looprag has an api-keys handler but not this
mint contract (workspace-targeted, scope-parameterized, anti-escalation). Mirrors
`loopmem` `/v1/admin/keys` + `admin-keys-platform.test.ts`.

**Definition of Done:**
- [ ] `POST /v1/admin/keys` (auth `rag:admin`) → mints `rag_live_*` for `{workspace_id, scopes}`; returns the key once (hash stored).
- [ ] Anti-escalation: minting `rag:platform-admin` requires the caller to hold `rag:platform-admin` (else 403).
- [ ] `POST /v1/admin/keys/:id/rotate` + `/revoke`; `GET /v1/admin/keys` (tenant-scoped list).
- [ ] Bootstrap-token path (`LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN`) mints the first platform-admin key, single-use/documented.
- [ ] Contract test: platform-admin key mints a per-tenant `rag:read,write,delete` key bound to workspace X; that key resolves to Principal{workspaceId: X, scopes:[…]}; cross-tenant mint isolation.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0 (scopes model).
**milestone_id:** `E2`
**New risks:** (1) Privilege escalation via mint — mitigated by the anti-escalation guard + a test that a `rag:admin` (non-platform) key CANNOT mint `rag:platform-admin`. (2) Bootstrap token left enabled — mitigated by single-use/documented-rotation + a review check.

---

## E3 — [ ] Fail-closed multi-tenant hardening (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`)

**Objective:** Verify + harden the fail-closed multi-tenant mode: with
`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true`, a missing/unresolvable/revoked credential returns
`401` (never a privileged default Principal), and an auth-backend outage returns `503`
(never a silent fallthrough). Add the fail-closed test matrix mirroring loopmem.

**Why now:** looprag's `bearerAuth` is already mostly fail-closed (401 on missing/invalid
when auth configured), but the explicit multi-tenant `REQUIRE_CREDENTIAL` env + the
503-on-backend-unavailable path + the env truthiness parsing need to be verified against
the loopmem contract (`middleware-fail-closed.test.ts`) so the edge deployment is
provably safe. Closes invariant 5 to the reference bar.

**Definition of Done:**
- [ ] `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` (truthy = `true`/`1`) → missing credential = 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer`.
- [ ] Auth-backend (pg) unavailable during `resolvePrincipal` → 503 `SERVICE_UNAVAILABLE`, never a default Principal.
- [ ] Dev mode (no pool + no key) default-Principal path is UNREACHABLE when `REQUIRE_CREDENTIAL=true`.
- [ ] Fail-closed test matrix: no-verifier+require → 401; verify-only verifier+require → 401; env parsing (`true`/`1` only).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** E0.
**milestone_id:** `E3`
**New risks:** (1) A code path that collapses to the dev default Principal under `REQUIRE_CREDENTIAL` — mitigated by an explicit test asserting 401 (not a default) on every unresolvable path.

---

## E4 — [ ] Model-B broker + ForwardAuth wiring (loop-console)

**Objective (repo: loop-console):** Add `internal/rag/{admin_client,broker}.go` (copy of
`internal/themory/*`): an `AdminClient` holding `rag:platform-admin` that mints per-tenant
keys via looprag's `POST /v1/admin/keys` (E2), and a `Broker` with an LRU cache +
singleflight + fail-closed (no fallback to the master key on error). Add config
`RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY`. Wire `routes.NewForwardAuthHandler(resolve,
ragBroker, AccountOwnsTenant, "rag:read", logger)` at a DISTINCT path
`/internal/authz/forward-rag`. The broker mints with the **consumer's own scopes**
(least-privilege intersection), never a superset.

**Why now:** This is the cloud half of CWE-441(a): the edge's forward-auth middleware
calls this handler, which validates the customer `loopscale_live_*`, mints a per-tenant
`rag_live_*` (via E2), and returns it as the `Authorization` header — so looprag never
sees the customer key. Mirrors `loop-console/cmd/main.go` themory wiring +
`internal/themory/broker.go`.

**Definition of Done:**
- [ ] `internal/rag/admin_client.go` (`MintKey(ctx, workspaceID, name, scopes)` → `POST /v1/admin/keys`); platform key never on the data path.
- [ ] `internal/rag/broker.go` (`KeyForTenantScoped` with LRU + singleflight + fail-closed, scopes = `intersect(want, allowed)`).
- [ ] `config.go`: `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY` (validate: base-url set ⇒ admin-key required in prod).
- [ ] `cmd/main.go`: construct broker + register `NewForwardAuthHandler` at `/internal/authz/forward-rag`; refuse to start on broker construction error.
- [ ] Go unit tests: mint least-privilege (read-key → mints `[rag:read]` only), singleflight coalescing, fail-closed on mint error.
- [ ] loop-console CHANGELOG; loop-console review green.

**Dependencies:** E2 (looprag mint endpoint must exist for the broker to call).
**milestone_id:** `E4`
**New risks:** (1) Broker leaking the platform-admin key onto the data path — mitigated by the structural AdminClient/Client separation (copy themory's NIST AC-5/6 split) + a test the minted key ≠ platform key. (2) Minting a scope superset — mitigated by the `intersect(want, allowed)` + a least-privilege test.

---

## E5 — [ ] Edge wiring (loopscale-workspace)

**Objective (repo: loopscale-workspace):** Graduate looprag's edge route from Level 1 to
Level 2. In `dev/traefik/dynamic.yml`: `rag-edge` router (rule `/v1/rag`) with TWO
middlewares — `forward-auth-rag` (forwardAuth → `http://loop-console:13002/internal/authz/forward-rag`,
`authResponseHeaders: ["Authorization"]`) + `rag-rewrite` (`/v1/rag/(.*)` → `/v1/$1`) —
and a `looprag-host` service (→ `host.docker.internal:<port>`). Add `RAG_BASE_URL` +
`RAG_PLATFORM_ADMIN_KEY` to the loop-console service env in `compose.yaml`. Add
`dev/rag-up.sh` (copy of `dev/memory-up.sh`) to provision the `rag:platform-admin` key.
Add the `check-compose.sh` drift-guard.

**Why now:** This is where the customer key is actually stripped + swapped for the minted
key at the real edge. Without it, the broker (E4) is unreachable. Mirrors
`loopscale-workspace/dev/traefik/dynamic.yml` (memory-edge) + `dev/memory-up.sh`.

**Definition of Done:**
- [ ] `dynamic.yml`: `rag-edge` router + `forward-auth-rag` + `rag-rewrite` + `looprag-host` service.
- [ ] `compose.yaml`: loop-console service gets `RAG_BASE_URL` + `RAG_PLATFORM_ADMIN_KEY`.
- [ ] `dev/rag-up.sh`: mints/exports `RAG_PLATFORM_ADMIN_KEY` against looprag's bootstrap token; recreates traefik (single-file bind-mount + `watch:true` misses inode changes — documented caveat).
- [ ] `dev/check-compose.sh`: drift-guard asserting the `rag-edge` router + `forward-auth-rag` + `host.docker.internal:<port>`.
- [ ] Manual smoke (documented): no key → 401 at edge; `loopscale_live_*` → 200 with a minted key differing from the client key.
- [ ] loopscale-workspace CHANGELOG; review green.

**Dependencies:** E4 (the forward-rag handler must exist for the middleware to target).
**milestone_id:** `E5`
**New risks:** (1) Traefik not picking up the new middleware (inode bind-mount caveat) — mitigated by the documented recreate-traefik step in `rag-up.sh`. (2) Wrong forward-auth path → silent open route — mitigated by the drift-guard + the E8 hermetic test.

---

## E6 — [ ] MCP proxy end-to-end via the unified edge (loop-console gateway)

**Objective (repo: loop-console):** Expose looprag's MCP tools (from `ROADMAP.md` M6,
`looprag-mcp`) through the platform's unified MCP gateway with per-tenant scoping.
Add the `rag` MCP capability binding in `cmd/main.go` (`Minter: ragBroker`,
`RequiredScope: "rag:read"`, `ScopeTools: {rag:read → [retrieve, ask, list_collections,
…], rag:write → [ingest_document, create_collection, …], rag:delete → [delete_document,
…]}`) so a customer's `loopscale_live_*` scope maps to the exact allowlist of rag tools, driven
by the same minted per-tenant key.

**Why now:** This is the "proxy/mcp" half of the ask: the platform MCP should drive
looprag's tools the way it drives memory's (`loop-console` `mcp_resolve.go` maps
`memory:read → [recall, …]`). Reuses the generic MCP resolve handler — just a binding +
scope→tool map. Delivers Claude-drivable, per-tenant, edge-scoped RAG.

**Definition of Done:**
- [ ] `MCPCapabilityBinding["rag"]` in `cmd/main.go`: `Minter`, `RequiredScope`, `ScopeTools` map covering every looprag-mcp tool, each under the correct data scope.
- [ ] A `rag:read`-scoped key exposes ONLY read tools via MCP; `rag:write` adds write tools; platform-admin exposes none (data-scope-gated).
- [ ] Go test: scope→tool allowlist correctness (read scope → no write tool leaks).
- [ ] The MCP call path uses the minted per-tenant key (workspace-scoped) — no cross-tenant tool execution.
- [ ] loop-console CHANGELOG; review green.

**Dependencies:** E4 (needs the broker/minter).
**milestone_id:** `E6`
**New risks:** (1) A write tool exposed under `rag:read` → privilege leak — mitigated by the scope→tool allowlist test. (2) Tool drift when looprag-mcp adds a tool — mitigated by a test that every advertised MCP tool appears in exactly one scope bucket.

---

## E7 — [ ] BFF dashboard read routes (loop-console)

**Objective (repo: loop-console):** Add `/v1/dashboard/rag/*` BFF read routes so the LoopScale
dashboard can render aggregated, workspace-scoped rag data (collections, recent
retrievals/answers volume, the M5 analytics summary) using the minted per-tenant key —
mirroring memory's dashboard BFF surface.

**Why now:** loopmem ships a dashboard BFF; parity lets operators/customers see rag
usage in the same console. It reuses the M5 `GET /v1/analytics` summary behind the BFF +
the broker's per-tenant minting. Value-add, gated on the broker being live.

**Definition of Done:**
- [ ] `/v1/dashboard/rag/*` read-only routes (e.g. collections list + analytics summary), workspace-scoped via the minted key.
- [ ] Auth: dashboard session → per-tenant mint → `rag:read` only (no write path via the BFF).
- [ ] Go test: BFF cannot mutate; cross-tenant read isolation.
- [ ] loop-console CHANGELOG; review green.

**Dependencies:** E4.
**milestone_id:** `E7`
**New risks:** (1) BFF exposing a write path — mitigated by read-only route set + a test asserting no mutating verb is mounted under `/v1/dashboard/rag`.

---

## E8 — [ ] Hermetic ForwardAuth e2e — the proof (loop-console) [KEYSTONE]

**Objective (repo: loop-console):** The non-negotiable proof of invariant 6. Add the rag
case to `tests/e2e`: a hermetic (no real network) harness with real Traefik + real
ForwardAuth + real looprag. Two tenants; write as B through the edge; assert A CANNOT
read B's document; assert B CAN read its own; assert a no-credential request is denied at
the edge (401). Wire `make e2e-edge` to run it.

**Why now:** A green unit suite is not enough (`loopscale-data/CLAUDE.md` invariant 6). This
job is the North-star metric — the capability is not "integrated" until it passes.
Mirrors `loop-console/tests/e2e/edge_forward_auth_e2e_test.go` (the #113 pattern) with a
rag router added to `docker-compose.edge.e2e.yaml` + `traefik/dynamic.e2e.yml`.

**Definition of Done:**
- [ ] `tests/e2e/docker-compose.edge.e2e.yaml`: add `looprag-host` service.
- [ ] `tests/e2e/traefik/dynamic.e2e.yml`: add `rag-edge` + `forward-auth-rag` + `rag-rewrite`.
- [ ] `edge_forward_auth_e2e_test.go`: rag case — seed 2 tenants + consumer keys + rag platform-admin key; write as B; A read → not found (isolation); B read → found; no-key → 401 at edge.
- [ ] `make e2e-edge` runs the rag case green in CI (hermetic; no secrets, no real network).
- [ ] Asserts the customer key does NOT reach looprag (minted key differs in workspace/scope).
- [ ] loop-console CHANGELOG; review green.

**Dependencies:** E1 (per-verb enforcement), E4 (broker/ForwardAuth), E5 (edge wiring).
**milestone_id:** `E8`
**New risks:** (1) A "passing" e2e that doesn't actually route through ForwardAuth (mocked) — mitigated by asserting the minted-key ≠ customer-key property + the no-key-401-at-edge case (only real ForwardAuth produces it).

---

## E9 — [ ] Dogfood live in the local-env (loopscale-workspace + looprag)

**Objective (repo: loopscale-workspace):** Prove the whole flow live, in the browser, on
owned infra — `make up-local` + `make rag-up`, then exercise `retrieve`/`ask` (and an
MCP tool) through the real edge with a real `loopscale_live_*` key against the real LLM/Postgres
(no mocks), recording a dogfood evidence file. The loopmem 2026-06-25 live-validation
discipline.

**Why now:** The hermetic e2e (E8) proves correctness in CI; the live dogfood proves the
operator story (provisioning, edge recreate, real provider) actually works end-to-end —
the honesty gate before any "integrated / production" claim (`/dogfood`).

**Definition of Done:**
- [ ] `make up-local` + `make rag-up` bring the platform + looprag up; documented per-role workflow.
- [ ] Live browser/CLI: ingest a doc + `ask` returns a cited answer through the edge with a real key; an MCP tool runs per-tenant.
- [ ] Dogfood evidence file recorded (`knowledge-base/dogfood/evidence/`), anchor scenario = "rag through the unified edge".
- [ ] Honest caveats documented (GHCR `:develop` lag, single-file bind-mount recreate, real provider).
- [ ] loopscale-workspace CHANGELOG; review green.

**Dependencies:** E8.
**milestone_id:** `E9`
**New risks:** (1) "Works on my machine" — mitigated by the documented `make` targets + the evidence file with operator + date (dogfood golden rule).

---

## E10 — [ ] Register the capability + close the loop (loopscale-data + looprag docs)

**Objective:** Register looprag as a graduated Level-2 capability: add its row to the
capabilities table in `loopscale-data/README.md § 1`, and update looprag's `CLAUDE.md` /
`README.md` to point at the integration (like loopmem does). Record the integration
in looprag's CHANGELOG + a decision note.

**Why now:** Step 9 of the checklist. Institutional knowledge: the next capability
(loopcontext, looptrace, …) copies looprag's integration the way looprag copied
loopmem. Undocumented integration rots.

**Definition of Done:**
- [ ] `loopscale-data/README.md § 1` capabilities table lists looprag as Level 2 (Model B), with the edge path `/v1/rag` + the scopes.
- [ ] looprag `CLAUDE.md`/`README.md` point at the edge integration + this roadmap.
- [ ] A short decision note (`knowledge-base/adrs/` or `decisions/`) recording the Model-B choice + the 6-invariant closure.
- [ ] CHANGELOG; review green.

**Dependencies:** E8 (register after the proof passes).
**milestone_id:** `E10`
**New risks:** (1) Docs drifting from the shipped edge path/scopes — mitigated by citing the drift-guard (E5) + the e2e (E8) as the sources of truth the docs mirror.

---

## How to drive this roadmap

- Per milestone: `/auto-plan E<N>` (persists `milestone_id: E<N>` in the plan frontmatter). Cross-repo milestones (E4–E9 touch loop-console/loopscale-workspace) run their cycle in THIS repo's `.claude` methodology but land commits in the sibling repo — annotate the plan's Baseline Context with the target repo.
- `cycle-release` flips `[ ] → [x]` post-merge with `--roadmap ROADMAP-edge-integration.md` (NOT the quality ROADMAP.md).
- The keystone is **E8** — the hermetic ForwardAuth proof. Nothing is "integrated" until it is green.
- loopmem is the reference — **copy it**, do not re-derive (Unbreakable Rule 9).

## Out of scope (explicit)

- **Redesigning looprag's internal RAG pipeline** — the quality roadmap (`ROADMAP.md` M0–M9) is done; this roadmap is integration-only.
- **Account/billing tenancy inside looprag** — the data plane isolates by `workspace_id` and does NOT know about accounts; account tenancy lives only in loop-console (`loopscale-data/CLAUDE.md` invariant 2).
- **Trusting `X-Remote-*` headers / an edge-mode header path** — Model B swaps the key transparently; looprag stays a bearer-auth service (deliberately NOT the header-trust model).
- **A new gateway framework** — reuse loop-console's generic `ForwardAuthHandler` + `MCPResolveHandler`; a new capability is one Go package + config + route entries (Rule 9).
- **Moving looprag into a monorepo with loop-console** — each capability stays its own repo (loopscale-data workspace pattern).

## State-of-the-art references (the pattern to copy)

| Reference | Path | Supports milestone(s) |
|---|---|---|
| Integration pattern (SoT) | `loopscale-data/README.md § 5` | E0–E10 |
| Edge-wiring guide | `loop-console/loopscale-workspace/docs/adding-a-microservice.md` | E5, E8 |
| Reference module auth | `loopmem/packages/api/src/server/auth/**` + `app.ts` | E0, E1, E2, E3 |
| Model-B broker | `loop-console/internal/themory/{broker,admin_client}.go` | E4 |
| ForwardAuth handler | `loop-console/internal/routes/forward_auth.go` + `cmd/main.go` | E4, E6 |
| Edge dynamic config + provisioning | `loopscale-workspace/dev/traefik/dynamic.yml` + `dev/memory-up.sh` | E5, E9 |
| Hermetic edge e2e (#113) | `loop-console/tests/e2e/edge_forward_auth_e2e_test.go` | E8 |
| MCP capability binding | `loop-console` `mcp_resolve.go` (memory scope→tools) | E6 |
