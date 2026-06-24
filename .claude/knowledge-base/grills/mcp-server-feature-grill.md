---
slug: mcp-server
generated_by: roadmap-feature
new_milestone_id: M6
date: 2026-06-23
status: completed
---

# Roadmap feature grill — mcp-server (M6)

## Q1 — What is this feature and why NOW?

A thin **MCP server** (`@usetheo/rag-mcp`, stdio transport, official `@modelcontextprotocol/sdk`)
exposing the theo-rag journeys as Claude tools (`create_collection`, `ingest_document`,
`retrieve`, `ask` with citations + `confidence`) over the zero-dep `@usetheo/rag-sdk` → REST API.

**Why now:** the engine is hardened (M0/M1/M2/M4/M5) but has **no MCP surface** — the interface
that lets an LLM agent actually *use* it as a tool. It is the enabler for the user's stated goal:
validate the whole system with real content (upload docs → ask → citations + confidence +
analytics) the way the primary consumer (an LLM) will use it in production. User-requested
(2026-06-23).

## Q2 — Dependencies (which milestones must be [x] first)?

M0 (self_check) + M1 (corrective) — the `ask` tool surfaces the `confidence` verdict they produce —
plus the API/SDK surface they ride on. All `[x]`. Independent of M3 (web fallback, deferred).

## Q3 — Definition of Done

See ROADMAP.md § M6 (6 bullets): new `@usetheo/rag-mcp` package (stdio MCP server, tools with Zod
schemas); tools delegate to the injected SDK client (DIP), env-only config; `ask` returns
citations + `confidence`, typed error mapping (no secret leak); `.mcp.json` example + README
quickstart; unit + contract tests against a fake SDK client; `/deps-audit` PASS on the MCP SDK +
`pnpm -r` green + CHANGELOG + `/review` READY_TO_MERGE.

## Q4 — Top 2 NEW risks

1. New external runtime dep `@modelcontextprotocol/sdk` (CVE/maintenance/breaking-change) →
   mitigated by `/deps-audit` + pinned version + thin DIP adapter (blast radius = one package).
2. MCP server needs API base URL + key → credential/secret-leak risk → mitigated by env-only
   config, never logging the key, typed error mapping that omits secrets.

## Out-of-scope cross-check

No overlap with the 3 documented out-of-scope items (LangGraph; agentic multi-tool RAG;
standalone retrieve-on-demand router). MCP server is a transport/adapter, not an orchestration
framework. No removal needed.

## SOTA delta

Reference peer for the discover phase: official `@modelcontextprotocol/typescript-sdk` (to be
cloned into `knowledge-base/references/` during `/discover-plan` if not already present).
