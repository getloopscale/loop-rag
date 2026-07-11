---
slug: dogfood-d3-mcp-e2e
milestone_id: DF3
created_at: 2026-07-10
goal: Dogfood every @usetheo/rag-mcp tool end-to-end through the injected MCP protocol invoker against the real server, proving the MCP surface works (not just its unit tests).
---

# Dogfood DF3 — MCP end-to-end tool coverage

## Goal

Add an `s013-mcp-tools` dogfood scenario that drives every `@usetheo/rag-mcp` tool (`create_collection`, `list_collections`, `ingest_document`, `retrieve`, `ask`) through `ctx.mcp.callTool` — a real MCP JSON-RPC round-trip → SDK → real HTTP → real Postgres — asserting each deterministic tool returns a non-error result and a collection created via the MCP tool is visible via the MCP `list_collections`, verified by a green `dogfood-run` listing s013.

## Context

DF0 injected an in-process MCP invoker into every scenario (`ScenarioContext.mcp`, `createMcpInvoker`) — a real MCP `Client`↔`createServer(sdk)` over `InMemoryTransport`. DF0's s000 exercised only `list_collections`. The MCP package has unit tests over a fake SDK client but **zero end-to-end dogfood** of the tools against a live server. The owner mandate is 100% system coverage across surfaces (`ROADMAP-dogfood.md`); DF3 is the MCP half. It reuses `ctx.mcp` — no runner change, no MCP/production-code change. The infra/OpenAI-bound tools (`ingest_document` needs the queue, `retrieve`/`ask` need query-time embeddings/LLM) are asserted at the reachability level here and mirror the DF1 s003/s004 corpus for deep semantics. Complies with `rules/testing.md` (real-infra E2E, no mocks) and the WARN-only dogfood invariant (`rules/dogfood-run-golden-rule.md § 4`).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/api/dogfood/scenarios/s013-mcp-tools/scenario.ts` | 0 (NEW) | 8271bbe | Drives all 5 MCP tools via `ctx.mcp.callTool`. |

### Current callers / dependents

- The scenario is glob-discovered by `packages/api/dogfood/runner.ts:344` and receives the DF0 `ScenarioContext` (`ctx.mcp` is the `McpInvoker` from `scenario-context.ts:buildScenarioContext`). No runner change.
- MCP tools consumed (input schemas at `packages/mcp/src/tools.ts`): `create_collection{name,description?}`, `list_collections{limit?}`, `ingest_document{collection,content?}`, `retrieve{collection_id,query}`, `ask{collection_id,question}`. No MCP change.
- Tool result shape: `CallToolResult = { content: [{ type:'text', text }], isError? }` — success is `isError !== true`.

### Domain glossary

- **MCP tool call** — `ctx.mcp.callTool(name, args)` — a real MCP JSON-RPC round-trip reaching the SDK → HTTP → DB.
- **Deterministic tool** — `create_collection` / `list_collections` (no queue, no OpenAI) — guaranteed green.
- **Infra-bound tool** — `ingest_document` (queue), `retrieve`/`ask` (query-time OpenAI) — asserted at reachability; deep semantics with the s003/s004 corpus.
- **Sub-case** — one asserted tool call (the `passed`/`failed` unit of `ScenarioResult`).

### Architecture boundaries affected

- **No production-code change** — DF3 adds one ops-infra scenario. MCP + handlers unchanged.
- **Package:** `packages/api/dogfood/scenarios/s013-mcp-tools/` only.

## Prior Art & Related Work

- **DF0** — `createMcpInvoker` + `ctx.mcp`; s000 exercised `list_collections` via MCP; s013 extends to all 5 tools.
- **DF2 s012** — the SDK the MCP tools wrap; MCP is the protocol layer over it.
- **Memory** [[feedback-sdk-review-against-live-handlers]] — verify the client surface against the live handlers; MCP tools → SDK → handlers is the deepest such chain.

## Dependencies

No new dependency — the scenario uses the DF0-injected `ctx.mcp`.

| Dependency | Version | Why | Rule 9 |
|---|---|---|---|
| (none) | — | reuse `ctx.mcp` (`@usetheo/rag-mcp` in-process invoker, a DF0 devDep) | no new dep |

CVE posture: no dependency change ⇒ no new CVE surface.

## ADRs

### D1 — Assert tool-call success + round-trip, not deep semantics

**Decision:** each sub-case asserts the tool returns `isError !== true` (a real successful MCP round-trip); the `create_collection`→`list_collections` pair additionally asserts the created collection name/id appears in the list output. Deep retrieval/answer semantics belong to the s003/s004 corpus.

**Rationale:** the MCP surface's contract is "the tool call reaches the server and returns a well-formed result"; proving that end-to-end is the DF3 value. Asserting deep answer quality here would duplicate s003/s004 and add OpenAI flakiness to a protocol-coverage scenario.

**Alternatives considered:** parse each tool's text for exact data — flaky; skip infra-bound tools entirely — leaves 3 of 5 MCP tools undogfooded. Rejected.

**Consequences:** `retrieve`/`ask`/`ingest_document` are proven reachable via MCP; their deep correctness is the s003/s004 concern.

### D2 — Seed via the MCP tool itself, tolerate infra 503 as a sub-case fail

**Decision:** the scenario creates its collection via `create_collection` (MCP) and ingests via `ingest_document` (MCP); if the async queue/OpenAI is not ready, the infra-bound sub-case records `fail` with the tool's error — never throwing, WARN-only.

**Rationale:** dogfooding via the MCP tools themselves is the most honest MCP e2e; a transient queue/OpenAI outage is surfaced as a sub-case fail (visible) without blocking (the golden-rule WARN-only invariant).

**Alternatives considered:** seed via raw fetch/SDK — would not prove the MCP ingest tool. Rejected.

**Consequences:** on a cold queue the infra-bound sub-cases may WARN; the deterministic tools stay green.

## Dependency Graph

```
Phase 1
  T1.1 s013-mcp-tools (all 5 tools via ctx.mcp.callTool; create→list round-trip)
     ↓
Phase 2
  T2.1 integration validation: dogfood-run green with s013 in evidence
```

## Phase 1 — MCP tools scenario

### T1.1 — `s013-mcp-tools` scenario

#### Why this step
**Action:** add `scenarios/s013-mcp-tools/scenario.ts`: call `create_collection` (MCP) and capture success + the collection id from the result text; call `list_collections` (MCP) and assert the new collection appears; call `ingest_document` (MCP) into that collection with raw text and assert a non-error result; call `retrieve` and `ask` (MCP) against the collection and assert non-error results (reachability). Each `callTool` wrapped so a thrown/`isError` result becomes a `fail` sub-case (never throws out of the runner).
**Reasoning:** this is the MCP wiring proof (pillar a: `ctx.mcp` is exercised end-to-end across all tools) + the create→list round-trip proving MCP↔server agreement.

#### Files to edit
- `packages/api/dogfood/scenarios/s013-mcp-tools/scenario.ts` (NEW).

#### TDD
- RED (integration, via dogfood-run) `test_mcp_tools_round_trip`: **Given** the injected `ctx.mcp`, **When** the scenario calls `create_collection` then `list_collections`, **Then** `expect(createResult.isError).not.toBe(true)` AND `expect(listText).toContain(createdCollectionName)` — fails first (scenario absent).
- GREEN: implement the five tool calls.
- REFACTOR: a `toolSub(name, toolName, args, assert?)` wrapper turning a non-error `CallToolResult` into a passing sub-case.

#### Concurrency tests
`(none — single-threaded)` — the MCP invoker is a single in-process client; tool calls run sequentially.

#### Failure scenarios
Covered in `## Failure scenarios` — an `isError` tool result (e.g. ingest 503 on a cold queue) marks the sub-case `fail`; the run never throws (WARN-only).

#### Acceptance criteria
- The scenario calls all five tools via `ctx.mcp.callTool`: `create_collection`, `list_collections`, `ingest_document`, `retrieve`, `ask` — each deterministic tool's sub-case passes when `result.isError !== true`.
- The `create_collection` result yields a collection name that `expect(listCollectionsText).toContain(name)` after `list_collections` (MCP↔server round-trip).
- `grep -c "ctx.fetch\|ctx.sdk" scenario.ts` returns 0 — the scenario uses ONLY `ctx.mcp` (proving the MCP protocol path, not fetch/SDK).

#### DoD
- `pnpm --filter @usetheo/rag-api dogfood-run` shows s013 with the deterministic tool sub-cases (`create_collection`, `list_collections`) `pass`; `typecheck`/`lint` 0.

## Phase 2 — Integration validation

### T2.1 — dogfood-run green with MCP coverage

#### Why this step
**Action:** run `dogfood-run`; confirm s013 is discovered and its deterministic sub-cases pass, and write the implementation summary noting which MCP tools are now dogfooded end-to-end. Add an evidence-guard test.
**Reasoning:** the eat-your-own-cooking gate — DF3 is done when the MCP tools are proven reachable end-to-end on real infra.

#### Files to edit
- `packages/api/dogfood/d3-mcp-evidence.test.ts` (NEW) — a guard asserting s013 uses `ctx.mcp` and calls all five tool names.

#### TDD
- RED `test_mcp_scenario_calls_all_tools`: **Given** the repo, **When** the guard reads `s013-mcp-tools/scenario.ts`, **Then** `expect(src).toContain('ctx.mcp.callTool')` AND for each of the 5 tool names `expect(src).toContain(name)` — fails first until the scenario exists.
- GREEN: the T1.1 scenario makes it pass.

#### Concurrency tests
`(none — single-threaded)`.

#### Acceptance criteria
- `pnpm --filter @usetheo/rag-api test` green; `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- A real `dogfood-run` lists s013 with the deterministic tool sub-cases `pass` (infra-bound ones WARN-tolerated on a cold queue).
- CHANGELOG updated; the guard `test_mcp_scenario_calls_all_tools` passes.

#### DoD
- All gates green; implementation summary at `.claude/knowledge-base/implementations/dogfood-d3-mcp-e2e-implementation.md` listing the dogfooded MCP tools.

## Coverage Matrix

| Goal claim / DF3 DoD item | Task(s) |
|---|---|
| create_collection + list_collections dogfooded via MCP with round-trip | T1.1 |
| ingest_document dogfooded via MCP (reachability) | T1.1 |
| retrieve + ask dogfooded via MCP (reachability) | T1.1 |
| scenario uses only ctx.mcp (protocol path) | T1.1 |
| dogfood-run green with s013; gates + evidence guard | T2.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Infra-bound tools (ingest/retrieve/ask) flake on a cold queue / OpenAI 429. | MEDIUM | Marked `fail` per sub-case (never throw); WARN-only invariant keeps the run non-blocking; deep semantics live in s003/s004. | plan owner |
| MCP tool names/schemas drift from `tools.ts`. | MEDIUM | s013 IS the drift detector — a renamed/broken tool makes the sub-case fail loudly on real infra. | plan owner |
| `create_collection` result text format changes, breaking the round-trip parse. | LOW | Assert the collection name substring (stable) rather than an exact-format parse. | plan owner |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O touched: the MCP protocol → SDK → HTTP server → Postgres (+ OpenAI for retrieve/ask).

- **A tool returns `isError: true`.** Failure mode: `ingest_document` on a cold queue returns an error result. The `toolSub` wrapper reads `result.isError` and records `fail` with the error text — never throws out of the runner (`runner.ts:353`).
- **`callTool` rejects (transport/protocol error).** Failure mode: the in-memory transport errors. The wrapper catches it → `fail`; the run continues (WARN-only).
- **The created collection is absent from `list_collections`.** Failure mode: create succeeded but list omits it. The round-trip sub-case asserts the name is present and fails with a clear message — the MCP↔server parity break DF3 exists to catch.

## Global Definition of Done

- [ ] T1.1–T2.1 committed atomically referencing the task id.
- [ ] `pnpm --filter @usetheo/rag-api test` green; a real `dogfood-run` lists s013 with the deterministic tool sub-cases `pass`.
- [ ] `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] s013 uses ONLY `ctx.mcp` (no fetch/SDK) and calls all 5 tool names; the evidence guard passes.
- [ ] No new dependency (`git diff packages/api/package.json` empty).
- [ ] CHANGELOG updated; implementation summary written; `/review` = READY_TO_MERGE.
