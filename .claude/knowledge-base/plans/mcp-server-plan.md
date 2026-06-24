---
slug: mcp-server
milestone_id: M6
created_at: 2026-06-23
goal: Ship @usetheo/rag-mcp — a stdio MCP server exposing 5 RAG tools over the SDK — proven by a green `pnpm --filter @usetheo/rag-mcp test` (unit per tool + in-memory e2e + tool-set parity).
---

# Plan: MCP server (`@usetheo/rag-mcp`) — M6

> **v1.1** (2026-06-23) — absorbed `/edge-case-plan` MUST-FIX EC-1 (stderr-only / no-stdout-pollution guard → T4.1) + EC-2 (ingest exactly-one-of text/url → T3.1) + SHOULD-TEST EC-3 (min(1) query/name → T3.1); EC-4/EC-5 documented.

## Goal

Ship `@usetheo/rag-mcp`, a stdio MCP server registering 5 Claude tools (`create_collection`, `ingest_document`, `retrieve`, `ask`, `list_collections`) that delegate to an injected `@usetheo/rag-sdk` client, proven by a green `pnpm --filter @usetheo/rag-mcp test` (unit per tool + 1 in-memory e2e + a tool-set parity contract test).

## Context

theo-rag has no MCP surface (verified: no `packages/mcp`; references catalog has no MCP server of ours). The user's goal is to validate the whole system with real content via Claude — upload documents and ask about them end-to-end. The DISCOVER cycle produced `knowledge-base/discoveries/blueprints/mcp-server-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89), which resolved the build: stdio transport, the official `@modelcontextprotocol/sdk@^1.29.0` (one new runtime dep), tool surface informed by r2r's production MCP server (`references/r2r/py/r2r/mcp.py`), and the exact v1.29.0 API (`references/mcp-typescript-sdk` at tag v1.29.0). This plan implements the blueprint's 7 Recommendations.

Decisions resolved upstream (in `knowledge-base/discoveries/blueprints/mcp-server-blueprint.md`, re-expressed as this plan's own ADRs D1–D4 below):
- **write-tools** — expose write tools (create/ingest), not just read (r2r is read-only) — the upload-docs journey requires it (→ plan ADR D2 inject + tools in T3.1).
- **stdio-only** — stdio transport only (host-launched subprocess; keeps express/hono/jose off the runtime path) (→ plan ADR D4).
- **inject + secret-safe** — inject the SDK client built from env (`THEORAG_API_URL`/`THEORAG_API_KEY`); secret-safe error mapping, key never in a tool result/log (→ plan ADRs D2, D3).
- **text-results** — tool results are text content blocks (`{type:'text'}`), no `outputSchema` (YAGNI) (→ T2.1, T3.1).
- **pin-v1.29.0** — pin the stable v1 (repo HEAD is a diverging 2.0 alpha) (→ plan ADR D4).

## Baseline Context

### Files that will be touched (all NEW unless noted)

| File | LoC today | Role |
|---|---|---|
| `packages/mcp/package.json` (NEW) | 0 | Package manifest; declares `@modelcontextprotocol/sdk@^1.29.0` + workspace `@usetheo/rag-sdk`; `bin` entry |
| `packages/mcp/tsconfig.json` (NEW) | 0 | Mirror of `packages/sdk/tsconfig.json` (strict, nodenext, exactOptionalPropertyTypes, verbatimModuleSyntax) |
| `packages/mcp/tsconfig.build.json` (NEW) | 0 | Mirror of `packages/sdk/tsconfig.build.json` |
| `packages/mcp/vitest.config.ts` (NEW) | 0 | Mirror of `packages/sdk/vitest.config.ts:1-13` (include `src/**/*.test.ts` + `tests/contract/**`) |
| `packages/mcp/src/sdk-client.ts` (NEW) | 0 | Composition-root factory: env → `RagClient` (D3) |
| `packages/mcp/src/tools.ts` (NEW) | 0 | `registerTools(server, client)` — the 5 tool handlers + result formatting + error mapping |
| `packages/mcp/src/format.ts` (NEW) | 0 | Pure formatters: answer+citations+confidence → text; retrieval results → text |
| `packages/mcp/src/index.ts` (NEW) | 0 | `bin` entrypoint: build client, `new McpServer`, `registerTools`, `connect(new StdioServerTransport())` |
| `packages/mcp/README.md` (NEW) | 0 | Quickstart + `.mcp.json` example |
| `.mcp.json.example` (NEW, repo root) | 0 | Claude Code/Desktop connect config |

### Reference (read-only) — verified

| Reference | path:line | What it proves |
|---|---|---|
| MCP SDK v1.29.0 ctor | `knowledge-base/references/mcp-typescript-sdk/src/server/mcp.ts:72` | `new McpServer({name, version})` |
| registerTool signature | `knowledge-base/references/mcp-typescript-sdk/src/server/mcp.ts:1052` | `registerTool(name, {description, inputSchema}, cb)`; inputSchema is a ZodRawShape |
| connect | `knowledge-base/references/mcp-typescript-sdk/src/server/mcp.ts:111` | `await server.connect(transport)` |
| stdio transport | `knowledge-base/references/mcp-typescript-sdk/src/server/stdio.ts:12-18` | `StdioServerTransport` reads stdin/stdout only |
| error result shape | `knowledge-base/references/mcp-typescript-sdk/src/server/mcp.ts:243-251` | `{content:[{type:'text',text}], isError:true}` |
| CallToolResult schema | `knowledge-base/references/mcp-typescript-sdk/src/types.ts:1444-1474` | `{content: ContentBlock[], isError?}` |
| in-memory test transport | `knowledge-base/references/mcp-typescript-sdk/src/inMemory.ts:25` | `InMemoryTransport.createLinkedPair()` |
| example registerTool | `knowledge-base/references/mcp-typescript-sdk/src/examples/server/toolWithSampleServer.ts:14-40` | real tool wiring |
| r2r tool surface | `knowledge-base/references/r2r/py/r2r/mcp.py:106,127` | read-only search+rag, SDK-delegated |

### Current callers / dependents — verified (SDK surface the tools call)

| Symbol | path:line | Used by |
|---|---|---|
| `RagClient` ctor (`RagClientOptions {apiKey, baseURL?, fetch?, maxRetries?}`) | `packages/sdk/src/client.ts:86,105` | `sdk-client.ts` factory |
| `collections.create(params)` → Collection | `packages/sdk/src/resources/collections.ts:14` | `create_collection` tool |
| `collections.list(query)` → CursorPage | `packages/sdk/src/resources/collections.ts:17` | `list_collections` tool |
| `documents.createRaw` / `createFromUrl` | `packages/sdk/src/resources/documents.ts:18,22` | `ingest_document` tool |
| `retrievals.create(params)` → RetrievalResponse `{trace_id, results}` | `packages/sdk/src/resources/retrievals.ts:8` | `retrieve` tool |
| `answers.create(params)` → Answer | `packages/sdk/src/resources/answers.ts:10` | `ask` tool |
| `Answer {answer, citations[], confidence?, usage?}` | `packages/core/src/contract/answer/answer.ts:37-41` | `ask` result formatter |

### Domain glossary

- **MCP tool** — a `registerTool`-registered function the host (Claude) can call over JSON-RPC.
- **stdio transport** — the server speaks JSON-RPC over its own stdin/stdout; the host launches it as a subprocess.
- **ZodRawShape** — a plain object `{field: ZodType}` passed as `inputSchema` (NOT `z.object({...})`).
- **CallToolResult** — `{content: ContentBlock[], isError?: boolean}`; a tool failure returns `isError:true`, not a thrown error.
- **composition root** — `index.ts`, where env is read and the SDK client is built + injected (per `rules/architecture.md § 1`).

### Architecture boundaries affected

Per `rules/architecture.md`: `index.ts` is the composition root (reads env, builds concretes, injects). `registerTools(server, client)` receives the `RagClient` as a parameter — never constructs it (DIP, § 2). `format.ts` is pure (no I/O). The new package depends inward on `@usetheo/rag-sdk` (a published interface), never on `@usetheo/rag` core internals or `@usetheo/rag-api` server internals.

## Prior Art & Related Work

- Internal blueprint: `knowledge-base/discoveries/blueprints/mcp-server-blueprint.md` (5 design ADRs, all 4 coverage corners, SHIPPABLE_WITH_CAVEATS 89).
- Reference (the HOW): `knowledge-base/references/mcp-typescript-sdk` at tag v1.29.0 — official SDK API.
- Reference (the WHAT): `knowledge-base/references/r2r/py/r2r/mcp.py` — a mature RAG product's MCP server (read-only search/rag, SDK-delegated, citation-formatted).
- Internal model package: `packages/sdk` — the ESM/nodenext/vitest conventions this package mirrors.

## ADRs

### D1 — Package `@usetheo/rag-mcp` mirrors `packages/sdk` conventions

**Decision:** new workspace package `packages/mcp` with the same ESM/`type:module`/nodenext/strict toolchain as `packages/sdk` (tsconfig, tsconfig.build, vitest.config, scripts typecheck/lint/test/build).

**Rationale:** KISS + DRY — the monorepo already has a proven zero-friction package shape (`packages/sdk/package.json`, `tsconfig.json`); copying it avoids reinventing build config (Rule 9). Consistency across packages.

**Alternatives considered:** a bespoke build (rejected — no benefit, more surface); folding the MCP server into `packages/api` (rejected — different runtime/entrypoint/transport; violates SRP — the API is HTTP, the MCP server is stdio).

### D2 — `registerTools(server, client)` takes the injected SDK client (DIP)

**Decision:** tool handlers live in a `registerTools(server, client)` function receiving the `RagClient`; the composition root (`index.ts`) builds the client from env and injects it.

**Rationale:** `rules/architecture.md § 2` (DIP — inject infrastructure at the composition root). Makes tools unit-testable against a fake client (the tool↔SDK seam is the unit boundary, `rules/testing.md § 2`). Mirrors blueprint ADR D3 + r2r's `R2RClient()` delegation (`references/r2r/py/r2r/mcp.py:118`).

**Alternatives considered:** construct `fetch`/`RagClient` inside each tool (rejected — untestable, violates DIP); a global singleton client (rejected — `rules/architecture.md § 6` service-locator anti-pattern).

### D3 — Secret-safe error mapping; key from env only

**Decision:** each tool wraps its SDK call in try/catch and returns `{content:[{type:'text', text:<safe message>}], isError:true}` on failure; the API key is read only from `THEORAG_API_KEY` env and never appears in a result or log.

**Rationale:** blueprint ADR D3 + the security constraint (key must never leak to the transcript). The SDK's own `createToolError` proves the `isError:true` convention (`references/mcp-typescript-sdk/src/server/mcp.ts:243-251`). Error-handling discipline per `CLAUDE.md § 8` (fail clear, typed, no secret in the message).

**Alternatives considered:** rethrow to the transport (rejected — surfaces a protocol error + possibly a stack with config); pass the key as a tool arg (rejected — would print the secret in the transcript).

### D4 — Pin `@modelcontextprotocol/sdk@^1.29.0` (stable v1)

**Decision:** depend on `@modelcontextprotocol/sdk@^1.29.0`; import only `./server/mcp.js` + `./server/stdio.js`.

**Rationale:** blueprint pin-v1.29.0 decision — npm `@latest` is 1.29.0 (single package, MIT); repo HEAD is a diverging 2.0 alpha (Rule 1 — never build on a moving alpha). Importing only the stdio subpaths keeps express/hono/jose off the runtime path (verified: `references/mcp-typescript-sdk/src/server/stdio.ts` imports none).

**Alternatives considered:** 2.0 alpha (rejected — unstable API churn); reimplement the MCP wire protocol (rejected — Rule 9, never reinvent a spec'd protocol).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `@usetheo/rag-sdk` | `workspace:*` | npm | The client the tools delegate to (internal, zero-dep) |
| `zod` | (monorepo, `^3.x`) | npm | Tool `inputSchema` ZodRawShape; MCP SDK accepts `^3.25 || ^4.0` — our version brackets in |
| `typescript`, `vitest`, `eslint`, `typescript-eslint`, `@types/node` | (monorepo dev) | npm | Build/test/lint toolchain (devDeps) |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| `@modelcontextprotocol/sdk` (NEW) | `^1.29.0` | npm | Evaluated: hand-roll the MCP JSON-RPC wire protocol (rejected — Rule 9, never reinvent a spec'd protocol + would not be host-compatible); `fastmcp`/community wrappers (rejected — official SDK is the canonical, host-trusted impl) | The official, host-compatible MCP server SDK; MIT; stdio transport import-isolated from its HTTP deps |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Dependency Graph

```
P1 (scaffold + sdk-client factory)
  ↓
P2 (format.ts pure formatters)  ──┐
  ↓                               │
P3 (tools.ts registerTools) ◀─────┘   (P3 needs P1 client type + P2 formatters)
  ↓
P4 (index.ts bin + .mcp.json + README)
  ↓
P5 (Integration Validation: in-memory e2e + parity contract + pnpm -r gates + deps-audit)
```

P2 can parallelize with the tail of P1. P3 blocks on P1+P2. P4 blocks on P3. P5 blocks on all.

## Phase 1 — Package scaffold + SDK-client factory

### T1.1 — Scaffold `packages/mcp` (manifest + tsconfigs + vitest)

#### Why this step
**Action:** create `packages/mcp/{package.json,tsconfig.json,tsconfig.build.json,vitest.config.ts}` mirroring `packages/sdk`, declaring the new dep + workspace SDK dep + a `bin`.
**Reasoning:** D1 — reuse the proven package shape (DRY/Rule 9). Without the manifest, nothing else compiles or runs.

#### Files to edit
- `packages/mcp/package.json` (NEW), `packages/mcp/tsconfig.json` (NEW), `packages/mcp/tsconfig.build.json` (NEW), `packages/mcp/vitest.config.ts` (NEW)

#### Deep file dependency analysis
Models: `packages/sdk/package.json` (scripts, devDeps, exports), `packages/sdk/tsconfig.json`, `packages/sdk/tsconfig.build.json`, `packages/sdk/vitest.config.ts:1-13`. `bin` maps `theo-rag-mcp` → `./dist/index.js`.

#### TDD
- **RED:** `tests/contract/package-shape.contract.test.ts` — assert `package.json` has `@modelcontextprotocol/sdk` in `dependencies`, `@usetheo/rag-sdk: workspace:*`, `type: module`, a `bin` entry, and scripts `typecheck/lint/test/build`. Fails (no file).
- **GREEN:** write the four config files; `pnpm install` resolves the new dep.
- **REFACTOR:** ensure tsconfig matches the monorepo strict flags exactly.

#### Concurrency tests
(none — single-threaded) — config scaffolding, no runtime.

#### Acceptance criteria
- `pnpm install` succeeds; `@modelcontextprotocol/sdk@1.29.x` in the lockfile.
- `pnpm --filter @usetheo/rag-mcp typecheck` runs (empty src OK).
- package-shape contract test green.

#### DoD
- `pnpm --filter @usetheo/rag-mcp test` runs the contract test green.

### T1.2 — `sdk-client.ts` env→RagClient factory (secret-safe)

#### Why this step
**Action:** a pure factory `buildSdkClient(env)` that reads `THEORAG_API_URL`/`THEORAG_API_KEY` and returns a `RagClient`; throws a typed error naming the MISSING var (never the value) if absent.
**Reasoning:** D2/D3 — the composition root injects this client; isolating env-reading makes it testable and keeps the secret out of logs.

#### Files to edit
- `packages/mcp/src/sdk-client.ts` (NEW), `packages/mcp/src/sdk-client.test.ts` (NEW)

#### Deep file dependency analysis
Imports `RagClient` from `@usetheo/rag-sdk` (`packages/sdk/src/client.ts:86`, ctor `:105` takes `{apiKey, baseURL?}`).

#### TDD
- **RED:** `test_build_client_throws_naming_missing_var_without_value` — call with `{}`; assert it throws an error whose message contains `THEORAG_API_KEY` but NOT any value; `test_build_client_returns_ragclient_when_env_present`.
- **GREEN:** implement the factory.
- **REFACTOR:** accept an injected `env` record (default `process.env`) for testability.

#### Concurrency tests
(none — single-threaded) — pure factory, no shared state.

#### Acceptance criteria
- Missing key → typed throw naming the var, no value leaked; `assert` the thrown message `contains` `THEORAG_API_KEY` and NOT any value (`test_build_client_throws_naming_missing_var_without_value`).
- Present env → a `RagClient` instance with the given baseURL; `assert` `buildSdkClient({...})` `returns` an instance.

#### DoD
- `pnpm --filter @usetheo/rag-mcp test` green; typecheck clean.

## Phase 2 — Pure result formatters

### T2.1 — `format.ts` — answer/citations/confidence + retrieval → text

#### Why this step
**Action:** pure functions `formatAnswer(answer)` (answer text + "Sources:" citations + confidence verdict) and `formatRetrieval(resp)` (per-result citation shorthands), returning a single string.
**Reasoning:** D4 — tool results are text blocks; r2r proved text-with-citation-shorthand works (`references/r2r/py/r2r/mcp.py:9,124`). Pure → trivially unit-tested, no I/O.

#### Files to edit
- `packages/mcp/src/format.ts` (NEW), `packages/mcp/src/format.test.ts` (NEW)

#### Deep file dependency analysis
Consumes the SDK's `Answer` type (`packages/core/src/contract/answer/answer.ts:37-41` — `{answer, citations[], confidence?, usage?}`) and `RetrievalResponse {trace_id, results}` (`packages/sdk/src/resources/retrievals.ts:8`).

#### TDD
- **RED:** `test_format_answer_includes_answer_citations_and_confidence`; `test_format_answer_handles_null_answer_and_empty_citations`; `test_format_retrieval_renders_each_result_with_a_citation_marker`.
- **GREEN:** implement formatters.
- **REFACTOR:** extract a shared citation-shorthand helper.

#### Concurrency tests
(none — single-threaded) — pure functions, no I/O.

#### Acceptance criteria
- `confidence` (M0/M1) appears in the `ask` text when present.
- `answer:null` renders a graceful "no answer" line, never `undefined`.

#### DoD
- `pnpm --filter @usetheo/rag-mcp test` green.

## Phase 3 — Tool handlers + registration

### T3.1 — `registerTools(server, client)` — 5 tools, secret-safe errors

#### Why this step
**Action:** register `create_collection`, `ingest_document`, `retrieve`, `ask`, `list_collections`, each with a ZodRawShape `inputSchema`, delegating to the injected `client`, formatting results via `format.ts`, and wrapping failures into `{isError:true}` secret-safe text.
**Reasoning:** D1 (write+read tools), D2 (inject), D3 (secret-safe), D4 (text). This is the milestone's core behavior; `registerTool` signature per `references/mcp-typescript-sdk/src/server/mcp.ts:1052`.

#### Files to edit
- `packages/mcp/src/tools.ts` (NEW), `packages/mcp/src/tools.test.ts` (NEW)

#### Deep file dependency analysis
Imports `McpServer` (`@modelcontextprotocol/sdk/server/mcp.js`), `zod`, the `RagClient` type, and `format.ts`. SDK methods per Baseline (`collections.create/list`, `documents.createRaw/createFromUrl`, `retrievals.create`, `answers.create`).

#### TDD
- **RED (per tool, against a FAKE client):** `test_create_collection_calls_sdk_and_returns_text`; `test_ingest_document_raw_and_url_branches`; `test_retrieve_formats_results`; `test_ask_returns_answer_with_citations_and_confidence`; `test_list_collections_returns_text`; `test_tool_maps_sdk_error_to_isError_without_leaking_key` (fake client throws an error carrying a sentinel "SECRET" string → assert result.isError && text does NOT contain the sentinel).
- **RED (EC-2 — input validation):** `test_ingest_document_requires_exactly_one_of_text_or_url` — neither present AND both present each return `{isError:true}` with a clear "provide exactly one of text or url" message, BEFORE any SDK call (assert fake client method NOT called).
- **RED (EC-3 — empty inputs):** `test_ask_rejects_empty_query`, `test_create_collection_rejects_empty_name` — `z.string().min(1)` on `query`/`name`; empty/whitespace → clear rejection, no SDK call.
- **GREEN:** implement `registerTools` with the `text` XOR `url` guard + `min(1)` schemas.
- **REFACTOR:** extract a `safeToolCall(fn)` wrapper applying the try/catch→isError mapping once (DRY).

#### Concurrency tests
(none — single-threaded) — Node event loop; each tool invocation is an independent async request with no shared mutable state across handlers.

#### Acceptance criteria
- Each tool calls exactly the mapped SDK method with the mapped args; `assert` the fake client's method `equals` called-once with the mapped payload (`npm test`).
- An SDK throw → `{isError:true}` with a safe message; the API key / sentinel never appears (`assert` result `contains` `isError:true` and NOT the sentinel).

#### DoD
- `pnpm --filter @usetheo/rag-mcp test` green; typecheck clean.

## Phase 4 — Server entrypoint + connection config

### T4.1 — `index.ts` bin + `.mcp.json.example` + README

#### Why this step
**Action:** composition root — build the client (`sdk-client.ts`), `new McpServer({name, version})`, `registerTools(server, client)`, `await server.connect(new StdioServerTransport())`; add a `#!/usr/bin/env node` shebang; **all diagnostics go to stderr (`console.error`), never stdout (EC-1)** — stdout is the JSON-RPC channel; write `.mcp.json.example` + README quickstart (README documents the `DEFAULT_BASE_URL` fallback when `THEORAG_API_URL` is unset — EC-4).
**Reasoning:** D2 — stdio entrypoint is the runnable artifact a host launches; blueprint Recommendation 6 (one-step connect). `connect` per `references/mcp-typescript-sdk/src/server/mcp.ts:111`. EC-1: any `console.log` to stdout corrupts the protocol stream — the most common stdio-MCP footgun.

#### Files to edit
- `packages/mcp/src/index.ts` (NEW), `.mcp.json.example` (NEW, repo root), `packages/mcp/README.md` (NEW)

#### Deep file dependency analysis
Imports `McpServer`, `StdioServerTransport` (`@modelcontextprotocol/sdk/server/stdio.js`), `buildSdkClient`, `registerTools`. `bin` from T1.1 points at `./dist/index.js`.

#### TDD
- **RED:** `test_index_builds_server_with_all_tools_registered` — import a testable `createServer(client)` factory from `index.ts` (the bin shim calls it); assert the returned server has all 5 tools registered (list via the registry). Fails (no file).
- **RED (EC-1 — no stdout pollution):** `tests/contract/no-stdout-pollution.contract.test.ts` — grep `packages/mcp/src/**/*.ts` for `console.log(`/`process.stdout.write(` (outside the transport) → assert zero matches; the protocol owns stdout.
- **GREEN:** implement `createServer(client)` + the bin shim that wires env→client→connect; route all diagnostics to `console.error`.
- **REFACTOR:** keep the bin shim minimal (env + connect); all logic in `createServer`/`registerTools` (testable).

#### Concurrency tests
(none — single-threaded) — one connect per process.

#### Acceptance criteria
- `pnpm --filter @usetheo/rag-mcp build` emits `dist/index.js` with a shebang.
- `createServer(fakeClient)` registers all 5 tools.
- `.mcp.json.example` is valid JSON with `command/args/env`.

#### DoD
- build green; entrypoint test green.

## Phase 5 — Integration Validation

### T5.1 — In-memory e2e + tool-set parity contract + full gates

#### Why this step
**Action:** one `InMemoryTransport.createLinkedPair()` e2e (client calls `ask` against a fake-SDK-backed server, asserts a text result) + a parity contract test (registered tool set == the documented set in README) + run `pnpm -r test/typecheck/lint` + `/deps-audit mcp-server`.
**Reasoning:** blueprint Recommendation 5 (e2e + drift guard, mirroring M4's parity test) + the cycle's Integration-Validation mandate. `createLinkedPair` per `references/mcp-typescript-sdk/src/inMemory.ts:25`.

#### Files to edit
- `packages/mcp/tests/contract/e2e.contract.test.ts` (NEW), `packages/mcp/tests/contract/tool-parity.contract.test.ts` (NEW)

#### Deep file dependency analysis
Imports `InMemoryTransport`, the MCP `Client` (`@modelcontextprotocol/sdk/client/index.js`), `createServer`. Parity test reads the registered tool names + the README tool list.

#### TDD
- **RED:** `test_e2e_ask_returns_text_over_inmemory_transport`; `test_registered_tools_match_documented_set` (fails until both align).
- **GREEN:** wire the e2e; align README ↔ registry.
- **REFACTOR:** centralize the canonical tool-name list (single source) imported by both `tools.ts` and the parity test.

#### Failure-scenarios chaos pass
Covered by T3.1's `test_tool_maps_sdk_error_to_isError_without_leaking_key` (SDK/API failure → isError, no leak) — re-asserted here at the e2e level (`ask` against a throwing fake client → e2e result has `isError:true`).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- In-memory e2e green; parity test green.
- `pnpm -r test` / `typecheck` / `lint` green (per-package).
- `/deps-audit mcp-server` ∈ {PASS, PASS_WITH_CAVEATS}; any express/hono/jose CVE interpreted per blueprint EC-2 (installed-but-not-imported in stdio).
- CHANGELOG `[Unreleased] § Added` updated.

#### DoD
- `python3 .claude/skills/implement/scripts/run_validation.py mcp-server` exits 0.

## Coverage Matrix

| Requirement (from Goal / ROADMAP M6 DoD / blueprint) | Task(s) |
|---|---|
| New package `@usetheo/rag-mcp` (stdio MCP server) | T1.1, T4.1 |
| `@modelcontextprotocol/sdk@^1.29.0` only new runtime dep (deps-audit) | T1.1, T5.1 |
| Tools delegate to injected SDK client (DIP), env-only config | T1.2, T3.1 |
| 5 tools: create_collection/ingest_document/retrieve/ask/list_collections | T3.1 |
| `ask` returns citations + M0/M1 confidence | T2.1, T3.1 |
| Secret-safe typed error mapping (no key leak) | T1.2, T3.1 |
| `.mcp.json` example + README quickstart | T4.1 |
| Unit tests per tool vs fake client | T3.1 |
| In-memory createLinkedPair e2e | T5.1 |
| Tool-set parity/contract test | T5.1 |
| `pnpm -r` green; CHANGELOG | T5.1 |
| EC-1: no stdout pollution (stderr-only diagnostics) | T4.1 |
| EC-2: `ingest_document` exactly-one-of text/url | T3.1 |
| EC-3: empty query/name rejected (`min(1)`) | T3.1 |

**Coverage: 14/14 requirements mapped (100%).** (11 from Goal/ROADMAP/blueprint + 3 absorbed from `/edge-case-plan` MUST-FIX/SHOULD-TEST; EC-4/EC-5 are documented in `## Failure scenarios`/README notes.)

## Failure scenarios

External I/O is the SDK→REST API HTTP call inside every tool. Per `rules/testing.md` + blueprint ADR D3:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| theo-rag REST API (via SDK) | API unreachable / connection error | fake client method rejects with a connection error | tool returns `{isError:true}` with a safe message; key never in message (T3.1) |
| theo-rag REST API (via SDK) | 4xx/5xx (e.g. 401/422/500) | fake client throws an SDK `RagAPIError` carrying a sentinel secret | tool maps to `{isError:true}`; sentinel absent (T3.1) |
| env config | `THEORAG_API_KEY` absent | call `buildSdkClient({})` | typed throw naming the var, no value (T1.2) |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| New external dep `@modelcontextprotocol/sdk` pulls express/hono/jose transitively → deps-audit CVE noise | Medium | Pin `^1.29.0`; import only stdio subpaths (verified import-isolated); interpret manifest CVEs per blueprint EC-2 (not on stdio runtime path); revisit on each audit | implementer |
| MCP server holds an API key with ingest permission → secret-leak risk | High | Env-only (never arg/log); secret-safe error mapping with a sentinel-secret test (T3.1); `.mcp.json` env is user-controlled + gitignored | implementer |
| Repo HEAD of the SDK is a 2.0 alpha → accidental major-bump breakage | Medium | `^1.29.0` caret stays on v1; a 2.0 migration is a separate future milestone (plan ADR D4) | implementer |
| MCP `Client` import path for the e2e test differs from server path | Low | Verify the `./client` subpath at T5.1 against the v1.29.0 exports map before writing the test | implementer |

## Unresolved Questions

(none — every decision is resolved at plan time via the blueprint design ADRs + this plan's ADRs D1–D4; the only runtime-verify item is the `./client` subpath for the e2e test, handled as a T5.1 pre-step, not an open design question.)

## Global Definition of Done

- All tasks' DoD met; Coverage Matrix 100% (`assert` every row maps to a task).
- `pnpm --filter @usetheo/rag-mcp test` + `pnpm -r typecheck`/`lint` `exit 0`; new package `build` emits a shebang'd `dist/index.js`.
- `/deps-audit mcp-server` ∈ {PASS, PASS_WITH_CAVEATS}.
- File-size budget: every new file ≤ 500 LoC (`rules/architecture.md`); formatters/tools split keeps each focused (SRP).
- Quality gates: `pnpm -r lint` `exit 0`, no symbol fabrication, every new export has a caller or test (`run_validation.py mcp-server` `exit 0`).
- CHANGELOG `[Unreleased] § Added` updated.
- `run_validation.py mcp-server` exits 0; `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Phase 5 (T5.1) IS the integration-validation phase: in-memory e2e proves registration+transport+SDK-delegation end-to-end; the parity contract test guards against tool-set drift; `run_validation.py` consolidates test/typecheck/lint/coverage + code-quality + deps-audit. The plan is not complete until `run_validation.py mcp-server` exits 0.
