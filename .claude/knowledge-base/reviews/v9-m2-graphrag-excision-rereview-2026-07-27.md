# Re-review: v9-m2-graphrag-excision (2nd pass, fix batch)

**Date:** 2026-07-27
**Verdict:** READY_TO_MERGE
**Scope:** `1210eca7..HEAD` — the 7 fix commits plus the 3 MEDIUM closures
**Upstream:** `v9-m2-graphrag-excision-review-2026-07-27.md` (NEEDS_FIXES, 9 HIGH, 61 findings, 7 agents)

## Verdict

`READY_TO_MERGE` — **0 BLOCKER, 0 new HIGH, exactly 2 carried-forward HIGH**, each with
written mitigation. `cycle-review § Verdicts` sets the bar at "no BLOCKER, ≤ 2 HIGH with
documented mitigation". **The threshold is met exactly, not comfortably**, and that is
worth saying plainly rather than rounding up to "clean".

## The 9 HIGH from round 1

| Fix | Status | Evidence |
|---|---|---|
| F-analytics-1 | **CLOSED** | Removed, not documented-as-inert. Handler, OpenAPI `AnalyticsSummary`, the TS type, `RouterCounters`, **and the whole aggregation SQL** (6 count-filters + `AggregateRow` fields + 3 insert values). **No dangling reader.** BREAKING in CHANGELOG. `analytics-pg.integration` 5 passed vs live PG. |
| F-wire-2 | **CLOSED** | `graphStore` in `domain/pipeline/` now only in `wiki-link-stage.ts:26,69,89` (its own deps). All 3 `createGraphStore` call sites target `GraphRoutesDeps`/`StageExecutorDeps`. BREAKING declared. |
| F-eval-3 | **CLOSED** | 9 modules gone, zero dangling refs (verified twice — module-path grep + all 34 old symbol names). `GLOBAL_CONFIG`/`GRAPH_BOUNDED_CONFIG` gone as values. Residue closed as NEW-2/NEW-3. |
| F-fallback-4 | **CLOSED** | Observer / `onFallback` / `onRetrieverFallback` absent from all production source and from both published subpaths. Deleted tests' subjects were themselves deleted. |
| F-mcp-5 (EC-11) | **CLOSED — executed** | Real `McpServer`+`Client` over `InMemoryTransport`: `retrieve/graph`, `retrieve/global`, `ask/graph` all return a message naming the removal, **v9-M2**, **ADR 0009** and `hybrid`; `hybrid` passes through. `tools.test.ts:224` — which previously asserted pass-through and passed because the fake discarded the zod config — is fixed. |
| F-docs-6 | **CLOSED** | worker / runner / wiki-link-stage / pipeline-types corrected; `community-hit.ts` deleted outright. Residue closed as NEW-1. |
| F-envflag-7 | **CLOSED** | `isEnvFlagTrue` gone; `parseBatchSize` survives with a real caller. |

## New findings from the fix batch

**0 BLOCKER · 0 HIGH · 3 MEDIUM · 5 LOW · 3 INFO.** All three MEDIUM are closed in `7a524f27`:

- **NEW-3** — the BREAKING entry undercounted its own blast radius. CHANGELOG and ADR 0009
  said the `./eval` removal took "twelve symbols". Measured from the barrel diff: **34**
  (15 values + 19 type aliases). Twelve was the guard test's enumeration, not the diff.
  Under-declaring the surface of a break is the defect that entry exists to prevent.
- **NEW-1** — `schema.ts:685-693` described `query_router_*` in the present tense as live
  observability, 190 lines below a neighbour already carrying the correct
  "PERMANENTLY UNWRITTEN" note. Now says what the columns meant THEN and why nothing
  writes them NOW; retained deliberately (dropping is destructive, `push --force` reads it
  as drift).
- **NEW-2** — a test named `..._is_reachable_from_a_real_consumer` only `existsSync`'d
  module files: it never resolved a symbol nor looked for a consumer. **The orchestrator
  had praised it as treating the cause; that was wrong.** Renamed to what it proves, with
  the unproven half stated inline and pointed at issue #138.

## Did the fixes recreate the systemic defect?

No. This was the re-review's primary question, since a batch that deletes surfaces can
commit the inverse — removing a surface a reader still needs. Verified negative on all
four hunted forms: no dangling reader (the analytics SQL went with the response shape),
no published-subpath break without a CHANGELOG entry, no new orphan whose only caller this
batch deleted, and no test deleted whose subject survived.

## Two HIGH carried forward — open, with mitigation

1. **Release bump (round-1 F-dom-2).** `compute_next_version.py --bump auto` still returns
   **`1.0.0`**, and this batch *strengthened* the trigger by adding 4 more `BREAKING:`
   § Removed entries. **Mitigation: pass an explicit bump to `/release`. Never `auto` here.**
   A first stable major off a deletion milestone is an implicit production-ready claim that
   `public-copy.md § 3` forbids without sustained measured evidence.
2. **The 5.2 MB blob (round-1 F-xval-1).** Untracked and gitignored at HEAD (`825ad29d`),
   still inside local commit `a9be2587`. The commits are unpushed, so a history rewrite
   remains available — **the repo owner's call, not one to make mid-review.**

## Baselines — zero deviation

`pnpm -r typecheck` exit 0 (Done ×4) · `pnpm -r build` exit 0 · api **1523** (1520 + 3 todo)
/143 files · core **915**/122 · sdk **72** · mcp **80** · excision contract **93 passed**.

Independently re-measured by the reviewer and matching the orchestrator's own figures. The
core delta (−45 tests / −9 files vs round 1) is exactly the nine `eval` modules and their
tests; mcp +3 is the EC-11 test. *(A bare `vitest run` in core reports 1131/175 because it
sweeps integration+e2e — a different denominator, 0 failures, not a deviation.)*

Hard gates: no forbidden co-authorship trailer in any commit of the span, no secrets, on
`develop`, CHANGELOG touched by **all 7** fix commits individually (Rule 6 per change, not
per batch).

## A correction the reviewer made against itself

A parallel sweep claimed both analytics response-shape guards were vacuous. The reviewer
mutation-tested it — re-added `router` to the production `emptyAnalyticsSummary`, ran each
guard alone, reverted via `git restore`: the **excision guard FAILED** (load-bearing against
production); the `analytics.contract.test.ts` one **passed** (fixture-determined). Only the
second is weak, so F-analytics-1's coverage is genuinely restored. The reviewer also
initially mis-called EC-11 as OPEN because the console truncated before the `message` field,
and re-ran printing the full payload.

## Unverified — stated plainly, not rounded away

1. **`dogfood-run` did not run** — `OPENAI_API_KEY` not exported.
2. **The api integration suite ran only `analytics-pg`**, to avoid truncating the shared DB
   while `/code-quality` ran concurrently. Core e2e not run.
3. **`wiring_triad` not run** — and it is broken on this repo regardless (issue #137).
4. **Coverage still unmeasurable** — no `test:coverage` script exists (issue #140).
5. **External npm consumers of the 34 removed `./eval` symbols are unknowable from this repo.**

## Gate defects filed during this cycle

#137 (`check_wiring.py` invalid in a monorepo), #138 (knip treats a published subpath as an
entry point — publication hides death), #139 (`tsconfig.contract.json` admits 2 of 57 core
test files), #140 (the coverage gate is undischargeable). All four are tooling, not this
milestone's code, and none blocks the merge.

## Handoff

`READY_TO_MERGE` → `/release` with an **explicit** bump level.
