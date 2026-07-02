# CLAUDE.md — looprag

The **looprag** module of the LoopScale platform.

> This file currently carries the platform-integration pointer below; add project-specific
> rules/contract above this line as the module matures.

## Edge integration status — Level 2 (Model B), graduated

looprag is a **graduated Level-2 (Model B) data-plane capability** behind the unified LoopScale edge:

- **Edge path:** `/v1/rag/*` (ForwardAuth mints a per-tenant `rag_live_*` key; the customer key never reaches this service).
- **Per-verb scopes:** `rag:read` / `rag:write` / `rag:delete` on every data route (`requireScopeOnPrincipal`), `rag:admin` for the key lifecycle; `rag:platform-admin` implies **only** `rag:admin` (never a data scope — least privilege, anti-escalation).
- **All 6 inviolable invariants closed** (`loopscale-data/CLAUDE.md § invariants`) — the rationale + the file:line closure map is **[ADR 0005 — Model-B Level-2 graduation](.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md)**.
- **The full milestone story** (M10–M20: scopes → per-verb → mint → fail-closed → broker → edge → MCP → BFF → hermetic e2e → dogfood → this registration) is in **[`ROADMAP-edge-integration.md`](./ROADMAP-edge-integration.md)**.

## Integrating with the LoopScale platform (local live-test)

This is a module of the LoopScale platform. To develop it against the **live platform** and — if it
exposes an HTTP API — wire it into the unified edge as a capability (the way `loopmem` is
`/v1/memory`), use the local-env umbrella in **loopscale-workspace**.

**Start here → `loopscale-workspace/docs/README.md`**
(repo `getloopscale/loopscale-workspace`; local sibling: `../../loop-console/loopscale-workspace`).

Read in order:

1. `docs/local-env-system-design.md` — where this module fits (a data-plane capability behind the Traefik edge; the engine is k8s-native and lives in the cloud).
2. `docs/ONBOARDING.md` — `make up-local` + `make memory-up` to bring the platform up and live-test in the browser. Per-role workflows + troubleshooting.
3. `docs/adding-a-microservice.md` — expose this module at the edge: **Level 1** (edge route, ~10 min, loopscale-workspace only) → **Level 2** (per-tenant Model B isolation, across loopscale-workspace + loop-console + this module's auth contract). **loopmem is the reference implementation — copy it.**

Honest notes from the live validation (2026-06-25/26): run the control-plane with `make up-local`
(GHCR `:develop` is behind the current source); the LLM/provider is always the **real** API (no
mock); after editing `loopscale-workspace/dev/traefik/dynamic.yml` recreate traefik (single-file bind
mount + `watch:true` misses inode changes).
