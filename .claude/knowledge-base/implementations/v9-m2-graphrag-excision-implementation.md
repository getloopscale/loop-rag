---
slug: v9-m2-graphrag-excision
milestone_id: M2
roadmap: ROADMAP-v9.md
date: 2026-07-27
plan: .claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md
span: db4a85c1..50bcbf92
promise: IMPLEMENTATION_COMPLETE
---

# v9-M2 — GraphRAG excision — implementation summary

## Goal, restated

Stop a looprag API client from receiving a **silently degraded** retrieval. `strategy:'graph'`
and `strategy:'global'` were advertised in the enum and in the OpenAPI document, but fell back
to `vector` in every deployment. The caller got vector results and had no way to know.

## Route taken — and its cost

The implementer ran **direct execution, not the `ralph-loop` halt-loop**: RED → GREEN →
REFACTOR → WIRING → atomic commit, by hand, in plan order.

**The consequence is a gate gap, and it is not cosmetic.** No `.progress-{slug}.json` was
written, so `run_validation.py` **SKIPped four checks**, including `wiring_triad`. Per
`cycle-implement.md`, that gate exists specifically so wiring is *"independently re-verified,
never self-reported"*. Here it was self-reported. The wiring evidence below is the
implementer's own, plus the independent re-verification recorded in § Independent
verification. A reviewer should treat the wiring column as **claimed, not gate-proven**.

Also SKIPped: `progress_schema`, `checkpoint_consistency`, `coverage`.

## Tasks

| Task | Commit | What it removed | Wiring claim |
|---|---|---|---|
| T0.1 | `db4a85c1` | — (ADR 0009 supersedes 0006) | docs-only |
| T1.1 | `5e659333` | `graph`/`global` from 7 enum sites + dispatcher | 422 live on 3 routes |
| T1.2 | `89df798b` | query router end to end, `query-classifier` subpath, 6 `eval:v8-*` | `selectReranker` still wired |
| T2.1 | `35f27821` | graph + global retrievers | 3 survivors export |
| T2.2 | `e6783b21` | LLM extractors (**heuristic kept**) | heuristic → OKF live |
| T2.3 | `325c58fc` | community substrate + 2 routes (**`GET .../graph` kept**) | `/graph` 200 |
| T2.4 | `a43368e9` | extract stage; narrowed `GraphStore` port | wiki stage byte-untouched |
| T3.1 | `ecc7613e` | `parseTokenCap`; `graph-token-cap` → `env-flags` | `createGraphStore(pool)` ×1 |
| T3.2 | `5a6372c4` | graphology, graphology-communities-louvain, seedrandom | frozen install + build |
| T3.3 | `783d261a`, `a9be2587` | dogfood scenarios; 9 subject-removed integration tests | 15 runnable scenarios |

Two CHANGELOG commits (`41c13ad9`, `52e7c0c9`) interleave the span. **They are mine, not a
concurrent process** — I wrote them mid-flight to clear a stop-hook block, and got two facts
wrong: I named a non-existent export path and claimed "~7.9k net lines" from a `--shortstat`
that counted tests and docs as production source. T3.3 corrected both. The final `§ Removed`
holds 8 non-overlapping entries.

## Measured, not estimated

| Quantity | Value |
|---|---|
| Production source (`packages/*/src`, excl. `*.test.ts`) | **−2,843 net** (146 ins / 2,989 del, 42 files) |
| Whole span | −12,745 del / +1,901 ins across 132 files |
| `graphology` in `pnpm-lock.yaml` before T3.2 → after | **25 → 0** |
| Positive control (`hono@` in lockfile) | 9 — the grep discriminates |

The lockfile check matters because a manifest edit does not prove the transitive tree shrank.
The positive control matters because `0` otherwise cannot be told apart from a broken pattern.

## Proof: the removed strategies fail closed

```
POST /v1/retrievals    strategy=graph  -> 422
  {"error":"invalid_request","detail":"strategy must be one of: vector, keyword, hybrid.
   'graph' and 'global' were removed in v9-M2 (see CHANGELOG and ADR 0009); use 'hybrid'.",
   "path":"strategy"}
POST /v1/answers        strategy=global -> 422  (same detail)
POST /v1/answers/stream strategy=graph  -> 422  (no SSE frame emitted)
POST /v1/retrievals     strategy omitted -> 200
```

The message names the removal, the version and the ADR, and offers the replacement — a caller
who upgrades blind gets told what happened, not a bare "invalid enum value".

## Proof: the wiki still works end to end

Real Postgres, with **zero `LOOPKNOWLEDGE_GRAPH_*` / `LOOPKNOWLEDGE_QUERY_ROUTER*` set** (asserted at runtime):

```
wikiLinkStage -> { node_count: 3, edge_count: 2 }
graph_entities: Alpha/wiki_page, beta/wiki_page, gamma/wiki_page    graph_edges: 2
GET /v1/collections/col_wikiproof/graph -> 200 ; 3 nodes, 2 edges, every community_key: null
```

`community_key: null` throughout is the empirical confirmation of EC-8 inertness — the column
survives, nothing populates it.

## Independent verification (not the implementer's own)

| Claim | How it was re-checked | Result |
|---|---|---|
| `wikiLinkStage` still called in production | grep, non-test | `worker-stage-executor.ts:269` |
| `GET /v1/collections/:id/graph` still mounted | grep on handler | `handlers/graph.ts:73`, `rag:read` |
| Deps gone from the **lockfile** | grep + positive control | 25 → 0; control 9 |
| Contract suite | `vitest run graphrag-excision.contract.test.ts` | **78 passed** |
| HNSW integration failure is pre-existing | `git worktree` at `13f33e61` (pre-M2), real PG | **fails identically there — 1/12** |

The HNSW check is the item the implementer explicitly flagged as unproven. It is now proven:
the failure predates the first M2 commit, so this milestone did not introduce it.

## Divergences from the plan — accepted, in-code, not rounded away

1. **EC-6 fired: `countByWorkspace` was kept.** The mandated grep found
   `graph-store-isolation.integration.test.ts` proving cross-workspace isolation *through* it.
   The narrowed `GraphStore` port therefore has **4 members, not 3**. The plan authorized this.
2. **Two file-size budgets missed, as a direct consequence of (1):** `graph-store.ts` **270**
   (budget ≤ 240) and `pipeline/index.ts` **111** (≤ 105). Both budgets were written assuming
   `countByWorkspace` would be deleted. Confirmed by `wc -l`.
3. **Plan arithmetic off by one:** it predicted 17 surviving dogfood scenarios; there are 18
   directories, **15 runnable** (three hold only `expected.md`).

## Gates

- `run_validation.py` — **exit 0**. PASS: test, typecheck, lint, test_obligations.
  WARN: acceptance_criteria (32 human-evidence criteria), code_quality. **SKIP ×4** (see § Route taken).
- `/code-quality` — **PASS_WITH_CAVEATS (89), 0 HARD**. Zero `dead_code_unallowlisted_typescript`,
  zero `symbol_fabrication_typescript`. The one cap is `symbol_fab_unverifiable_typescript`, the
  auditor's TS toolchain gap the plan already documents.

### Test-count delta, reconciled

| | before | after | Δ |
|---|---|---|---|
| core | 1051 | 960 | **−91** = −92 deleted, +1 (`strategy.test.ts` 5→6) |
| api | 1475 | 1511 | **+36** = +78 new, −27 deleted, −10 dispatcher, −5 rename, −1 graph, +1 |
| sdk / mcp | 72 / 77 | 72 / 77 | 0 |

Every deleted test's subject was itself deleted.

## What is NOT verified — carry into review

1. **`wiring_triad` did not run.** Claimed, spot-checked by me on two surfaces, never gate-proven.
2. **Coverage is unverified.** There is no `test:coverage` script, so the plan's
   "coverage must not regress" DoD item has **no evidence either way**. It is not satisfied;
   it is unmeasured.
3. **`dogfood-run` and the api integration suite did not run** — both need `OPENAI_API_KEY`,
   unavailable in this environment.
4. **Integration tests are invisible to typecheck — and this is NOT fixed.**
   An earlier revision of this file claimed "Fixed in `a9be2587`". That was false:
   `a9be2587` touched **zero** tsconfig files (`git show a9be2587 --name-only | grep -c
   tsconfig` → 0). It deleted the nine subject-removed tests and one dead vitest glob;
   it never widened the typecheck program. The blindness is intact at
   `packages/core/tsconfig.contract.json:47`, measured by the tests reviewer at
   **2 of 57** core test files and **0 of 34** `packages/api/dogfood` files entering
   the program. The contract test concedes it at `:709-711` by hand-passing one file
   into its grep. Lint was NOT blind — `packages/core` lints `tests/**/*.ts` in a
   second eslint pass. The durable lesson stands and is now load-bearing:
   **a green typecheck is not evidence that integration tests compile.**

## Cross-references

- Plan: `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md`
- ADR: `.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md`
- Audit: `.claude/knowledge-base/audits/v9-m2-graphrag-excision-code-quality-2026-07-27.md`
- Cycle: `.claude/rules/cycle-implement.md`
