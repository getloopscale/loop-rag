---
slug: dogfood-d0-multisurface
milestone_id: DF0
created_at: 2026-07-10
goal: Extend the dogfood scenario contract from HTTP-only to multi-surface so one journey can be exercised through raw fetch, the SDK client, and the MCP protocol in a single run, proven by a parity scenario.
---

# Dogfood DF0 — multi-surface foundation (`{ baseUrl, fetch, sdk, mcp }`)

## Goal

Extend the dogfood runner's scenario context from `{ baseUrl, fetch }` to `{ baseUrl, fetch, sdk, mcp }` so a scenario can drive the SAME journey through raw HTTP, the real `RagClient` SDK, and the real MCP protocol — verified by a new parity scenario that creates + lists a collection via all three surfaces and asserts they agree, with the existing s001/s002 scenarios unchanged.

## Context

The dogfood system today is **HTTP-only by construction**: `packages/api/dogfood/runner.ts:348` invokes each scenario as `mod.default({ baseUrl, fetch: authedFetch })`, so a scenario can only exercise the REST API. The SDK (`packages/sdk`) and MCP server (`packages/mcp`) have unit tests but **zero end-to-end dogfood coverage** (analysis 2026-07-10). The owner's mandate is 100% system coverage across API + SDK + MCP + UI (`ROADMAP-dogfood.md`). DF0 is the **foundation gate**: without a multi-surface contract, D2 (SDK) and DF3 (MCP) cannot exist. DF4 (UI) is a separate cross-repo track.

This plan reuses what already exists (parsimony ladder rung 4): the SDK's injectable `RagClient({ apiKey, baseURL, fetch })` (`packages/sdk/src/client.ts:105`) and the MCP `createServer(client)` (`packages/mcp/src/server.ts:15`) + the MCP SDK's `InMemoryTransport` + `Client` (confirmed installed). No new external dependency — only cross-package workspace devDeps. Complies with `rules/architecture.md` (the runner is the composition root that wires the surfaces; scenarios receive injected clients — DIP), `rules/testing.md` (a hermetic unit test for the MCP invoker builder + a real-infra parity scenario), and the WARN-only dogfood invariant (`rules/dogfood-run-golden-rule.md § 4` — the parity scenario is observability, never a hard gate).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/api/dogfood/runner.ts` | 433 | 7e2f7c5 | The executor. `authedFetch` at L200, scenario invocation at L348 (`{ baseUrl, fetch }`). ADD sdk + mcp construction + pass them in the context + teardown. |
| `packages/api/dogfood/_helpers/scenario-context.ts` | 0 (NEW) | — | The shared `ScenarioContext` type (`{ baseUrl, fetch, sdk, mcp }`) so typed scenarios get sdk/mcp; existing scenarios keep their local ctx (structural compat). |
| `packages/api/dogfood/_helpers/mcp-invoker.ts` | 0 (NEW) | — | Builds a real in-process MCP client↔server (`createServer(sdk)` + `InMemoryTransport` + `Client`) exposing `callTool(name, args)` + `dispose()`. |
| `packages/api/dogfood/_helpers/mcp-invoker.test.ts` | 0 (NEW) | — | Hermetic unit: build the invoker over a stub SDK client, list tools, call one, dispose. |
| `packages/api/dogfood/scenarios/s000-multisurface-parity/scenario.ts` | 0 (NEW) | — | The parity proof: create + list a collection via fetch, sdk, and mcp; assert all three agree. |
| `packages/api/package.json` | — | 7e2f7c5 | ADD devDependencies `@usetheo/rag-sdk`, `@usetheo/rag-mcp`, `@modelcontextprotocol/sdk` (workspace/transitive — no new external dep tree). |

### Current callers / dependents

- `runner.ts` `runDogfood()` is invoked by the `dogfood-run` skill + `pnpm --filter @usetheo/rag-api dogfood-run`; scenarios are glob-discovered (`s*/scenario.ts`). Adding `sdk`/`mcp` to the passed context object is backward-compatible — s001 (`scenarios/s001-collection-crud/scenario.ts:21`) and s002 declare their own local `ScenarioCtx` that destructures only `{ baseUrl, fetch }` and ignore extra fields.
- `RagClient` (`packages/sdk/src/client.ts:86`) — constructed by the runner; no SDK change.
- `createServer` (`packages/mcp/src/server.ts:15`) — consumed by the MCP invoker; no MCP change.
- No production code imports the dogfood runner (it is test/ops infra) — the change is contained to `packages/api/dogfood/`.

### Domain glossary

- **Surface** — a way to drive a journey: raw HTTP (`fetch`), the SDK (`RagClient`), the MCP protocol (tool calls), or the UI (out of this repo).
- **Scenario context** — the object the runner injects into `scenario.default(ctx)`. Today `{ baseUrl, fetch }`; DF0 makes it `{ baseUrl, fetch, sdk, mcp }`.
- **MCP invoker** — an in-process MCP `Client` linked to `createServer(sdk)` via `InMemoryTransport`, exposing `callTool(name, args)` — a real MCP protocol round-trip (JSON-RPC) that reaches the real SDK → real HTTP dogfood server → real DB.
- **Parity** — the property that the same journey produces consistent results across surfaces (e.g., a collection created via the SDK is visible via raw HTTP and via the MCP `list_collections` tool).

### Architecture boundaries affected

- **Composition root:** the runner is where the surfaces are wired (SDK client + MCP invoker constructed from the same `baseUrl` + dogfood key) — per `rules/architecture.md § 1` the wiring lives at the top, not inside scenarios.
- **DIP:** scenarios depend on the injected `sdk`/`mcp` abstractions, never constructing transports themselves.
- **Package:** all changes are in `packages/api` (the dogfood host) + new devDeps on the sibling `@usetheo/rag-sdk` / `@usetheo/rag-mcp` workspace packages. No `packages/core` change.

## Prior Art & Related Work

- **Analysis 2026-07-10** (this conversation) — mapped the HTTP-only contract + the 0% SDK/MCP dogfood gap.
- **In-repo reuse:** the SDK's injectable-fetch client (`packages/sdk/src/client.ts`) + the MCP `createServer` (`packages/mcp/src/server.ts`) + the MCP package's own streamable-HTTP test (`packages/mcp/src/transports/streamable-http.test.ts`) which shows the `Client` connect pattern this plan mirrors with `InMemoryTransport`.
- **Memory** [[feedback-sdk-review-against-live-handlers]] — type/verify an SDK against the live HTTP handlers; the parity scenario operationalizes exactly that (SDK ↔ HTTP agreement on a real journey).

## Dependencies

No new EXTERNAL runtime dependency. DF0 adds workspace/transitive devDependencies to `packages/api` (parsimony rung 4 — reuse installed packages):

| Dependency | Version | Why | Rule 9 |
|---|---|---|---|
| `@usetheo/rag-sdk` | workspace:* | the real SDK client the runner injects | reuse — sibling workspace package |
| `@usetheo/rag-mcp` | workspace:* | `createServer` for the MCP invoker | reuse — sibling workspace package |
| `@modelcontextprotocol/sdk` | already installed (via mcp) | `InMemoryTransport` + `Client` for the in-process MCP round-trip | reuse — transitive, already in the tree |

CVE posture: no new external dependency ⇒ no new CVE surface.

## ADRs

### D1 — MCP e2e via in-process InMemoryTransport (not a subprocess)

**Decision:** the MCP invoker builds `createServer(sdk)` and connects an MCP `Client` to it via `InMemoryTransport.createLinkedPair()`; `callTool(name, args)` is a real MCP JSON-RPC round-trip in-process.

**Rationale:** it exercises the REAL MCP protocol (tool registration, schema validation, call/response) through to the real SDK → real HTTP dogfood server → real DB, with NO subprocess management (which would complicate the runner's bounded-teardown + always-exit-0 invariant). `InMemoryTransport` + `Client` are already installed (confirmed).

**Alternatives considered:** (a) spawn the MCP CLI subprocess + stdio JSON-RPC — rejected for DF0: subprocess lifecycle risks hanging the WARN-only always-exit-0 runner; a later milestone MAY add a stdio variant. (b) streamable-HTTP transport — heavier (a second HTTP listener) for no extra fidelity vs in-memory. (c) call tool handlers directly — rejected: bypasses the protocol layer, so it would not be a true MCP e2e.

**Consequences:** the in-process transport does not exercise the stdio framing; that is an explicit, documented gap for a follow-up (Unresolved Questions).

### D2 — Additive context (backward-compatible), not a breaking signature change

**Decision:** the runner passes `{ baseUrl, fetch, sdk, mcp }`; existing scenarios that destructure only `{ baseUrl, fetch }` are untouched. A shared `ScenarioContext` type is exported for new typed scenarios.

**Rationale:** s001/s002 are live evidence producers; a breaking context change would force-rewrite them for no benefit. Adding fields is structurally compatible in TypeScript (excess properties on a passed object are ignored by a narrower destructure).

**Alternatives considered:** rewrite all scenarios to the new type now — rejected (YAGNI + churns working evidence).

**Consequences:** two ctx shapes coexist transiently (local narrow ones + the shared wide one); new scenarios use the shared type.

## Dependency Graph

```
Phase 1
  T1.1 (ScenarioContext type + MCP invoker helper + unit test)
     ↓ (runner wires the invoker + sdk into the context)
  T1.2 (runner: construct sdk + mcp, pass in context, teardown; add api devDeps)
     ↓ (parity scenario needs the wired context)
Phase 2
  T2.1 (s000 parity scenario: create+list via fetch/sdk/mcp, assert agreement)
     ↓
Phase 3
  T3.1 (integration validation: dogfood-run green incl. s000; s001/s002 unchanged)
```

## Phase 1 — Multi-surface context + MCP invoker

### T1.1 — `ScenarioContext` type + `mcp-invoker` helper

#### Why this step
**Action:** add `packages/api/dogfood/_helpers/scenario-context.ts` exporting `ScenarioContext = { baseUrl, fetch, sdk, mcp }` (where `mcp` is `{ callTool(name, args): Promise<CallToolResult>; dispose(): Promise<void> }`), and `packages/api/dogfood/_helpers/mcp-invoker.ts` building `createServer(sdk)` + `InMemoryTransport.createLinkedPair()` + `Client`, returning the invoker.
**Reasoning:** the invoker is the load-bearing new capability (real MCP e2e); isolating it in a helper makes it unit-testable over a stub SDK client (ADR D1) before the runner wires it.

#### Files to edit
- `packages/api/dogfood/_helpers/scenario-context.ts` (NEW), `packages/api/dogfood/_helpers/mcp-invoker.ts` (NEW), `packages/api/dogfood/_helpers/mcp-invoker.test.ts` (NEW).

#### TDD
- RED (unit): `mcp_invoker_lists_and_calls_tools_over_in_memory_transport` — Given `createMcpInvoker(stubSdkClient)` where the stub SDK's `collections.list` returns a known page, When `invoker.callTool('list_collections', {})`, Then the result content contains the stub's collections (a real protocol round-trip). `mcp_invoker_dispose_closes_the_client` — Given a built invoker, When `dispose()`, Then a subsequent `callTool` rejects (transport closed). Uses a stub `RagClient` (no HTTP).
- GREEN: implement the invoker.
- REFACTOR: keep the builder a single function; no leaked transport globals.

#### Concurrency tests
`(none — single-threaded)` — the invoker is built + torn down sequentially by the runner; scenarios call tools in sequence.

#### Acceptance criteria
- `createMcpInvoker(sdkClient)` returns `{ callTool, dispose }` where `callTool` performs a real MCP JSON-RPC round-trip against `createServer(sdkClient)` over `InMemoryTransport`.
- `callTool('list_collections', {})` over a stub SDK returns the stub's data (proves the protocol path, not a mock).
- `dispose()` closes the client transport; a post-dispose `callTool` rejects with a typed/protocol error (no hang).
- No new external dependency (`git diff packages/api/package.json` shows only workspace/transitive additions).

#### DoD
- `pnpm --filter @usetheo/rag-api test dogfood/_helpers/mcp-invoker` green; `typecheck`/`lint` 0.

### T1.2 — Runner wires `sdk` + `mcp` into the context + teardown

#### Why this step
**Action:** in `runner.ts`, after `baseUrl` is known, construct `const sdk = new RagClient({ apiKey: dogfoodApiKey, baseURL: baseUrl })` and `const mcp = createMcpInvoker(sdk)`; pass `{ baseUrl, fetch: authedFetch, sdk, mcp }` to `mod.default`; add `await mcp.dispose()` to the teardown path (before pool close). Add the three devDeps to `packages/api/package.json`.
**Reasoning:** the runner is the composition root (ADR D2); the SDK uses `baseURL` + its own Bearer (so it exercises real auth independently of `authedFetch`). Teardown must dispose the MCP client so the always-exit-0 + bounded-teardown invariant holds (`rules/dogfood-run-golden-rule.md`).

#### Files to edit
- `packages/api/dogfood/runner.ts` (construct sdk + mcp, pass in context, dispose in teardown).
- `packages/api/package.json` (devDeps).

#### TDD
- RED (unit) `test_build_scenario_context_exposes_all_surfaces`: **Given** `buildScenarioContext({ baseUrl, fetch, apiKey })` (the context assembly extracted from `runner.ts` into a testable factory), **When** it is called, **Then** `expect(ctx.baseUrl).toBe(baseUrl)` AND `expect(ctx.sdk).toBeInstanceOf(RagClient)` AND `expect(typeof ctx.mcp.callTool).toBe('function')`. Full runner boot is covered by T3.1.
- GREEN: implement the factory + wire it in `runner.ts`.
- REFACTOR: `runner.ts` stays readable — one `buildScenarioContext` call.

#### Concurrency tests
`(none — single-threaded)` — context assembly is synchronous; the runner runs scenarios sequentially.

#### Failure scenarios
Covered in `## Failure scenarios` (SDK construction with a bad baseURL; MCP invoker build failure must not wedge teardown).

#### Acceptance criteria
- A unit test asserts `buildScenarioContext({ baseUrl, fetch, apiKey })` returns an object where `expect(ctx.sdk).toBeInstanceOf(RagClient)` and `expect(typeof ctx.mcp.callTool).toBe('function')`.
- A test asserts `mcp.dispose()` resolves within the bounded teardown budget (`await expect(mcp.dispose()).resolves.toBeUndefined()`), so the runner still exits 0.
- `git diff packages/api/package.json` adds exactly `@usetheo/rag-sdk`, `@usetheo/rag-mcp`, `@modelcontextprotocol/sdk` under devDependencies and nothing under dependencies.
- `pnpm --filter @usetheo/rag-api dogfood-run` still discovers + passes s001 and s002 unchanged (their sub-case counts equal the pre-DF0 baseline).

#### DoD
- `pnpm --filter @usetheo/rag-api test dogfood` (unit) green; `typecheck`/`lint` 0; CHANGELOG updated.

## Phase 2 — Parity proof scenario

### T2.1 — `s000-multisurface-parity` scenario

#### Why this step
**Action:** add `scenarios/s000-multisurface-parity/scenario.ts` with sub-cases: (1) create a collection via raw `fetch`; (2) create a collection via `sdk.collections.create`; (3) `list_collections` via `mcp.callTool` returns BOTH; (4) `sdk.collections.list` and raw `GET /v1/collections` agree with the MCP view (parity). Returns the `ScenarioResult`.
**Reasoning:** this is the wiring proof (pillar a: the sdk+mcp context fields are exercised by a real scenario) + the first real tri-surface e2e — the concrete evidence that DF0 works.

#### Files to edit
- `packages/api/dogfood/scenarios/s000-multisurface-parity/scenario.ts` (NEW).

#### TDD
- RED (integration, via dogfood-run) `test_parity_across_fetch_sdk_mcp`: **Given** the wired context, **When** the scenario creates a collection via `fetch` and another via `sdk.collections.create`, **Then** `expect(mcpListIds).toEqual(expect.arrayContaining([fetchId, sdkId]))` AND `expect(sdkListIds.sort()).toEqual(httpListIds.sort())` — the three surfaces see the same ids. Fails first because the sdk/mcp context is not wired / the scenario does not exist.
- GREEN: implement the scenario against the wired context.
- REFACTOR: shared assert helper for "collection id present in surface X".

#### Concurrency tests
`(none — single-threaded)` — the parity scenario runs its sub-cases sequentially against one server.

#### Acceptance criteria
- The scenario creates collections via `fetch` AND via `sdk`, and reads them back via raw HTTP, SDK, and MCP `list_collections` — asserting all three surfaces see the same collection ids (parity).
- The returned `ScenarioResult` has `outcome === 'pass'`, `passed === sub_cases`, and `failed === 0` on a green run.
- `grep -c "mock\|stub\|vi\.fn" scenario.ts` returns 0 — the scenario constructs no test double, using only the injected `fetch`/`sdk`/`mcp` against real infrastructure (dogfood invariant).

#### DoD
- `THEORAG_PG_URI=… OPENAI_API_KEY=… pnpm --filter @usetheo/rag-api dogfood-run` discovers s000 and it passes; evidence file written with s000 in the `scenarios[]` array.

## Phase 3 — Integration validation

### T3.1 — dogfood-run green (multi-surface) + backward-compat

#### Why this step
**Action:** run the full `dogfood-run` and confirm: s000 (tri-surface) + s001 + s002 all pass, the verdict is `DOGFOOD_PASS`, and the evidence file lists all three scenarios. Write the implementation summary.
**Reasoning:** the eat-your-own-cooking gate — DF0 is done only when a real multi-surface dogfood run is green end-to-end on real infrastructure.

#### Files to edit
- `packages/api/dogfood/d0-evidence.test.ts` (NEW) — evidence guard.

#### TDD
- RED: `test_d0_multisurface_context_is_wired` — Given the repo, When the guard runs, Then it asserts (a) `_helpers/mcp-invoker.ts` exists and exports `createMcpInvoker`, (b) `_helpers/scenario-context.ts` exports a `ScenarioContext` referencing `sdk` + `mcp`, and (c) the `s000-multisurface-parity/scenario.ts` exists. Fails first until the artifacts exist.
- GREEN: the T1/T2 artifacts make it pass.

#### Concurrency tests
`(none — single-threaded)` — validation runs the suites + one dogfood-run.

#### Acceptance criteria
- `pnpm --filter @usetheo/rag-api test` green (unit); `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- A real `dogfood-run` (real PG + OpenAI) emits `DOGFOOD_PASS` with s000/s001/s002 in the evidence `scenarios[]`.
- CHANGELOG updated; no new external dependency.

#### DoD
- All gates green; implementation summary at `.claude/knowledge-base/implementations/dogfood-d0-multisurface-implementation.md` with the wiring-triad checklist.

## Coverage Matrix

| Goal claim / DF0 DoD item | Task(s) |
|---|---|
| Runner injects a real SDK client into the scenario context | T1.2 |
| Runner injects a real MCP protocol invoker (in-process InMemoryTransport) | T1.1, T1.2 |
| Context is additive / backward-compatible (s001/s002 unchanged) | T1.2 |
| A scenario exercises one journey via fetch + SDK + MCP with parity | T2.1 |
| dogfood-run green multi-surface + evidence; gates + no new external dep | T3.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| MCP invoker (in-process) does not exercise stdio framing. | MEDIUM | Documented gap (Unresolved Questions); a stdio-transport variant is a follow-up milestone. In-process still exercises the full MCP protocol layer (registration, schema, call/response). | plan owner |
| Adding `@usetheo/rag-sdk`/`@usetheo/rag-mcp` devDeps to api creates a workspace cycle (mcp→sdk, api→mcp+sdk). | MEDIUM | devDependencies only (not runtime); dogfood is test/ops infra, never bundled into the api runtime. No import cycle in production code. | plan owner |
| MCP invoker teardown could hang the always-exit-0 runner. | MEDIUM | `dispose()` is awaited inside the existing bounded-teardown; the `process.exit(0)` backstop remains. | plan owner |
| SDK's own Bearer differs from `authedFetch` → auth drift. | LOW | Both use the same `dogfoodApiKey`; the parity scenario would fail loudly if auth diverged. | plan owner |

## Unresolved Questions

- Stdio-transport MCP e2e (real subprocess framing) is deferred to a follow-up — the in-process InMemoryTransport is the DF0 scope and covers the protocol layer. (Documented, not blocking.)

## Failure scenarios

External I/O touched: the HTTP dogfood server (via SDK + MCP-through-SDK) and Postgres.

- **SDK constructed with an unreachable baseURL.** Failure mode: `sdk.collections.list()` rejects. The parity scenario reports the sub-case as `fail` (never throws out of the runner) — the runner's per-scenario try/catch already converts a throw to `outcome: 'fail'` (`runner.ts:353`).
- **MCP invoker build fails (server/transport error).** Failure mode: `createMcpInvoker` throws at runner setup. Handled: the runner catches it and emits `DOGFOOD_BLOCKED` reason `mcp_invoker_build_failed` (bounded, always exits 0) rather than hanging.
- **A surface disagrees (parity break).** Failure mode: the SDK create succeeds but the MCP `list_collections` omits it. The scenario asserts set-equality of collection ids across surfaces → the sub-case fails with a clear diff — the exact signal DF0 exists to catch.

## Global Definition of Done

- [ ] T1.1–T3.1 committed atomically referencing the task id.
- [ ] `pnpm --filter @usetheo/rag-api test` green; a real `dogfood-run` emits `DOGFOOD_PASS` with s000/s001/s002.
- [ ] `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] Scenario context is `{ baseUrl, fetch, sdk, mcp }`; s001/s002 unchanged (backward-compat).
- [ ] No new EXTERNAL dependency (`git diff packages/api/package.json` shows only workspace/transitive).
- [ ] CHANGELOG updated; implementation summary written; `/review` = READY_TO_MERGE.
