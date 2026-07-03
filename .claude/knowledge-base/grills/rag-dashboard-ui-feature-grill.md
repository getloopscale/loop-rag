---
slug: rag-dashboard-ui
generated_by: roadmap-feature
date: 2026-07-02
status: completed
target_roadmap: ROADMAP-edge-integration.md
new_milestone_id: M21
---

# Feature grill — rag-dashboard-ui

## Q1 — What is this feature and why NOW?

A **full RAG management dashboard UI** in the theo-cloud dashboard — create/list/delete collections,
upload/list/status/delete documents, ask (query → cited answer), and view analytics — so an end
user can operate theo-rag **from the theo-cloud UI**, not only via SDK/API/curl.

**Why now:** the edge integration (M10–M20 + the #60/#61 security hardening) made theo-rag fully
integrated at the *data-plane + edge + BFF-backend + MCP* level, but there is **no user-facing UI**
(`dashboard/src/pages/rag/` does not exist; zero rag API call-sites in the frontend). The `memory`
capability has a complete 8-page dashboard; rag has none. The integration is not *usable by a human*
until the UI exists.

## Q2 — Write posture (BFF/scope)

**IDENTICAL to theo-memory** (user decision). Verified how memory does it:
- memory's dashboard has read **and write** actions — e.g. `DELETE /v1/dashboard/memory/forget/:id`
  via `useMutation` + a `ConfirmDialog` (`dashboard/src/pages/memory/entities.tsx:76-99`).
- the memory BFF/broker mints **read + write** for the browser session (`internal/routes/api_keys.go`
  grants `memory:read` + `memory:write`; `internal/themory/broker.go` is the per-tenant minter).

So M21 extends the rag BFF from the M17 **read-only** (`GET /collections`, `GET /analytics`, mints
`rag:read`) to **read+write+delete** per-tenant for dashboard sessions, exactly mirroring memory.

## Q3 — Definition of done (screens + backend)

Four screens (mirroring memory's page pattern) + the write BFF + the broker scope change:
1. **Collections** — create / list / delete.
2. **Documents** — upload/ingest (async, with status) / list / delete.
3. **Ask / Playground** — query → cited answer with sources.
4. **Analytics** — usage / cost / latency (the M5 summary the read-only BFF already exposes).

## Q4 — Top 2 NEW risks

1. **BFF write posture** — a dashboard session that mints `rag:write`/`rag:delete` means a compromised
   browser token can mutate data. *Mitigation:* mirror theo-memory's proven read+write dashboard
   broker exactly (short-lived JWT, workspace-scoped minted key, `ConfirmDialog` on destructive
   actions); the 6 data-plane invariants still hold on every BFF write route (Principal-resolved,
   per-verb scope, fail-closed, workspace-isolated).
2. **Async ingestion UX** — document upload → embedding is asynchronous (pg-boss worker); the UI must
   surface ingestion status/errors, not a fake "done". *Mitigation:* reuse theo-rag's existing
   document status model + poll, mirroring the memory dashboard's async patterns.

## Dependencies

M17 (the read-only dashboard BFF backend to extend) + M20 (the capability registered/graduated).

## Roadmap target

`ROADMAP-edge-integration.md` as **M21** (the "RAG in theo-cloud" story; M14/M16/M17 are already
`theo-cloud — native`). User confirmed (not a new ROADMAP-v2).
