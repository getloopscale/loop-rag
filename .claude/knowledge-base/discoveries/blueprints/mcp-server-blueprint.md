# Blueprint: MCP server for theo-rag (`@usetheo/rag-mcp`)

> Technical blueprint for M6 — a stdio MCP server that exposes the theo-rag RAG journeys as Claude tools, built on the official `@modelcontextprotocol/sdk` **v1.29.0** and delegating to the zero-dep `@usetheo/rag-sdk`. Answers all 6 research questions in `mcp-server-plan.md` with verified citations. Produced 2026-06-23.

## Context

theo-rag is an API + SDK + library with **no MCP surface**. The user's goal is to validate the whole system with real content via Claude (upload docs → ask → citations + confidence + analytics). This blueprint de-risks the build by pinning the exact stable SDK API (the repo HEAD is a `2.0.0-alpha` that diverges — see ADR D5), the tool surface (informed by `r2r`'s production MCP server), the result/error shapes, the dependency footprint, and the unit-test pattern. Boundaries honored: `.claude/rules/architecture.md` (DIP — the SDK client is injected at the composition root) and `.claude/rules/testing.md` (the tool↔SDK seam is the unit boundary).

Two references, both verified at fixed versions:
- `.claude/knowledge-base/references/mcp-typescript-sdk/` at tag **v1.29.0** (the HOW).
- `.claude/knowledge-base/references/r2r/` `py/r2r/mcp.py` (the WHAT — a mature RAG MCP server).

## Objective

Let M6's `/to-plan` decide, with citations: the tool set + each tool's Zod input + result content shape (citations + `confidence`), the import path that keeps the SDK's HTTP-transport deps off our runtime path, the error-mapping contract (no secret leak), the unit-test pattern, and the `.mcp.json` connection config.

## Coverage Corner 1 — Integration Tests

**Q6 — How is a v1.29.0 MCP server unit-tested without a live client?**

Two viable patterns, both grounded in the clone:

1. **Recommended (KISS — the unit boundary is the tool↔SDK seam):** call the tool's callback function directly with a parsed-args object, passing a **fake `@usetheo/rag-sdk` client** (a hand-written stub exposing only `collections.create`, `documents.createRaw`, `retrievals.create`, `answers.create`). Assert (a) the right SDK method was called with the mapped args, (b) the returned `{ content: [...] }` shape, (c) error mapping sets `isError: true`. No transport, no process — fast + deterministic, matching `.claude/rules/testing.md § 2` (unit tests mock the boundary).

2. **Alternative (end-to-end seam):** `InMemoryTransport.createLinkedPair()` links a client and server transport in-process (`mcp-typescript-sdk/src/inMemory.ts:25` — `static createLinkedPair(): [InMemoryTransport, InMemoryTransport]`). Connect the `McpServer` to one end and a test `Client` to the other; call `client.callTool({name, arguments})` and assert the result. Use sparingly — one happy-path e2e test that proves the registration + transport wiring; the bulk stays at pattern 1.

**EC-1 (absorbed):** the v1.29.0 clone has **0 `.test.ts` files** (`find src -name '*.test.ts'` → 0). The reference for real `registerTool` usage is therefore the runnable example servers, e.g. `mcp-typescript-sdk/src/examples/server/toolWithSampleServer.ts:14-40` (a `registerTool('summarize', {inputSchema:{text: z.string()}}, async ({text}) => ({content:[{type:'text', text}]}))`).

theo-rag test convention for the new package: co-located `*.test.ts` run by Vitest (per the existing `packages/sdk` setup), resolving the SDK to source.

## Coverage Corner 2 — Dependencies

**Q3 — runtime dep footprint + import isolation.**

`@modelcontextprotocol/sdk@1.29.0` (MIT) declares a wide `dependencies` set in `mcp-typescript-sdk/package.json` — including `express`, `hono`, `@hono/node-server`, `jose`, `cors`, `express-rate-limit`, plus `zod` (`^3.25 || ^4.0`), `ajv`, `cross-spawn`, `eventsource`, `pkce-challenge`, `zod-to-json-schema`.

**Import-isolation verdict (verified):** the stdio path does **not** import the HTTP-transport deps. `grep -nE "express|hono|jose" mcp-typescript-sdk/src/server/stdio.ts mcp-typescript-sdk/src/server/mcp.ts` → **no matches**. `StdioServerTransport` (`src/server/stdio.ts:12`) reads `process.stdin`/`process.stdout` only (`src/server/stdio.ts:16-18`). So a stdio-only server never loads express/hono/jose at runtime.

**EC-2 (documented duty for /deps-audit):** express/hono/jose are still declared `dependencies`, so they install into `node_modules` + the lockfile. `/deps-audit` scans the manifest/lockfile, so a CVE in (e.g.) express **will** surface against our package even though it is never on the stdio runtime path. M6's deps-audit verdict must be read as "installed-but-not-imported ≠ exploitable in a stdio-only server" — do NOT fork the SDK to strip them; document the reasoning in the audit. The one dep we DO share at runtime is `zod` (we already use it across the monorepo — no version conflict, `^3.25 || ^4.0` brackets our version).

**Our new runtime dep:** exactly one — `@modelcontextprotocol/sdk` (pinned). The MCP server depends on our own `@usetheo/rag-sdk` (workspace, zero-dep) too — that's an internal workspace dep, not a third-party addition.

## Coverage Corner 3 — Tools

**Q1 — how a stdio MCP server is constructed AND run.**

Construction (verified at `mcp-typescript-sdk/src/examples/server/toolWithSampleServer.ts:3-7`):

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';

const server = new McpServer({ name: '@usetheo/rag-mcp', version: '<pkg version>' });
server.registerTool('create_collection', { description, inputSchema: { name: z.string() } }, cb);
// ... register the other tools ...
await server.connect(new StdioServerTransport());   // mcp.ts:111 — connect(transport)
```

- Import subpath: `@modelcontextprotocol/sdk/server/mcp.js` and `.../server/stdio.js` (the package `exports` map exposes `./server` + a `./*` wildcard for deep subpaths — verified in `mcp-typescript-sdk/package.json`).
- `McpServer` ctor: `src/server/mcp.ts:72` (`new McpServer({name, version})`).
- `registerTool(name, config, cb)`: `src/server/mcp.ts:1052` — `config = { title?, description?, inputSchema?, outputSchema?, annotations? }`; `inputSchema` is a **ZodRawShape** (a plain object of field→ZodType, NOT `z.object({...})`).
- `connect`: `src/server/mcp.ts:111` delegates to the underlying `Server.connect(transport)`.
- `StdioServerTransport`: `src/server/stdio.ts:12-18` — reads `process.stdin`, writes `process.stdout`.

**Run/connect story (the runnable artifact):** the package ships a `bin` entry (a `#!/usr/bin/env node` shim that imports the built server and calls `connect(new StdioServerTransport())`). A host (Claude Code/Desktop) launches it as a subprocess and speaks JSON-RPC over stdio. Config (`.mcp.json`, Corner 4 references it for the connect story):

```json
{ "mcpServers": { "theo-rag": {
  "command": "node",
  "args": ["packages/mcp/dist/index.js"],
  "env": { "THEORAG_API_URL": "http://localhost:8787", "THEORAG_API_KEY": "<key>" }
} } }
```

Tool inventory for M6 (delegating to verified `@usetheo/rag-sdk` methods):

| MCP tool | SDK call (verified) | Input (Zod) | Result |
|---|---|---|---|
| `create_collection` | `collections.create(params)` (`packages/sdk/src/resources/collections.ts:14`) | `{ name, description? }` | text: created collection id + name |
| `ingest_document` | `documents.createRaw(params)` / `documents.createFromUrl(params)` (`packages/sdk/src/resources/documents.ts:18,22`) | `{ collection_id, text? , url?, metadata? }` | text: document id + status |
| `retrieve` | `retrievals.create(params)` (`packages/sdk/src/resources/retrievals.ts:8`) | `{ collection_id, query, strategy?, top_k?, filter? }` | text: formatted results + citation shorthands |
| `ask` | `answers.create(params)` (`packages/sdk/src/resources/answers.ts:10`) | `{ collection_id, query, self_check?, corrective? }` | text: answer + citations + **confidence** |
| `list_collections` (optional, cheap) | `collections.list(query)` (`collections.ts:17`) | `{}` | text: collection list |

## Coverage Corner 4 — Techniques

**Q4 — tool surface + SDK delegation (r2r prior art).**

`r2r/py/r2r/mcp.py` (150 lines) builds a `FastMCP("R2R Retrieval System")` server (`py/r2r/mcp.py:95,102`) exposing exactly **two read-only tools**: `search` (`mcp.py:106-124` → `client.retrieval.search(query)`) and `rag` (`mcp.py:127-148` → `client.retrieval.rag(query)`), then `mcp.run()` (`mcp.py:150`). Each tool **delegates to the R2R SDK client** (`R2RClient()`), confirming our thin-adapter-over-SDK design (DIP). Each tool's **docstring becomes its description** (`mcp.py:108-117`).

**Design divergence (justified, → ADR D1):** r2r exposes only *consumption* tools (search/rag), no *management* tools. We deliberately add write tools (`create_collection`, `ingest_document`) because the user's goal is to **upload documents via Claude** — Claude must be able to create a collection and ingest content, not only query a pre-populated store.

**Q2 — callback contract + error signalling.**

The `registerTool` callback returns a `CallToolResult` = `{ content: ContentBlock[], isError?: boolean }` (`mcp-typescript-sdk/src/types.ts:1444-1474` — `CallToolResultSchema` with `content: z.array(ContentBlockSchema)` at `:1451` and `isError: z.boolean().optional()` at `:1474`). The simplest content block is text: `{ type: 'text', text: '...' }` (`TextContentSchema`, `src/types.ts:1144`).

**Error mapping:** a tool-level failure returns a normal result with `isError: true` (NOT a thrown protocol error) — the SDK's own helper does exactly this: `createToolError(msg)` returns `{ content: [{type:'text', text: msg}], isError: true }` (`src/server/mcp.ts:243-251`). For M6: wrap each SDK call in try/catch; on failure return `{ content: [{type:'text', text: <safe message>}], isError: true }`. **Secret-safety:** map the SDK error to a short message; never echo the API key or a raw stack — the env-provided `THEORAG_API_KEY` must never appear in a tool result or log (mirrors M5's privacy discipline).

**Q5 — result formatting + citations (r2r prior art).**

r2r returns **plain text strings** (not structured JSON) from its tools: `search` returns `format_search_results_for_llm(...)` (`py/r2r/mcp.py:124`) and `rag` returns `rag_response.results.generated_answer` (`mcp.py:148`). The formatter `format_search_results_for_llm` (`mcp.py:9`) renders results with an `id_to_shorthand(id)` citation marker (`mcp.py:5-7`) so the LLM can cite sources inline.

**Our richer result (differentiator):** our `Answer` already carries `{ answer: string|null, citations: Citation[], confidence?: Confidence, usage? }` (`packages/core/src/contract/answer/answer.ts:37-41`). The `ask` tool formats these into one text block: the answer, then a "Sources:" list of citations, then the `confidence` verdict (the M0/M1 signal r2r lacks). `retrieve` formats `RetrievalResponse.results` (`{trace_id, results}`) similarly with per-result citation shorthands. Returning text (over structured) matches what hosts render to the user and what r2r proved in production.

## Cross-cutting Comparison

| Dimension | `mcp-typescript-sdk` v1.29.0 (the HOW) | `r2r` `mcp.py` (the WHAT) | M6 decision |
|---|---|---|---|
| Language / SDK | TS, `McpServer` + `registerTool` | Python, `FastMCP` + `@mcp.tool()` | TS (matches our SDK) — `McpServer` |
| Transport | stdio / SSE / streamableHttp | stdio (`mcp.run()`) | **stdio only** (host-launched subprocess) |
| Tool surface | n/a (library) | 2 read-only (search, rag) | 4–5: + write (create/ingest) — justified divergence |
| SDK delegation | n/a | `R2RClient()` per tool | inject `@usetheo/rag-sdk` client (DIP) |
| Result shape | `{content:[{type:'text'}], isError?}` | plain text + citation shorthand | text block: answer + citations + **confidence** |
| Error signalling | `{isError:true}` result (`mcp.ts:243`) | (none explicit) | try/catch → `{isError:true}`, secret-safe |
| Input validation | ZodRawShape `inputSchema` | docstring args | ZodRawShape per tool |
| Tests | InMemoryTransport linked pair (`inMemory.ts:25`) | (none in file) | callback-vs-fake-SDK (unit) + 1 in-memory e2e |

## ADRs

### D1 — Expose write tools (create_collection, ingest_document), not just read tools

**Decision:** the MCP server exposes both *management* (`create_collection`, `ingest_document`) and *consumption* (`retrieve`, `ask`, `list_collections`) tools.

**Rationale:** the user's goal is to **upload documents via Claude** and ask about them end-to-end. r2r's read-only surface (`py/r2r/mcp.py:106,127`) is insufficient for that journey. Write tools are the enabler.

**Alternatives considered:** read-only like r2r (rejected — cannot upload docs, defeats the live-validation goal); a single "do everything" tool (rejected — violates ISP; per-journey tools give Claude clear, validated affordances).

**Consequences:** the server can mutate state; the API key it holds must have ingest permission. Error mapping + secret-safety (D3) become mandatory.

### D2 — stdio transport only (no HTTP)

**Decision:** ship only `StdioServerTransport`; do not wire SSE/streamableHttp.

**Rationale:** Claude Code/Desktop launch MCP servers as stdio subprocesses; stdio inherits the parent trust boundary (no auth flow needed). It also keeps express/hono/jose off the runtime path (`src/server/stdio.ts` imports none — verified).

**Alternatives considered:** HTTP transport (rejected — needs OAuth/`auth/`, CORS, a listening port; YAGNI for the local-validation goal).

**Consequences:** the server is local-subprocess-only for now; a remote HTTP deployment is a future milestone if demand appears.

### D3 — Inject the SDK client + env-only secrets; map errors secret-safely

**Decision:** the `@usetheo/rag-sdk` client is constructed at the composition root from `THEORAG_API_URL` + `THEORAG_API_KEY` env vars and injected into the tool handlers (DIP). Tool errors are caught and returned as `{isError:true}` text results that never contain the key or a raw stack.

**Rationale:** `.claude/rules/architecture.md` (DIP at the composition root) + the security constraint that the API key must never leak into a tool result or log. r2r reads config from `R2RClient()` env defaults (`mcp.py:118`) — same pattern.

**Alternatives considered:** hard-wire `fetch` in each tool (rejected — untestable, violates DIP); pass the key as a tool argument (rejected — would surface the secret in the transcript).

**Consequences:** tests inject a fake client trivially; the key lives only in the process env (and `.mcp.json` `env`, which the user controls and gitignores).

### D4 — Tool results are text blocks (not structured outputSchema)

**Decision:** each tool returns a single `{type:'text'}` content block; no `outputSchema`.

**Rationale:** r2r proved text-with-citation-shorthand works for LLM consumption (`mcp.py:124,148`); text is what hosts render to the user. Our `ask` text includes answer + citations + `confidence`.

**Alternatives considered:** structured `outputSchema` (deferred — adds schema surface + host-rendering complexity for no current benefit; YAGNI; revisit if a host needs machine-parseable results).

**Consequences:** consumers parse text; if a future host needs structured output, add `outputSchema` then.

### D5 — Pin to stable v1.29.0, not repo HEAD (2.0 alpha)

**Decision:** depend on `@modelcontextprotocol/sdk@^1.29.0`; all citations taken at the v1.29.0 tag.

**Rationale:** npm `@modelcontextprotocol/sdk@latest` = 1.29.0 (single package, `./server` subpath, MIT). Repo HEAD is `2.0.0-alpha` (split `@modelcontextprotocol/server`/`core`/`client`, Apache-2.0) — an unstable API (Rule 1 forbids building on a moving alpha).

**Alternatives considered:** the 2.0 alpha (rejected — alpha churn); the legacy `server-legacy` package (rejected — deprecated path).

**Consequences:** stable API now; a follow-up discovery evaluates the 2.0 GA migration when it ships.

## Recommendations

1. **Package:** create `packages/mcp` (`@usetheo/rag-mcp`), ESM, a `bin` entry (`dist/index.js` with a node shebang) that builds the server and `connect(new StdioServerTransport())`. One new third-party dep: `@modelcontextprotocol/sdk@^1.29.0` (run `/deps-audit` — read EC-2 when interpreting express/hono/jose CVEs).
2. **Composition root (D3):** read `THEORAG_API_URL` + `THEORAG_API_KEY`; build the `@usetheo/rag-sdk` client; pass it into a `registerTools(server, client)` function. Never log the key.
3. **Tools (D1):** `create_collection`, `ingest_document` (text|url), `retrieve`, `ask`, optional `list_collections` — each a `registerTool` with a ZodRawShape input and a text result. `ask` formats answer + citations + `confidence` (`answer.ts:37-41`).
4. **Errors (D3):** wrap each SDK call in try/catch → `{content:[{type:'text', text:<safe>}], isError:true}` (pattern from `mcp.ts:243-251`).
5. **Tests (Q6):** unit-test each tool's callback against a fake SDK client (assert SDK call + result shape + error mapping); one in-memory `createLinkedPair()` e2e proving registration + transport. A contract test asserts the registered tool set == the documented set (drift guard, mirroring M4's parity test).
6. **Connect story:** ship a `.mcp.json` example + README quickstart so Claude Code/Desktop connect in one step (Corner 3 config).
7. **Live validation (post-merge):** connect the server to Claude, ingest a real document, ask about its content → verify answer + citations + `confidence` (M0/M1) + an analytics row (M5) with real OpenAI.

### Blocked questions

None — all 6 research questions answered with verified citations.
