# Edge Case Review — v9-m2-graphrag-excision (PLAN phase)

Date: 2026-07-26
Plan: `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md` (v1.0)
Tasks analyzed: 11 (T0.1, T1.1, T1.2, T2.1, T2.2, T2.3, T2.4, T3.1, T3.2, T3.3, Final Phase)
Cases found: 21 (EDGE: 9, NEGATIVE: 12 | MUST FIX: 8, SHOULD TEST: 7, DOCUMENT: 6)

> Distinct from `v9-m2-graphrag-excision-edge-cases-2026-07-26.md`, which reviewed the **discovery**
> plan. This report reviews the **implementation** plan.

> **Review lens for a deletion milestone.** The usual input-boundary questions still apply (the enum is
> a boundary; the `/graph` query params are a boundary), but the dominant risk class here is different:
> a deletion plan's edge cases live in **task ordering** (does the tree compile between commits?), in
> **assertions that pass vacuously** (a grep or regex that cannot match what it claims to check), and in
> **collateral deletion** (removing a symbol whose surviving caller was not enumerated). Six of the eight
> MUST FIX items are of those three kinds.

## MUST FIX

### EC-1: Phase 1 leaves `packages/core` un-lintable for the whole of Phase 2

- **Affected task:** T1.2 (consequences run through T3.3)
- **Kind:** NEGATIVE (invalid intermediate state)
- **Family:** State
- **Scenario:** T1.2 deletes `domain/query-classifier` and `packages/core/eval/router-retriever.ts`, but `packages/core/eval/run-v8-m1-hypothesis.ts:271` and `run-v8-m2-scale-law.ts:214` also import `routerPolicy`, and those files are not deleted until T3.3. `packages/core`'s lint script explicitly globs `'eval/**/*.ts'` (`packages/core/package.json` § scripts.lint), so `pnpm -r lint` fails from T1.2 until T3.3 — across four intervening tasks.
- **Impact:** T1.2's own DoD (`pnpm -r lint` zero warnings) is unsatisfiable as written, and `.claude/rules/cycle-implement.md § Hard gates (per iteration)` requires a green suite and a clean linter **before commit**. The halt-loop stalls at T1.2 and the failure reads as a mistake rather than a planned sequence.
- **Suggested fix:** move the deletion of the v8 eval family (`run-v8-m1-hypothesis.ts`, `run-v8-m2-scale-law.ts`, `run-v8-m5-hierarchical.ts`, `run-v8-m6-posture.ts`, `run-v8-m8-northstar.ts`, `run-v8-scale-eval.ts`, `run-graphrag-baseline.ts`, `run-graphrag-global-gate.ts`) and their npm scripts from T3.3 into T1.2, so the task that removes `routerPolicy` also removes every file importing it.

### EC-2: T2.2 and T2.3 both declare an expected typecheck failure, so three consecutive tasks cannot commit

- **Affected task:** T2.2, T2.3, T2.4
- **Kind:** NEGATIVE (invalid intermediate state)
- **Family:** State
- **Scenario:** T2.2's DoD says typecheck may fail on `pipeline/index.ts` and `worker.ts` "closed by T2.4 and T3.1"; T2.3's DoD repeats the allowance. `pipeline/index.ts:120-127` re-exports four names T2.2 deletes, so the barrel breaks the moment T2.2 lands and stays broken through T2.3.
- **Impact:** the same hard-gate violation as EC-1, compounded — a three-task red window is indistinguishable from a botched deletion, and any real regression introduced in T2.3 is masked by the pre-existing red.
- **Suggested fix:** narrow the barrel **inside the task that deletes the module** — T2.2 removes `pipeline/index.ts:120-127` and `extraction/index.ts` in its own commit, T2.3 removes `pipeline/index.ts:102-113,119` and `graph-store/index.ts` in its own commit, leaving T2.4 responsible only for the stages, the `GraphStore` port and `pipeline/types.ts`.

### EC-3: The custom Zod message may never reach the 422 body

- **Affected task:** T1.1
- **Kind:** NEGATIVE (invalid input, wrong error surface)
- **Family:** Format
- **Scenario:** the plan asserts `REMOVED_STRATEGY_MESSAGE` on `RetrievalStrategySchema` *and* in the HTTP 422 body's `detail`, but never verifies that the existing error middleware propagates a zod issue's `message`. Middlewares commonly render `path: code` (`strategy: invalid_enum_value`) or a fixed `invalid_request` string, in which case the schema-level assertion passes while the client-facing one fails — or worse, the client sees a generic message and the milestone's whole thesis (a typed error that *names* the removal) is unmet.
- **Impact:** the Goal's named metric is half-satisfied, and the failure surfaces late — after the enum edit is already spread across seven files.
- **Suggested fix:** add a first step to T1.1 that reads the 422 formatter used by `POST /v1/retrievals` and pins the propagation with a test **before** editing the enum; if the formatter drops `message`, the fix belongs in the formatter, not in a per-schema workaround.

### EC-4: `z.enum(values, { message })` may not be the parameter key the installed zod honors

- **Affected task:** T1.1
- **Kind:** NEGATIVE (invalid API usage)
- **Family:** Format
- **Scenario:** the plan's pseudo-code passes `{ message: REMOVED_STRATEGY_MESSAGE }` as `z.enum`'s second argument. In zod 3 the enum's create-params historically carry `invalid_type_error` / `required_error` / `errorMap`, and an *invalid enum value* is not an invalid **type** — so the wrong key silently yields the default `"Invalid enum value. Expected 'vector' | 'keyword' | 'hybrid', received 'graph'"` and the exact-message assertion fails with a confusing diff.
- **Impact:** a debugging detour on the milestone's headline behavior, at the exact point where the plan's own test demands an **exact** string (`.claude/rules/testing.md` § 4.1).
- **Suggested fix:** T1.1 determines the correct mechanism against the installed zod version before writing the schema — most likely an `errorMap` returning the message for `invalid_enum_value` — and records the chosen mechanism in the task's Deep Dives.

### EC-5: The lockfile assertion cannot match a pnpm lockfile key and would pass vacuously

- **Affected task:** T3.2
- **Kind:** NEGATIVE (assertion that cannot fail)
- **Family:** Format
- **Scenario:** the RED test asserts zero lines matching `/^\s{2,}(graphology|graphology-communities-louvain|seedrandom|@types\/seedrandom):/`. pnpm lockfiles key packages as `name@version:` (e.g. `graphology@0.26.0:`), so the regex — which requires a colon immediately after the name — matches nothing whether or not the dependency was removed.
- **Impact:** this is precisely the graphrag failure mode the task cites as prior art (`.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` claims a removal the manifest contradicts). A green test would certify a removal that did not happen.
- **Suggested fix:** assert against the lockfile's `importers:` section for `packages/core` (where direct dependencies are listed by bare name) rather than the flat `packages:` section, and allow the `name@version` key form in the pattern.

### EC-6: Removing `countByWorkspace` may delete a tenant-isolation assertion

- **Affected task:** T2.4
- **Kind:** NEGATIVE (removal of a security guarantee)
- **Family:** Permission
- **Scenario:** `GraphStore.countByWorkspace` (`graph-store.ts:88`) has no production caller, but it is described as a tenant-isolation test helper. If any integration test proves "workspace B cannot see workspace A's graph rows" by comparing counts, removing the method removes that proof.
- **Impact:** `.claude/rules/parsimony-ladder.md § Never on the chopping block` forbids trading security coverage for terseness; a silently dropped isolation test in a multi-tenant product is the worst class of collateral deletion.
- **Suggested fix:** T2.4 greps `countByWorkspace` across `packages/*/tests` and `packages/*/src/**/*.test.ts` first; if any test asserts cross-workspace isolation with it, keep the method (it is three lines) or port the assertion to a direct SQL count in the same commit.

### EC-7: The `graph-token-cap.ts` rename does not enumerate all importers

- **Affected task:** T3.1
- **Kind:** NEGATIVE (incomplete refactor)
- **Family:** Input
- **Scenario:** the task lists `app.ts:70` and `worker.ts` as the importers to update, but `packages/api/dogfood/runner.ts:289` calls `isEnvFlagTrue`, which lives in that same file. `runner.ts` is not compiled by `pnpm --filter looprag-api typecheck` if the dogfood harness sits outside the tsconfig include, so the break surfaces only at `dogfood-run` time in the Final Phase.
- **Impact:** a late, environment-dependent failure on the one gate that needs real Postgres and a real OpenAI key — the most expensive place to discover a missing import.
- **Suggested fix:** T3.1 runs `grep -rn "graph-token-cap" packages/` and updates every hit, and its acceptance criteria assert zero remaining references to the old module specifier anywhere under `packages/`.

### EC-8: `/v1/collections/{id}/graph` keeps a `level` query parameter that becomes provably inert

- **Affected task:** T2.3
- **Kind:** EDGE (a valid input at every value produces the same result)
- **Family:** Input
- **Scenario:** `listGraph` uses `level` only to correlate a node against `graph_communities` (`graph-store.ts:280-285`). After this milestone nothing ever writes that table, so `level=0` and `level=99` return byte-identical responses with `community_key: null` throughout. The plan keeps the parameter and rewrites its description.
- **Impact:** the milestone would ship a documented public query parameter that structurally cannot change the response — the same "silent no-op public surface" defect it exists to remove, recreated one layer down. Leaving it undecided also lets a reviewer reasonably read the plan as inconsistent with its own thesis.
- **Suggested fix:** make the decision explicit in ADR D6 — either drop `level` from the route (and from `listGraph`'s options) now, or state in one sentence that it is retained-but-inert pending the wiki-store slice, with the OpenAPI description saying so verbatim.

## SHOULD TEST

### EC-9: The falsification-denial test can pass with zero sections checked

- **Affected task:** T0.1
- **Kind:** NEGATIVE
- **Suggested test:** `adr_0009_falsification_guard_actually_split_the_document()` — after splitting the body on `## Why this is NOT a falsification`, assert the split produced **at least 2 parts** before scanning the others. Without it, a reworded heading makes `adr_0009_never_claims_falsification_outside_the_denial_section()` scan an empty set and pass, silently disarming the milestone's central honesty guard.

### EC-10: The answer cache may serve a pre-deploy `graph` entry to a post-deploy request

- **Affected task:** T1.1
- **Kind:** EDGE (valid state at a deployment boundary)
- **Suggested test:** `answer_cache_key_for_surviving_strategies_is_unchanged_by_the_enum_narrowing()` — assert the keys `answerCacheKey` produces for `vector`, `keyword` and `hybrid` are byte-identical to the pre-change values (pin them as literals). If the derivation ever omitted an unrecognized strategy rather than including it, a cached `graph` answer could be reachable from a `vector` request after deploy; the pinned keys prove the derivation did not shift.

### EC-11: The MCP-surface rejection message is asserted only at schema level

- **Affected task:** T1.1
- **Kind:** NEGATIVE
- **Suggested test:** `mcp_retrieve_tool_surfaces_a_message_naming_the_removal()` — invoke the MCP `retrieve` tool with `strategy:'graph'` and assert the returned error text contains the removal wording, not merely that `safeParse` failed. An MCP client sees the tool's error, not zod's `success` flag.

### EC-12: The OKF `empty_source` guard is not pinned against the extraction narrowing

- **Affected task:** T2.2
- **Kind:** NEGATIVE
- **Suggested test:** `okf_materialization_rejects_an_empty_source_collection()` — POST the materialization route against a collection whose documents carry no `raw_content` and assert 422 `empty_source` (`documents.ts:237`). T2.2 edits the module the handler depends on; this pins the guard that stops `createHeuristicExtractor().extract('')` from ever being reached.

### EC-13: `limit=0` on the surviving graph route

- **Affected task:** T2.3
- **Kind:** EDGE
- **Suggested test:** `graph_route_with_limit_zero_returns_an_empty_node_set()` — `intParam` (`graph.ts:44-49`) rejects negatives but accepts `0`, so `?limit=0` reaches `LIMIT 0`. Assert 200 with `{nodes: [], edges: []}` and **not** a 500, so the boundary behavior is recorded rather than discovered.

### EC-14: The `overrides` test seam narrows and may break unlisted tests

- **Affected task:** T1.1
- **Kind:** EDGE
- **Suggested test:** before editing, `grep -rn "overrides.*graph\|overrides.*global" packages/api` and add each hit to T1.1's `#### Files to edit`. `RetrieverSelectionOptions.overrides` is `Partial<Record<RetrievalStrategy, Retriever>>`; narrowing the union turns every `overrides: { graph: stub }` into a compile error, and the plan currently enumerates only the four `*-strategy.test.ts` files.

### EC-15: `s000-multisurface-parity` may enumerate strategies

- **Affected task:** T3.3
- **Kind:** NEGATIVE
- **Suggested test:** `grep -n "graph\|global" packages/api/dogfood/scenarios/s000-multisurface-parity/scenario.ts` before declaring the scenario list final. The plan deletes s015–s019 and s021 but keeps s000, which asserts parity across API + SDK + MCP; if it iterates the strategy enum, it breaks without being on the deletion list.

## DOCUMENT

### EC-16: A caller sending `strategy: ''` receives a message naming `graph` and `global`

- **Kind:** NEGATIVE
- **Accepted risk:** the message leads with the positive list ("must be one of: vector, keyword, hybrid"), so it is correct even for a caller who sent neither removed value. Branching the message per input would add a special case for a cosmetic gain.

### EC-17: The ADR 0006 one-line-diff criterion is brittle

- **Kind:** EDGE
- **Accepted risk:** `git diff --numstat` reporting exactly `1`/`1` breaks if an editor normalizes a trailing newline. The intent — "the body is not rewritten" — survives a manual check; a reviewer can read the diff.

### EC-18: `LOOPKNOWLEDGE_QUERY_ROUTER=1` and `LOOPKNOWLEDGE_GRAPH_EXTRACTION=true` become silently unread

- **Kind:** NEGATIVE
- **Accepted risk:** already argued in T1.2 and T3.1 — adding a warning path for a removed feature is new surface for something that no longer exists. The CHANGELOG is the notification channel, consistent with ADR D2's release-note discipline.

### EC-19: The SDK's published `.d.ts` narrows, breaking any pinned consumer at compile time

- **Kind:** NEGATIVE
- **Accepted risk:** ADR D2 measured the npm channel empty (404 × 4 at `0.0.0-rc.0`). The break is structural, not measured, and the release note says so.

### EC-20: The `17 scenarios` count is a brittle acceptance criterion

- **Kind:** EDGE
- **Accepted risk:** 23 − 6 = 17 holds only while no concurrent slice adds a scenario. The companion assertion (`dogfood_runner_discovers_only_surviving_scenarios()`) checks the property that actually matters, so the count is a convenience check, not the guarantee.

### EC-21: A dashboard reading `body.router` gets `undefined` after T1.2

- **Kind:** EDGE
- **Accepted risk:** the `router` block is present today **only** when `LOOPKNOWLEDGE_QUERY_ROUTER` is on, and that flag is removed with it, so no default-configuration response shape changes. Any consumer already had to treat the block as optional.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T0.1 | 1 | 1 | 0 | 1 | 1 |
| T1.1 | 3 | 3 | 2 | 3 | 1 |
| T1.2 | 1 | 2 | 1 | 0 | 2 |
| T2.1 | 0 | 0 | 0 | 0 | 0 |
| T2.2 | 0 | 2 | 1 | 1 | 0 |
| T2.3 | 2 | 1 | 2 | 1 | 0 |
| T2.4 | 1 | 2 | 2 | 0 | 0 |
| T3.1 | 0 | 1 | 1 | 0 | 1 |
| T3.2 | 0 | 1 | 1 | 0 | 0 |
| T3.3 | 1 | 1 | 0 | 1 | 1 |
| Final | 0 | 0 | 0 | 0 | 0 |

(EC-2 spans T2.2/T2.3/T2.4 and is counted once per affected task's MUST FIX column; the case total of 21 counts it once.)

**Coverage check:** every task touching an input boundary carries at least one EDGE and one NEGATIVE case. T2.1 (delete two retriever files and two barrel lines) legitimately has neither lens: it removes files with no surviving caller and introduces no input path — the honest note rather than an invented case. The Final Phase is a verification chain over the other tasks' boundaries and inherits their cases.

**Verdict:** PLAN NEEDS ADJUSTMENT

Eight MUST FIX items. Two of them (EC-1, EC-2) are **sequencing defects that make five of the eleven tasks uncommittable as ordered**, and two more (EC-5, EC-9) are **assertions that cannot fail**, which is a worse outcome than a missing test because they certify a result nobody verified. EC-3 and EC-4 both sit on the milestone's headline behavior; EC-6 and EC-7 are collateral-deletion risks; EC-8 is the plan's own thesis applied to a decision it left half-made. None of the fixes requires new abstraction — six are reorderings or greps, one is an assertion rewrite, one is a sentence in an ADR.
