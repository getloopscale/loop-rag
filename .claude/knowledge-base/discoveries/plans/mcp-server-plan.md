# Discovery Plan: MCP server for theo-rag (`@usetheo/rag-mcp`)

> **Version 1.1** (2026-06-23 — absorbed `/discover-edge-cases` MUST-FIX EC-1: Q6 Fase-B pivoted to `src/examples/server/*.ts` + `src/inMemory.ts` since the v1.29.0 clone has 0 `.test.ts`; EC-2/EC-3 documentation duties recorded for the blueprint.)
>
> **Version 1.0** — Investigate how to build a production-grade **stdio MCP server** that exposes the theo-rag RAG journeys as Claude tools, by studying (a) the official `@modelcontextprotocol/sdk` at the **stable v1.29.0** API (the HOW: `McpServer` + `registerTool` + `StdioServerTransport`) and (b) `r2r/py/r2r/mcp.py` (the WHAT: a mature RAG product's MCP tool surface, SDK delegation, and citation formatting). Output blueprint enables M6 to decide the exact tool set, result shapes (citations + `confidence`), error mapping, dependency footprint, test strategy, and Claude-connection config.

**Slug:** `mcp-server`
**Owner:** paulohenriquevn
**Created:** 2026-06-23
**Time budget:** 3h (mcp-typescript-sdk: 2h, r2r: 1h — breakdown in ADR D1)

## Context

theo-rag has shipped a hardened RAG engine across M0 (`self_check`→`confidence`), M1 (`corrective`), M2 (eval harness), M4 (filter parity), M5 (privacy-first analytics), but has **no MCP surface** — the one interface that lets an LLM agent use it as a tool. The user's goal is to validate the whole system with real content via Claude (upload docs → ask → citations + confidence + analytics). ROADMAP.md § M6 declares the milestone: a stdio MCP server over the zero-dep `@usetheo/rag-sdk`, with **one new runtime dep** `@modelcontextprotocol/sdk` (subject to `/deps-audit` per Unbreakable Rule 9). This discovery de-risks the build: MCP is new to this codebase, and the official SDK's repo HEAD is a `2.0.0-alpha` multi-package layout that diverges from the stable v1.x single-package API we will actually depend on — a version trap that must be mapped before any code. Architecture boundaries that any borrowed pattern must respect: `.claude/rules/architecture.md` (DIP at the composition root — the SDK client is injected, not hard-wired) and `.claude/rules/testing.md` (unit tests mock the boundary; the MCP tool↔SDK seam is the unit boundary).

## Objective

Produce a blueprint that lets M6's `/to-plan` decide, with citations: the exact tool set + each tool's Zod input schema + result content shape (text vs structured, how citations + `confidence` are surfaced), the import path that avoids dragging the SDK's HTTP-transport transitive deps into our runtime, the error-mapping contract (no secret leak), the unit-test pattern for MCP tools, and the `.mcp.json` connection config.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated (mcp-typescript-sdk vs r2r MCP design)
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/mcp-typescript-sdk/` (at tag **v1.29.0**) | `src/server/mcp.ts`, `src/server/stdio.ts`, `package.json` (exports map + deps) | The official SDK API we depend on — the HOW of registering tools + stdio transport |
| `.claude/knowledge-base/references/r2r/` | `py/r2r/mcp.py` | A mature RAG product's MCP server — the WHAT: tool surface, SDK delegation, citation formatting |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `mcp-typescript-sdk/` at HEAD (`2.0.0-alpha`) | We depend on stable **v1.29.0**, not the alpha multi-package split — citing the alpha would mislead M6 |
| `mcp-typescript-sdk/src/server/streamableHttp.ts`, `sse.ts`, `express.ts`, `src/client/` | We build a **stdio server**, not an HTTP transport or a client |
| `mcp-typescript-sdk/src/server/auth/` | OAuth flows are for HTTP transports; stdio inherits the parent process trust boundary |
| `anythingllm/server/utils/MCP/` | anythingllm is an MCP **client/host** (consumes servers), not a server — wrong side of the protocol for our build |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** mcp-typescript-sdk (v1.29.0): 2h; r2r: 1h.

**Rationale:** the SDK is the API we link against — deepest dive (signatures, exports map, transitive-dep footprint). r2r is design prior art — a single 150-line file, 1h is ample.

**Alternatives considered:** equal split (rejected — r2r's mcp.py is tiny); SDK-only (rejected — r2r is the only RAG-specific tool-design prior art available).

**Stop condition — per question:** if Fase A returns empty after 3 query-variant retries, mark BLOCKED with reason "Fase A exhausted"; continue. **Per project:** budget exhausted → remaining questions BLOCKED with reason "budget exhausted". Never fabricate Fase B answers (Unbreakable Rule 3).

**Consequences:** the halt-loop surfaces blocked questions explicitly; they become next-discovery seed.

### D2 — Investigation depth

**Decision:** Read the SDK's `mcp.ts`/`stdio.ts` signatures + JSDoc end-to-end (not full bodies — the SDK internals are out of scope; we are consumers); Read r2r's `mcp.py` fully (it is small).

**Rationale:** we consume the SDK's public API, so signatures + the exports map are what matter; we borrow r2r's design, so its full file matters.

**Consequences:** the blueprint cites public API shape + design intent, not SDK implementation internals — matching how M6 will actually use it.

### D3 — Pin to stable v1, not repo HEAD

**Decision:** all SDK citations are taken at the **v1.29.0** tag (`git switch --detach v1.29.0` applied to the clone), never at HEAD.

**Rationale:** the published `@modelcontextprotocol/sdk@latest` is 1.29.0 (single package, `./server` subpath, MIT); repo HEAD is `2.0.0-alpha` (split `@modelcontextprotocol/server`/`core`/`client`, Apache-2.0). M6 depends on the stable line.

**Alternatives considered:** depend on the 2.0 alpha (rejected — alpha = unstable API + breaking-change churn; Rule 1 95% confidence forbids building on a moving alpha).

**Consequences:** the blueprint's API citations are stable; if/when 2.0 ships GA, a follow-up discovery re-evaluates the migration.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad map) | Fase B (deep Read) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How is a stdio MCP server constructed AND run/connected in v1.29.0 — `McpServer` ctor, `registerTool`, `StdioServerTransport`, `server.connect()`, the import subpath, and the `bin`/run story a host invokes? | tools | `mcp-typescript-sdk` | SKIP (signatures located: `src/server/mcp.ts:72,1052,111`, `src/server/stdio.ts:12`); Read `package.json` exports for the subpath | Read `connect` + `StdioServerTransport` ctor + the `exports` map; capture how a server process is started (the runnable/bin artifact) | Runnable server skeleton (ctor → registerTool ×N → `connect(new StdioServerTransport())`) + exact import subpath + the build/run story, with `path:line` citations |
| Q2 | What is the `registerTool` callback contract — `inputSchema` shape (ZodRawShape), the return value (`{ content: [...] }`), and how an error is signalled (`isError`)? | techniques | `mcp-typescript-sdk` | `grep -nE "ToolCallback|CallToolResult|isError|content:" src/server/mcp.ts src/types.ts` | Read `ToolCallback` type + `CallToolResult`/`content` type + error path | Callback type signature + result content schema + error-signalling convention, with citations |
| Q3 | What runtime deps does `@modelcontextprotocol/sdk@1.29.0` pull, and does importing only `./server` (stdio) avoid loading express/hono/jose at runtime? What is the transitive CVE-audit surface? | deps | `mcp-typescript-sdk` | Read `package.json` `dependencies` + `exports`; `grep -rn "import .*express\|from 'hono'\|require('express')" src/server/stdio.ts src/server/mcp.ts` | Read stdio.ts + mcp.ts import headers to confirm they do NOT import the HTTP transports | Dependency list + verdict on whether stdio path is import-isolated from express/hono + `/deps-audit` seed list |
| Q4 | What tool surface does a mature RAG MCP server expose, and does it expose write (ingest/create) tools or only read (search/rag)? How does it delegate to the SDK? | techniques | `r2r` | SKIP (file located: `py/r2r/mcp.py`) | Read `mcp.py` fully — enumerate `@mcp.tool()` fns, their args, SDK calls, and what they return | Tool inventory (name → args → SDK call → return) + the read-only-vs-write design decision + our justified divergence, with citations |
| Q5 | How are tool results formatted for LLM consumption — does r2r return plain text or structured data, and how are citations rendered? | techniques | `r2r` | `grep -nE "def format_search_results_for_llm|id_to_shorthand|return" py/r2r/mcp.py` | Read `format_search_results_for_llm` + `id_to_shorthand` | Result-shaping pattern (text content + inline citation shorthand) → our `ask`/`retrieve` result design, with citations |
| Q6 | How does a v1.29.0 MCP server get unit-tested without a live client — is there an in-memory transport or a documented test pattern? | tests | `mcp-typescript-sdk` | Read `src/inMemory.ts` (`InMemoryTransport.createLinkedPair()`) + `src/examples/server/toolWithSampleServer.ts` (+ siblings) for real `registerTool` usage. **NOTE (EC-1):** the v1.29.0 clone has 0 `.test.ts` files — do NOT search for them; use the example servers + inMemory.ts instead. | Read `inMemory.ts` linked-pair API + the example server's registerTool wiring | **Recommended (KISS):** call the tool callback directly against a fake SDK client (no transport) — the unit boundary is the tool↔SDK seam. **Alternative (documented):** `InMemoryTransport.createLinkedPair()` for an end-to-end client↔server seam. With citations. |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6 (unit-test pattern) | Covered |
| Dependencies | Q3 | Covered |
| Tools | Q1 (construct + run + connect the stdio server — the runnable artifact + import subpath + bin story) | Covered |
| Techniques | Q2 (callback contract), Q4 (tool surface design), Q5 (result/citation formatting) | Covered |

**Coverage: 4/4 corners covered (100%)** — each corner 1–3 questions (budget: 6 total, max 3/corner, min 1/corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | declared reference path exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | ≥ 1 hotspot OR 3 retries | Mark Qx BLOCKED "Fase A exhausted", continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Version-pin guard | every `mcp-typescript-sdk` citation is at v1.29.0 (not HEAD/alpha) | Re-pin via `git switch --detach v1.29.0`; re-cite |
| Before promising complete | all 4 corners populated | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 6 research questions answered OR explicitly BLOCKED with reason
- [ ] Every citation resolves to a real path in `.claude/knowledge-base/references/` at the pinned version
- [ ] Blueprint has: tool inventory, per-tool Zod input + result shape, error-mapping contract, dependency footprint + import-isolation verdict, unit-test pattern, `.mcp.json` config
- [ ] ≥ 1 ADR (expected: tool-set scope read+write vs read-only; result shape text vs structured; dep-import isolation)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated citations, ≥ 1 ADR. Thresholds per `/discover-confidence`.
