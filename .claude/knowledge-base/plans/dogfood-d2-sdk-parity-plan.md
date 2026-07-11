---
slug: dogfood-d2-sdk-parity
milestone_id: DF2
created_at: 2026-07-10
goal: Dogfood the @usetheo/rag-sdk client end-to-end through its resource methods against the real server, proving the SDK works (not just its unit tests) and stays in parity with the HTTP surface.
---

# Dogfood DF2 — SDK parity coverage

## Goal

Add an `s012-sdk-journeys` dogfood scenario that drives the injected `ctx.sdk` (`RagClient`) through its non-OpenAI resource methods (collections CRUD, api_keys, members) against the real HTTP server + Postgres, asserting each SDK call succeeds and that a resource created via the SDK is visible via the SDK's own list — verified by a green `dogfood-run` listing s012 in the evidence `scenarios[]`.

## Context

DF0 injected a real `RagClient` into every scenario (`ScenarioContext.sdk`) and proved SDK↔HTTP↔MCP parity for one journey (s000, 4/4). Today the SDK has unit tests only — **zero end-to-end dogfood** of the client against a live server for its full resource surface. The owner mandate is 100% system coverage across surfaces (`ROADMAP-dogfood.md`); DF2 is the SDK half. It reuses the DF0 `ctx.sdk` — no runner change, no production-code change. The OpenAI-bound SDK methods (`sdk.retrievals`, `sdk.answers`) mirror the HTTP scenarios s003/s004 and ship with them; DF2 covers the deterministic, free resources. Complies with `rules/testing.md` (real-infra E2E, no mocks) and the WARN-only dogfood invariant (`rules/dogfood-run-golden-rule.md § 4`).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/api/dogfood/scenarios/s012-sdk-journeys/scenario.ts` | 0 (NEW) | c601cc8 | Drives `ctx.sdk.collections.*` + `ctx.sdk.apiKeys.*` + `ctx.sdk.members.*` end-to-end. |

### Current callers / dependents

- The scenario is glob-discovered by `packages/api/dogfood/runner.ts:344` and receives the DF0 `ScenarioContext` (`ctx.sdk` is a `RagClient` bound to the dogfood `baseUrl` + key — `scenario-context.ts:buildScenarioContext`). No runner change.
- SDK resources consumed: `sdk.collections` (create/list/retrieve/update/delete), `sdk.apiKeys` (create/list/del), `sdk.members` (add/list/update/remove) — `packages/sdk/src/resources/*`. No SDK change.
- The SDK types: `Collection` (`.id`), `CreatedApiKey` (`{ key: { id }, raw_key }`), `Member` (`{ user_id, email, role }`) — `packages/sdk/src/types.ts`.

### Domain glossary

- **SDK journey** — a resource lifecycle driven through `RagClient` methods (not raw `fetch`).
- **SDK parity** — a resource created via `sdk.X.create` is retrievable via `sdk.X.list`/`retrieve`, proving the typed client agrees with the server it wraps.
- **Sub-case** — one asserted SDK-method interaction (the `passed`/`failed` unit of `ScenarioResult`).

### Architecture boundaries affected

- **No production-code change** — DF2 adds one ops-infra scenario. SDK + handlers unchanged.
- **Package:** `packages/api/dogfood/scenarios/s012-sdk-journeys/` only.

## Prior Art & Related Work

- **DF0 s000** — already exercised `sdk.collections.create/list` for parity; s012 extends SDK coverage to full CRUD + api_keys + members.
- **DF1** — the HTTP scenarios (s001/s008/s009) whose SDK equivalents s012 mirrors (parity check).
- **Memory** [[feedback-sdk-review-against-live-handlers]] — type/verify the SDK against the live handlers; s012 is exactly that, end-to-end.

## Dependencies

No new dependency — the scenario uses the DF0-injected `ctx.sdk`.

| Dependency | Version | Why | Rule 9 |
|---|---|---|---|
| (none) | — | reuse `ctx.sdk` (`@usetheo/rag-sdk`, already a DF0 devDep) | no new dep |

CVE posture: no dependency change ⇒ no new CVE surface.

## ADRs

### D1 — One SDK scenario over the deterministic resources

**Decision:** cover the SDK's non-OpenAI resources (collections, api_keys, members) in one cohesive `s012-sdk-journeys` scenario; the OpenAI-bound `sdk.retrievals`/`sdk.answers` ship with the DF1 s003/s004 corpus.

**Rationale:** one scenario keeps the SDK journeys cohesive + reviewable and reuses one server boot; splitting per-resource would churn folders for little gain (YAGNI). Deterministic resources give a free, reproducible SDK proof.

**Alternatives considered:** one scenario per SDK resource (churn); fold SDK asserts into the HTTP scenarios (muddies HTTP-vs-SDK separation). Rejected.

**Consequences:** the SDK retrieval/answer methods are proven alongside s003/s004, not in s012.

### D2 — Assert the typed call resolves + round-trips, not exact data

**Decision:** each sub-case asserts the SDK method resolves without throwing AND that a created resource's id round-trips through the SDK's list, NOT exact field values.

**Rationale:** the SDK throws a typed `RagAPIError` on non-2xx; a resolved call already proves the status contract. Round-tripping the id proves create+list agree. Exact-data asserts would be flaky.

**Alternatives considered:** assert raw HTTP status via the SDK — the SDK abstracts status into typed errors, so "resolved vs threw" is the SDK-level contract. Rejected the raw-status approach.

**Consequences:** s012 proves SDK reachability + round-trip, not business-logic correctness (unit tests own that).

## Dependency Graph

```
Phase 1
  T1.1 s012-sdk-journeys (collections CRUD + api_keys + members via ctx.sdk)
     ↓
Phase 2
  T2.1 integration validation: dogfood-run green with s012 in evidence
```

## Phase 1 — SDK journeys scenario

### T1.1 — `s012-sdk-journeys` scenario

#### Why this step
**Action:** add `scenarios/s012-sdk-journeys/scenario.ts`: via `ctx.sdk`, create a collection (`collections.create`), retrieve + update + list it (assert the created id is in the list), delete it; create an api key (`apiKeys.create`) and assert the returned `key.id` appears in `apiKeys.list`, then `apiKeys.del`; add a member (`members.add`) and assert the email appears in `members.list`, then `members.update` + `members.remove`. Each SDK call wrapped so a `RagAPIError` becomes a `fail` sub-case (never throws out of the runner).
**Reasoning:** this is the SDK wiring proof (pillar a: `ctx.sdk` is exercised end-to-end) + SDK↔server parity across three resources.

#### Files to edit
- `packages/api/dogfood/scenarios/s012-sdk-journeys/scenario.ts` (NEW).

#### TDD
- RED (integration, via dogfood-run) `test_sdk_resource_journeys_round_trip`: **Given** the injected `ctx.sdk`, **When** the scenario creates a collection + api key + member via the SDK and lists each, **Then** `expect(collectionListIds).toContain(createdColId)` AND `expect(apiKeyListIds).toContain(created.key.id)` AND `expect(memberEmails).toContain(addedEmail)` — fails first (scenario absent).
- GREEN: implement the three SDK lifecycles.
- REFACTOR: a `sdkSub(name, fn)` wrapper turning a resolved SDK call into a passing sub-case and a throw into a failing one.

#### Concurrency tests
`(none — single-threaded)` — sub-cases run sequentially against one server.

#### Failure scenarios
Covered in `## Failure scenarios` — a `RagAPIError` from any SDK method marks the sub-case `fail` with the error's HTTP status; the run never throws (WARN-only).

#### Acceptance criteria
- The scenario calls `ctx.sdk.collections.create/retrieve/update/list/delete`, `ctx.sdk.apiKeys.create/list/del`, and `ctx.sdk.members.add/list/update/remove` — each sub-case passes when the call resolves.
- A collection created via `sdk.collections.create` has its id present in `sdk.collections.list` (`expect(ids).toContain(id)`); likewise the api key id via `sdk.apiKeys.list` and the member email via `sdk.members.list`.
- `grep -c "mock\|stub\|vi\.fn\|fetch(" scenario.ts` returns 0 — the scenario uses ONLY `ctx.sdk` (no raw fetch), proving the typed client works.

#### DoD
- `pnpm --filter @usetheo/rag-api dogfood-run` shows s012 `outcome: 'pass'`; `typecheck`/`lint` 0.

## Phase 2 — Integration validation

### T2.1 — dogfood-run green with SDK coverage

#### Why this step
**Action:** run `dogfood-run`; confirm s012 is discovered and `outcome: 'pass'`, and write the implementation summary noting which SDK methods are now dogfooded. Add an evidence-guard test.
**Reasoning:** the eat-your-own-cooking gate — DF2 is done when the SDK client is proven end-to-end on real infra.

#### Files to edit
- `packages/api/dogfood/d2-sdk-evidence.test.ts` (NEW) — a guard asserting the s012 scenario exists and uses `ctx.sdk`.

#### TDD
- RED `test_sdk_scenario_uses_the_injected_client`: **Given** the repo, **When** the guard reads `s012-sdk-journeys/scenario.ts`, **Then** `expect(src).toContain('ctx.sdk.')` AND `expect(src).not.toMatch(/ctx\.fetch\(/)` — fails first until the scenario exists.
- GREEN: the T1.1 scenario makes it pass.

#### Concurrency tests
`(none — single-threaded)`.

#### Acceptance criteria
- `pnpm --filter @usetheo/rag-api test` green; `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- A real `dogfood-run` lists s012 with `outcome: 'pass'`.
- CHANGELOG updated; the guard `test_sdk_scenario_uses_the_injected_client` passes.

#### DoD
- All gates green; implementation summary at `.claude/knowledge-base/implementations/dogfood-d2-sdk-parity-implementation.md` listing the dogfooded SDK methods.

## Coverage Matrix

| Goal claim / DF2 DoD item | Task(s) |
|---|---|
| SDK collections CRUD dogfooded via ctx.sdk | T1.1 |
| SDK api_keys dogfooded via ctx.sdk | T1.1 |
| SDK members dogfooded via ctx.sdk | T1.1 |
| Created-via-SDK resources round-trip through the SDK list | T1.1 |
| dogfood-run green with s012; gates + evidence guard | T2.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| SDK method names drift from the server routes. | MEDIUM | s012 IS the drift detector — a renamed/broken SDK method makes the sub-case fail loudly on real infra. | plan owner |
| api_keys create requires `admin` role the dogfood key may lack. | LOW | The dogfood key holds `admin` (s008 HTTP create returned 201); if not, the sub-case fails with the SDK's typed 403 — surfaced, WARN-only. | plan owner |
| SDK list pagination hides a just-created id beyond page 1. | LOW | The scenario requests a large `limit` (100) so freshly-created ids are on the first page. | plan owner |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O touched: the HTTP server (via the SDK) + Postgres.

- **An SDK method throws `RagAPIError`.** Failure mode: a non-2xx (e.g. 403 on api_keys create). The `sdkSub` wrapper catches it and records `fail` with the error's HTTP status — never throws out of the runner (`runner.ts:353`).
- **The server is unreachable.** Failure mode: the SDK's fetch rejects. Same wrapper → `fail` with the error message; the run continues (WARN-only).
- **A created id is absent from the SDK list.** Failure mode: create succeeded but list omits it (paging/consistency). The sub-case asserts `expect(ids).toContain(id)` and fails with a clear message — the exact parity break DF2 exists to catch.

## Global Definition of Done

- [ ] T1.1–T2.1 committed atomically referencing the task id.
- [ ] `pnpm --filter @usetheo/rag-api test` green; a real `dogfood-run` lists s012 `pass`.
- [ ] `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] s012 uses ONLY `ctx.sdk` (no raw fetch); the evidence guard passes.
- [ ] No new dependency (`git diff packages/api/package.json` empty).
- [ ] CHANGELOG updated; implementation summary written; `/review` = READY_TO_MERGE.
