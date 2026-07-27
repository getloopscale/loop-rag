# Review: v9-m2-graphrag-excision

**Date:** 2026-07-27
**Verdict:** NEEDS_FIXES
**Reviewers (spawned agents):** 8 (review-v9-m2-graphrag-excision-architecture, review-v9-m2-graphrag-excision-cross-validation, review-v9-m2-graphrag-excision-domain-api-design, review-v9-m2-graphrag-excision-domain-concurrency, review-v9-m2-graphrag-excision-domain-data-pipeline, orchestrator, review-v9-m2-graphrag-excision-tests, review-v9-m2-graphrag-excision-wiring)
**Total findings:** 61

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 9 |
| MEDIUM | 23 |
| LOW | 16 |
| INFO | 13 |

## HIGH findings (9)

### F-arch-1: The excision deleted every RUNNER of the GraphRAG evaluation programme but kept the SCORING LIBRARY it ran — 8 modules / 773 LOC / 14 exported symbols in packages/core/src/domain/eval/, still published on the `@usetheo/rag/eval` subpath, now with zero consumers anywhere outside their own directory. One of them is a public constant whose literal value is a strategy this same milestone made a 422.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/eval/gate-verdict.ts` line 10
- **Plan reference:** ADR 0009 "## Consequences § Removed" — "the v8 eval family"
- **Evidence:**

  ADR 0009 § Removed claims "the v8 eval family". What was actually deleted is
  packages/core/eval/run-v8-*.ts + run-graphrag-*.ts + router-retriever.ts — the
  runners. Their scoring library survives untouched and publicly exported:
  
    packages/core/package.json  →  "./eval": "./src/domain/eval/index.ts"
  
  Symbol-level consumer count across packages/**/*.ts, excluding node_modules,
  dist, and src/domain/eval/ itself (i.e. everything except their own unit tests):
  
    communityReportHitRate    0        computePostureGate        0
    isCommunityHit            0        computeNorthStarVerdict   0
    classifierMetrics         0        computeGateVerdict        0
    computeM1Verdict          0        GLOBAL_CONFIG             0
    computeScaleCurve         0        GRAPH_BOUNDED_CONFIG      0
    computeM5Verdict          0        HYBRID_RERANK_CONFIG      0
    renderM5Table             0        aggregatePerStratum       0
  
  Each had exactly one consumer before this milestone, and this milestone deleted it
  (verified with `git grep` at 13f33e61):
  
    13f33e61:packages/core/eval/run-v8-m1-hypothesis.ts:29-31
      aggregatePerStratum, classifierMetrics, computeM1Verdict
    13f33e61:packages/core/eval/run-v8-m2-scale-law.ts:27      computeScaleCurve
    13f33e61:packages/core/eval/run-v8-m5-hierarchical.ts:15   computeM5Verdict, renderM5Table
    13f33e61:packages/core/eval/run-v8-m6-posture.ts:20        computePostureGate
    13f33e61:packages/core/eval/run-v8-m8-northstar.ts:18      computeNorthStarVerdict
    13f33e61:packages/core/eval/run-v8-scale-eval.ts:28        communityReportHitRate
    13f33e61:packages/core/eval/run-graphrag-global-gate.ts:18 GLOBAL_CONFIG,
                                               GRAPH_BOUNDED_CONFIG, computeGateVerdict
  
  The contract contradiction, verbatim:
  
  ```ts
  // packages/core/src/domain/eval/gate-verdict.ts:4,10,12 — still exported today
   * `strategy:'global'` earns a GO: it must strictly beat the best comparison on the
  export const GLOBAL_CONFIG = 'global';
  export const GRAPH_BOUNDED_CONFIG = 'graph_bounded';
  ```
  
  against packages/core/src/contract/retrieval/strategy.ts:17, added by the same milestone:
  
  ```ts
  export const REMOVED_STRATEGY_MESSAGE =
    "strategy must be one of: vector, keyword, hybrid. 'graph' and 'global' were removed
     in v9-M2 (see CHANGELOG and ADR 0009); use 'hybrid'.";
  ```
  
  NOT everything under domain/eval is orphaned — `runEvaluation`, `metrics.recallAtK`,
  `curve-fit.fitLogLinear/percentile/project` and `baseline` retain live consumers
  (packages/core/eval/scale-bench.ts:16,150,167 and two integration tests). The finding
  is scoped precisely to the 8 GraphRAG-verdict modules, not to the directory.
  
  Why /code-quality missed it: every symbol is re-exported from index.ts on a declared
  package `exports` subpath, so knip treats it as an entry point, not an orphan. The
  "0 dead_code_unallowlisted_typescript" in the audit is therefore true and uninformative
  here — the publication is what hides the death.

- **Recommended action:** Delete community-hit, classifier-metrics, m1-verdict, m5-verdict, northstar-verdict, posture-gate, scale-curve, gate-verdict and aggregate-runs (plus their unit tests), and narrow packages/core/src/domain/eval/index.ts to the four modules that retain consumers. If any is deliberately retained as a rebuild seam for ADR 0009 § Verification condition 1, say so in the ADR § Kept list with the same explicitness used for graph-store and the heuristic extractor — and at minimum drop GLOBAL_CONFIG / GRAPH_BOUNDED_CONFIG, which publish a value the contract now rejects.


### F-arch-2: `PipelineDeps.graphStore?` is a dead injection seam. T2.4 dropped its two siblings (`extractor?`, `graphExtraction?`) but kept the third member of the same triad, and after `extractStage` left `ingestImpl` nothing in the pipeline reads it and no production call site supplies it. It survives as a published field on `@usetheo/rag/pipeline`.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/pipeline/types.ts` line 46
- **Plan reference:** T2.4 step 4 — "Narrow PipelineDeps (drop `extractor?`, `graphExtraction?`)"
- **Evidence:**

  The field, and its rewritten comment that asserts a writer it does not have:
  
  ```ts
  // packages/core/src/domain/pipeline/types.ts:44-46
  /** The pgvector entity-graph store. v9-M2 (ADR 0009): the GraphRAG extraction stage is
   * removed; the ungated OKF wiki link stage is the only remaining writer. */
  graphStore?: GraphStore;
  ```
  
  The wiki link stage does NOT read this field. It takes its own deps object, built by
  the api composition root from the executor's own interface:
  
    packages/api/src/worker-stage-executor.ts:67   readonly graphStore?: WikiLinkStageDeps['graphStore']
    packages/api/src/worker-stage-executor.ts:270  wikiLinkStage({ pool: deps.pool, graphStore: deps.graphStore }, …)
  
  `deps` there is BuildDefaultStageExecutorDeps, not PipelineDeps.
  
  Every `deps.graphStore` read in packages/core/src (exhaustive grep):
    packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:67  deps.graphStore.upsertEntities   ← WikiLinkStageDeps
    packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:87  deps.graphStore.upsertEdges      ← WikiLinkStageDeps
  Zero reads of PipelineDeps.graphStore.
  
  Every production `createAnswerPipeline(...)` call site (grep, non-test):
    packages/api/src/server/app.ts:400  — passes pool, loader, chunker, embedder,
      retriever, reranker, llmProvider, grader?, rewriter?, webSearch?. No graphStore.
  (The only other caller, packages/api/tests/integration/_helpers/seed-corpus.ts:64,
  also omits it.)
  
  Before this milestone the field had exactly one reader — the block T2.4 deleted:
  
  ```ts
  // 13f33e61:packages/core/src/domain/pipeline/ingest.ts (removed by a43368e9)
  if (deps.graphExtraction === true && deps.extractor !== undefined && deps.graphStore !== undefined) {
    await extractStage({ extractor: deps.extractor, graphStore: deps.graphStore, pool: deps.pool }, …);
  ```
  
  The dead field also keeps `import type { GraphStore } from '../graph-store/index.js'`
  alive at pipeline/types.ts:23 — a cross-module type dependency that now serves nothing.

- **Recommended action:** Delete `PipelineDeps.graphStore?` and its now-unused GraphStore import at pipeline/types.ts:23. Note this narrows the published `@usetheo/rag/pipeline` type, so it belongs in the same semver-major already declared for the strategy enum — cheap to do now, a second breaking change if deferred.


### F-xval-1: A 5,199,098-byte (5.0 MB) binary blob was silently committed in a9be2587 — a commit whose entire stated subject is deleting nine integration tests — and is not gitignored, so it is permanent in history and will be re-committed forever.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `packages/core/eng.traineddata`
- **Plan reference:** No task declares it. Absent from every '#### Files to edit' block in the plan; absent from the implementation summary; absent from the CHANGELOG.
- **Evidence:**

  `git log --oneline --all -- packages/core/eng.traineddata` => a9be2587 only.
  `git ls-files packages/core/eng.traineddata` => tracked.
  `git cat-file -s HEAD:packages/core/eng.traineddata` => 5199098 bytes.
  `git diff 13f33e61..HEAD --name-status --diff-filter=A | grep -v '\.md$' | grep -v '\.ts$'`
    => exactly one line: "A  packages/core/eng.traineddata" — it is the ONLY non-source addition
    in the entire 15-commit span.
  `grep -rn traineddata .gitignore` => no match (NOT ignored).
  Provenance: it is the tesseract.js English language model, downloaded at runtime by
  packages/core/src/domain/loaders/ocr-loader.ts:24 (`await import('tesseract.js')` -> createWorker).
  The implementer ran `pnpm --filter @usetheo/rag test:integration` against real Postgres during the
  Final Phase (a9be2587's own commit message says so), tesseract fetched the model into the package
  root, and an unscoped `git add` swept it in.
  It is invisible to every LOC metric quoted in the summary and the CHANGELOG (a binary contributes
  0 ins / 0 del to --numstat), so "132 files" hides it in plain sight.

- **Recommended action:** (a) `git rm --cached packages/core/eng.traineddata` and delete it from the working tree, in a dedicated commit BEFORE the release cut; (b) add `*.traineddata` (or `packages/core/eng.traineddata`) to .gitignore in the same commit so the OCR integration run cannot re-introduce it; (c) note it in the CHANGELOG under § Fixed or § Removed — a 5 MB blob entering the published repo is consumer-visible. Do NOT rewrite history to purge the blob.

### F-dom-1: `GET /v1/analytics` — a live, documented, rag:read-scoped public route — still advertises the whole `router` counters block, whose sole producer (the query classifier/router) was deleted by T1.2. All three counters are now structurally permanent zeros, and their OpenAPI descriptions still name three removed concepts (`global_sensemaking`, `multi_hop`, and "retriever graph/global→vector") as live semantics. This is the exact defect class the milestone exists to remove, relocated to a different route — and unlike the analytics `scale.*` fields it is NOT covered by the plan's declared deferral.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/api/src/server/handlers/analytics.ts` line 36
- **Plan reference:** ADR D7 (query router removed end to end); plan § Risks R4 and § Unresolved Questions Q2 — which scope the accepted deferral to `scale.communities` and `scale.extraction.tokens` ONLY
- **Domain anchor:** The milestone's own thesis (ADR 0009 / plan D-series): no public surface may advertise a capability that can only ever silently no-op. Also .claude/rules/error-handling.md § 5 (a surface that cannot fail loudly about its own emptiness).
- **Evidence:**

  Advertised on the public spec (packages/api/src/server/handlers/analytics.ts:36-42):
  
    router: oz.object({
      class_volume: ... 'count of auto-selected events per query class
                         (local_fact | global_sensemaking | multi_hop)'
      fallback_rate: ... 'events where any router fallback fired (classifier error
                         OR retriever graph/global->vector) divided by total events'
      auto_global_success_rate: ... 'auto-selected global_sensemaking events that
                         did NOT fall back / total auto-selected global events'
    })
  
  Producer is gone. Grep for anything that SETS these on a QueryEvent:
  
    $ grep -rn "query_router_class\s*:" packages/api/src packages/core/src
    packages/api/src/server/store/analytics-sink-pg.ts:82   <- pass-through only
    packages/core/src/infrastructure/db/schema.ts:688       <- column decl only
  
  i.e. the only remaining writer copies `event.query_router_class ?? null`, and after
  T1.2 no handler ever populates that field. The SQL that computes the counters
  therefore always aggregates NULLs:
    analytics-sink-pg.ts:158-165  (filters on query_router_class = 'local_fact' /
    'global_sensemaking' / 'multi_hop', and on query_router_fallback)
    analytics-sink-pg.ts:181-183  (fallbackRate, autoGlobalSuccessRate -> 0/0 -> 0)
  Result for every caller, forever: class_volume {}, fallback_rate 0,
  auto_global_success_rate 0.
  
  Not disclosed. The plan's accepted risk is narrower than this:
    plan:296  "R4 — GET /v1/analytics?collection_id= keeps returning
               scale.communities and scale.extraction.tokens fields that are now
               permanently zero"
    plan:304  "Q2 — ... scale.communities and scale.extraction.tokens ..."
  Neither R4 nor Q2 nor ADR 0009 (whose only analytics consequence is at
  .claude/knowledge-base/adrs/0009-*.md:136, again scoped to scale.communities /
  scale.extraction.tokens) mentions the `router` block. The CHANGELOG entry at
  § Removed says "Saíram junto o bloco `router` das respostas de /v1/answers e
  /v1/retrievals" — the ANSWER-path block. It is silent about the ANALYTICS block,
  so a dashboard consumer is told the router is gone while /v1/analytics keeps
  publishing three router metrics.

- **Recommended action:** Pick one and do it in this milestone, because the honest option is cheap: (a) remove the `router` object from `summarySchema` (analytics.ts:36-42), from `AnalyticsSummary` (analytics-sink.ts:88), from `emptyAnalyticsSummary` (analytics-sink.ts:199) and from the pg aggregate (analytics-sink-pg.ts:158-196), and add one CHANGELOG § Removed line next to the existing `router`-block entry; or (b) if it must stay for dashboard-schema stability, rewrite the three descriptions to state — as `level` already does at graph.ts:54 — that the counters are retained but permanently zero because the query router was removed in v9-M2, and add the `router` block to plan Q2 / ADR 0009 § Consequences so the deferred slice inherits it. What is not acceptable is the current state: live descriptions asserting semantics that no code can produce.

### F-dom-2: SemVer signalling is a trap for the next cycle. The rule's auto-derivation says "major — [Unreleased] § Removed is non-empty", and § Removed has 8 entries — so `/release` run with the default bump will cut **v1.0.0** off a deletion milestone, jumping from v0.0.0-rc.88. That publishes a first stable major (and an implicit production-ready claim) as a side effect of removing code, with no dogfood evidence behind it.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `CHANGELOG.md` line 11
- **Plan reference:** plan § Goal — 'a semver-major release note' (also referenced at plan:287 and plan:275)
- **Domain anchor:** .claude/rules/cycle-release.md § Bump-level derivation; .claude/rules/public-copy.md § 3 (honesty — no v1.0 without evidence); .claude/rules/dogfood-golden-rule.md § 3
- **Evidence:**

  The rule (.claude/rules/cycle-release.md § Bump-level derivation):
    "major — `[Unreleased] § Removed` is non-empty OR any `[Unreleased] § Changed`
     entry begins with `BREAKING:`"
  § Removed is non-empty (CHANGELOG.md:11-19, 8 entries).
  
  Measured, not inferred — I executed the release skill's own derivation script:
  
    $ git tag --sort=-v:refname | head -1
    v0.0.0-rc.88
    $ python3 .claude/skills/release/scripts/compute_next_version.py \
        --current v0.0.0-rc.88 --changelog CHANGELOG.md --bump auto
    1.0.0
  
  The prerelease-line special case only protects `patch`
  (compute_next_version.py:109-113); `major` unconditionally returns
  `f"{major + 1}.0.0"` (:104-105) and drops the rc line.
  
  Why that is wrong here: SemVer §4 states that on a 0.y.z line anything MAY change
  at any time and the public API SHOULD NOT be considered stable — a breaking change
  pre-1.0 is not a major bump. And .claude/rules/public-copy.md § 3 forbids the
  production-ready framing "until v1.0 with sustained measured evidence in real
  production"; cutting 1.0.0 asserts exactly that, off a milestone whose own ADR
  records the flagship capability as *declined, not concluded*.

- **Recommended action:** Do NOT run `/release` with the default/auto bump on this slice. Either invoke `/release patch` (staying on the counted rc line -> v0.0.0-rc.89, which is what the last 88 releases did and what the breaking-on-0.y.z convention supports), or `/release minor` if the team wants the break visible in the number (-> v0.1.0). Separately, this is a latent bug in the shared rule for any project on a 0.x line: worth an ADR + a `compute_next_version.py` guard that refuses to auto-promote 0.y.z -> 1.0.0 without an explicit `--bump major`. Flagging for the release operator; this review does not block on it, but an unattended `/auto-plan` run would trip it.

### F-dom-1: The consolidator globs `*.yml` ONLY, but this cycle's orchestrator wrote `findings/orchestrator.yaml` and instructed at least this agent to write `findings/domain-concurrency.yaml`. Every `.yaml` findings file in this run is silently discarded — no warning, no error, no count mismatch. The consolidated review verdict would be computed over a SUBSET of the agents that actually ran.

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `.claude/skills/review/scripts/consolidate_findings.py` line 247
- **Plan reference:** (not a plan defect — a defect in the review tooling running this cycle)
- **Domain anchor:** .claude/rules/cycle-judge-codex.md § Verdicts — `META_DEFECT_FOUND` names "silently dropped agent file" as a hard-cap meta-defect of the review pipeline.
- **Evidence:**

  consolidate_findings.py:247
    for yml_path in sorted(args.findings_dir.glob("*.yml")):
  
  Actual directory contents at the time of this review:
    $ ls .claude/agents/review-v9-m2-graphrag-excision-2026-07-27/findings/
    .gitkeep
    orchestrator.yaml      <-- .yaml, will NOT match glob("*.yml")
  
  My own spawn prompt: "Write findings YAML to
  `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/findings/domain-concurrency.yaml`"
  while my agent definition (domain-concurrency.md:79) says `.yml`. The two
  contracts disagree, and the consolidator honors only one of them.

- **Recommended action:** Change the glob to `glob("*.y*ml")` (or iterate both suffixes) AND make the consolidator FAIL LOUD when the findings dir contains a file it did not parse — per rules/error-handling.md § 2, a silently ignored input is exactly the swallowed error that rule forbids. As an immediate mitigation for THIS run, I have written my findings to BOTH `domain-concurrency.yml` and `domain-concurrency.yaml`, and every other agent in this cycle should be checked for the same extension mismatch before the verdict is trusted.

### F-dom-1: `PipelineDeps.graphStore` became a permanently-dead field on the PUBLIC library contract, and M2 rewrote its docstring to claim a writer that this module does not contain.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/domain/pipeline/types.ts` line 44
- **Plan reference:** ADR D4/D6 + ADR 0009 — the wiki link stage is the graph's only remaining writer
- **Domain anchor:** .claude/rules/architecture.md § 2 (DIP — the domain declares only ports it uses); ADR 0009's own thesis that a structurally-unreachable surface is worse than no surface
- **Evidence:**

  packages/core/src/domain/pipeline/types.ts:44-46
    /** The pgvector entity-graph store. v9-M2 (ADR 0009): the GraphRAG extraction stage is
     * removed; the ungated OKF wiki link stage is the only remaining writer. */
    graphStore?: GraphStore;
  
  $ grep -rn "graphStore" packages/core/src/domain/pipeline/*.ts
  packages/core/src/domain/pipeline/types.ts:46:  graphStore?: GraphStore;      # <- the ONLY hit
  
  Before this span the field had a reader (`git show 13f33e61:.../ingest.ts` :133 passed
  `deps.graphStore` into `extractStage` under `deps.graphExtraction === true`). The T2.4
  commit `a43368e9` removed that reader and kept the field.
  
  `@usetheo/rag` is a published package name (packages/core/package.json:2, Apache-2.0)
  and `createAnswerPipeline` is exported from the `./pipeline` subpath, so this is an
  external-facing contract, not an internal type. In-repo, `createAnswerPipeline` is called
  only from tests — which is why no compiler or dead-code detector flags it.

- **Recommended action:** Either remove `graphStore?` from `PipelineDeps` (no reader exists), or keep it and rewrite the docstring to state the truth: the wiki link-graph feed lives in the API composition root (`packages/api/src/worker-stage-executor.ts:269`), this field is retained as a seam, and `createAnswerPipeline().ingest()` writes no graph. Apply the same "state the inertness, do not imply liveness" discipline ADR D6 applied to the `level` query parameter (EC-8).

### F-wire-1: Pillar (c) orphan — GET /v1/analytics still publishes a REQUIRED `router` metric group whose three producers were deleted in T1.2, so it can only ever return zeros, and its OpenAPI description still names the removed `retriever graph/global -> vector` path.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `packages/api/src/server/handlers/analytics.ts` line 36
- **Plan reference:** ADR 0009 § Consequences (router removed end to end); plan:285 rejects keeping the classifier 'for its query_router_class observability alone'
- **Evidence:**

  Producers at base (git grep -l query_router_class 13f33e61 -- packages/api/src):
    packages/api/src/server/handlers/answers.ts
    packages/api/src/server/handlers/answers-stream.ts
    packages/api/src/server/handlers/retrievals.ts
    packages/api/src/server/providers/query-router.ts        <- DELETED this span
  Producers at HEAD: NONE. `grep -rn 'query_router_class' packages/api/src` returns only
  the optional type field (analytics-sink.ts:51,55,60) and the persistence mapping
  (analytics-sink-pg.ts:82-84), which now always writes null.
  
  Consumers that survive and therefore aggregate over a permanently-NULL column:
    analytics-sink-pg.ts:158-165  cls_local_fact / cls_global_sensemaking / cls_multi_hop /
                                  router_fallback_count / auto_global_total / auto_global_success
    analytics-sink-pg.ts:193      `router: { ... }`
    analytics-sink.ts:88          `readonly router: RouterCounters;`  (NOT optional)
    handlers/analytics.ts:36-42   `router: oz.object({ class_volume, fallback_rate,
                                  auto_global_success_rate })` — a REQUIRED response field.
  
  analytics.ts:39 description, verbatim: "Router fallback rate (0..1): events where any
  router fallback fired (classifier error OR retriever graph/global->vector) divided by
  total events." Both named producers were deleted in this milestone.
  
  The guarding test was deleted with the producers, not with the surface:
    packages/api/tests/contract/router-observability.contract.test.ts  (deleted)
    packages/api/dogfood/scenarios/s019-router-observability/          (deleted)
  so this public surface now has zero dedicated coverage.
  
  NOT covered by the plan's documented deferral. plan.md:296 (R4) and plan.md:304 (Q2)
  name ONLY `scale.communities` and `scale.extraction.tokens`. Grepping the plan, ADR 0009
  and the implementation summary for `class_volume` / `router dashboard` /
  `auto_global_success` returns nothing (only pre-M2 CHANGELOG history). ADR 0009 § Removed
  (:99-104) lists the router removal but never mentions the analytics counters surviving it.

- **Recommended action:** Either remove the `router` block from the analytics response schema + aggregate SQL + QueryEvent fields in this milestone, or add it to plan R4/Q2 and ADR 0009 § Consequences as an explicit, dated deferral alongside scale.communities. Shipping a required public metric that is structurally always zero, with a description naming deleted behavior, is the "metric that records nothing" case cycle-implement pillar (c) exists to prevent.


### F-wire-2: Dead plumbing — the RetrieverFallbackObserver chain survives end to end but its ONLY two invocation sites were deleted, so nothing in production can ever fire it. It is kept alive exclusively by two unit tests that assert the forwarding of an unreachable path.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `packages/core/src/domain/retrievers/types.ts` line 41
- **Plan reference:** T1.1 — removal of graphWithVectorFallback and the two dispatch branches (ADR 0009 § Removed:99)
- **Evidence:**

  Invocation sites at base (git grep -nE "onFallback\?\.\(|onFallback\(" 13f33e61):
    packages/api/src/server/providers/retriever-selection.ts:150
      return graph.retrieve(params, onFallback && ((reason) => onFallback('graph', reason)));
    packages/api/src/server/providers/retriever-selection.ts:153
      return global.retrieve(params, onFallback && ((reason) => onFallback('global', reason)));
  Both are inside the deleted graph/global branches.
  
  Invocation sites at HEAD: ZERO.
    grep -rnE "onFallback\?\.\(|onFallback\(" packages/*/src --include=*.ts (non-test) -> empty
    grep -rn  "onRetrieverFallback" packages/api/src (non-test)                        -> empty
  
  Surviving plumbing with no producer and no consumer:
    packages/core/src/domain/retrievers/types.ts:28   export type RetrieverFallbackObserver
    packages/core/src/domain/retrievers/types.ts:41   retrieve(params, onFallback?: ...)
    packages/core/src/domain/retrievers/index.ts:12   barrel re-export
    packages/core/src/domain/pipeline/types.ts:125    QueryOptions.onRetrieverFallback
    packages/core/src/domain/pipeline/query.ts:47     threads opts.onRetrieverFallback into retrieve
  
  Only surviving "callers" are tests of the plumbing itself:
    packages/core/src/domain/pipeline/query.test.ts:101
      'query_forwards_onRetrieverFallback_to_retrieve_second_arg'
    packages/core/src/domain/pipeline/_internal/corrective-retrieve.test.ts:348
      'test_corrective_forwards_onRetrieverFallback_on_both_retrieve_paths'
  These are green and will stay green forever regardless of whether the observer can fire.
  
  This is the direct upstream of F-wire-1: `router.fallback_rate` counts events that this
  observer is the only thing that could ever have produced.

- **Recommended action:** Delete RetrieverFallbackObserver, the optional 2nd `retrieve` parameter, QueryOptions.onRetrieverFallback, the query.ts:47 threading and the two forwarding tests — or, if it is being retained as a seam for a future retriever, say so in ADR 0009 § Kept with the same rigor the ADR applies to graph-store and the heuristic extractor. Note this is a published-surface change: `Retriever` is exported from @usetheo/rag/retrievers.



## MEDIUM findings (23)

### F-arch-3: T3.1 deleted `parseTokenCap` because the router that called it was gone, then kept `isEnvFlagTrue`, which the same deletion orphaned. It has zero production callers; the renamed module's own header claims it is "named for what it holds", and half of what it holds is held by nothing.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/api/src/env-flags.ts` line 16
- **Plan reference:** T3.1 — "remove parseTokenCap; rename graph-token-cap -> env-flags"
- **Evidence:**

  Exhaustive grep for `isEnvFlagTrue` across the repo (excluding node_modules, .git,
  dist, and knowledge-base prose):
  
    packages/api/src/env-flags.ts:16            (the definition)
    packages/api/src/env-flags.test.ts          (unit test)
    packages/api/tests/contract/graphrag-excision.contract.test.ts:728-732  (contract test)
    packages/api/src/server/app.ts:69           — a COMMENT, not an import:
        "// v9-M2 T1.2: the router's isEnvFlagTrue/parseTokenCap reads are gone with the router."
  
  Zero production importers. Its two pre-excision call sites are both deleted by this
  span: app.ts (`THEORAG_QUERY_ROUTER`, removed in 89df798b) and worker.ts
  (`THEORAG_GRAPH_EXTRACTION_LLM`, removed in the T3.1 hunk of ecc7613e).
  
  This is asymmetric with the treatment of `parseTokenCap`, whose deletion in the very
  same commit rests on exactly the same fact. Keeping one and deleting the other means
  the excision's own criterion was applied inconsistently within a single file.
  
  Note the checks that could have caught it and did not: /code-quality reports
  "0 dead_code_unallowlisted_typescript", but the two tests import the symbol, so it is
  reachable-from-a-test and never registers as dead.

- **Recommended action:** Delete `isEnvFlagTrue` and its tests, leaving env-flags.ts as the single-purpose `parseBatchSize` module — or, if it is retained as a general-purpose helper for future flags, say so in the module header and cite the flag that will use it. A helper kept "in case" is the YAGNI failure (`parsimony-ladder.md` rung 1) this milestone exists to pay down.


### F-arch-4: The ADR's inertness standard is met at the HTTP layer and NOT at the domain port. The port keeps a `level` dimension and a `communityKey` field whose only producers were deleted, its SQL still runs a per-node correlated subquery against two permanently unwritten tables, and its doc comments still describe the deleted subsystem as live ("GraphRAG Stage 1", "a Leiden level", "the community this entity belongs to").


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 68
- **Plan reference:** ADR 0009 § Kept — "an undocumented inert parameter would recreate one layer down exactly the silent-no-op defect this milestone removes"
- **Evidence:**

  The standard, applied correctly at the edge — packages/api/src/server/handlers/graph.ts:55:
  
  ```ts
  level: oz.string().optional().openapi({ description: 'Accepted but currently has NO effect:
    community levels are no longer computed (ROADMAP-v9 M2 / ADR 0009), so every node returns
    community_key: null regardless of this value. …' }),
  ```
  
  The same dimension, one layer down, with no such statement:
  
  ```ts
  // packages/core/src/domain/graph-store/graph-store.ts:59-60
  /** The community this entity belongs to at the requested level, or null. */
  readonly communityKey: string | null;
  
  // :68 — "Leiden" names community-detection.ts, deleted in 325c58fc, together with
  //        the graphology-communities-louvain dependency removed in 5a6372c4
  /** M10 — the top-N-by-degree subgraph for a collection at a Leiden level. */
  
  // :81-86
  /**
   * M10 — read the persisted graph for visualization: … and each node's community at `level`.
   */
  listGraph(scope: GraphScope, opts: { level: number; limit: number }): Promise<GraphView>;
  ```
  
  And the module header, which still frames the file as GraphRAG infrastructure although
  the ADR's whole § Kept rationale is that it is now the wiki's store:
  
  ```ts
  // packages/core/src/domain/graph-store/graph-store.ts:2
  * ROADMAP.md M19 (GraphRAG Stage 1, plan ADR D1) — the pgvector-native graph store.
  ```
  
  The runtime residue, :229-234 — a correlated subquery executed once per returned node
  against `graph_community_members` / `graph_communities`, which nothing writes any more:
  
  ```sql
  (SELECT c.community_key
     FROM graph_community_members m
     JOIN graph_communities c ON c.id = m.community_id
    WHERE m.entity_id = e.id
      AND c.workspace_id = $1 AND c.collection_id = $2 AND c.level = $3
    LIMIT 1) AS community_key
  ```
  
  Contrast two files the milestone DID rewrite honestly and well —
  handlers/graph.ts:8-14 and extraction/graph-extractor.ts:8-13 ("Read this file as
  'the wiki's entity extractor'"). The standard exists in this codebase and was applied
  elsewhere in the same milestone; graph-store.ts is the gap, and it is the file the
  wiki actually depends on.

- **Recommended action:** Rewrite the graph-store.ts header and the three comments at :59, :68, :81-86 to state what the ADR already decided: the store is the wiki link-graph's, `level` is an inert seam held for the deferred wiki-owned-store slice, and `communityKey` is permanently null. Consider short-circuiting the community subquery to a literal NULL so the inertness is enforced rather than merely described (also removes a per-node subquery from the hot read path).


### F-arch-5: A 5.2 MB Tesseract OCR language pack was committed into packages/core by commit a9be2587, whose stated scope is deleting nine integration tests. No source file references it, it is not gitignored, and neither the plan, the CHANGELOG nor the implementation summary mentions it. A deletion milestone permanently added 5 MB to the repository by accident.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/eng.traineddata` line 1
- **Plan reference:** T3.3 — "retire the dogfood scenarios" / a9be2587 "retire nine subject-removed INTEGRATION tests"
- **Evidence:**

  ```
  $ git show --stat --oneline a9be2587
  a9be2587 chore: T3.3 follow-up — retire nine subject-removed INTEGRATION tests
   packages/core/eng.traineddata          | Bin 0 -> 5199098 bytes      ← +5.2 MB
   …/real-corpus-substrate.integration.test.ts | 119 -----
   …  (9 further test deletions)
   11 files changed, 1268 deletions(-)
  
  $ git ls-files packages/core/eng.traineddata
  packages/core/eng.traineddata                                        ← tracked
  
  $ git check-ignore -v packages/core/eng.traineddata ; echo $?
  1                                                                    ← not ignored
  
  $ grep -rn "traineddata" --include="*.ts" --include="*.json" --include="*.yml" . | grep -v node_modules
  (no output)                                                          ← referenced by nothing
  ```
  
  Provenance is unambiguous: `tesseract.js` is a declared OCR dependency
  (packages/core/src/domain/loaders/{unpdf,office,video}-loader.ts) and downloads
  `eng.traineddata` into the process CWD on first `recognize()`. It is a runtime cache
  artifact produced by running the OCR-touching tests, swept up by a wide `git add`.
  
  Impact is permanent: blobs cannot be removed from published history without a rewrite,
  which `.claude/rules/git-safety.md § 2` forbids on develop. The window to fix it
  cheaply is before this span merges to main.
  
  This is also the diff-cohesion signal `cycle-implement.md § Step 4.7` exists to catch;
  the direct-execution route documented at implementation summary:21-31 is why no mini
  review ran on the phase boundary that would have surfaced it.

- **Recommended action:** Remove the file from the working tree and drop the blob from this span before merge (interactive rebase is unavailable per the environment note — amend/reconstruct a9be2587 without the binary, or open the release PR from a rebuilt branch). Add `*.traineddata` to .gitignore in the same change so the OCR cache cannot be re-committed.


### F-xval-2: Three of T2.4's eight acceptance criteria are NOT met. The port keeps four members and both declared file-size budgets are breached. The keep itself is authorized by the plan's EC-6 escape hatch, but the plan's criteria were never amended to match, so the task ships with criteria that fail as written.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `packages/core/src/domain/graph-store/graph-store.ts`
- **Plan reference:** T2.4 Acceptance Criteria — 'GraphStore declares exactly three methods'; 'Pass: size — graph-store.ts <= 240 lines'; 'Pass: size — pipeline/index.ts <= 105 lines' (plan:1146,1149,1150)
- **Evidence:**

  Port members (graph-store.ts:76,78,80,86): upsertEntities, upsertEdges, countByWorkspace, listGraph = 4.
  The plan's own oracle `grep -cE "^  (upsertEntities|upsertEdges|listGraph)\(" ...` returns 3 only
  because it does not count countByWorkspace — the criterion's prose ("exactly three methods") is false.
  `wc -l packages/core/src/domain/graph-store/graph-store.ts` => 270 (budget <= 240; base 321).
  `wc -l packages/core/src/domain/pipeline/index.ts`          => 111 (budget <= 105; base 135).
  All other T2.4 criteria PASS: `grep -c CachedExtraction graph-store.ts` = 0; `ls stages/*.ts |
  grep -v test | wc -l` = 6; `grep -c '\.\./extraction/' graph-store.ts` = 0; wiki-link-stage.ts does
  not appear in `git diff 13f33e61..HEAD --name-only`.

- **Recommended action:** Amend the plan's T2.4 criteria to "exactly four members, countByWorkspace retained per EC-6" and re-derive the two size budgets from the EC-6 outcome (graph-store.ts <= 270, pipeline/index.ts <= 111), recording the amendment in the review report. No code change is warranted — deleting countByWorkspace would delete the tenant-isolation proof, which parsimony-ladder.md § Never on the chopping block forbids.

### F-xval-3: The causal story attached to the two missed budgets is materially wrong. It converts a plan estimation error into an "unavoidable consequence of an authorized keep", which is the one framing the evidence does not support.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.claude/knowledge-base/implementations/v9-m2-graphrag-excision-implementation.md:112-114`
- **Plan reference:** Declared divergence #2 — 'Two file-size budgets missed, as a direct consequence of (1)'
- **Evidence:**

  pipeline/index.ts — `grep -c countByWorkspace packages/core/src/domain/pipeline/index.ts` = 0. The
    file never referenced the method (it re-exports only `createGraphStore, type GraphStore`). ZERO of
    its 6-line overage is attributable to DIV-1. The budget was simply an optimistic estimate
    (135 -> <=105 asked for -30; the achievable narrowing was -24).
  graph-store.ts — countByWorkspace occupies ~18 lines (interface doc+sig at :79-80, impl at :188-202,
    plus a blank). 270 - 18 = ~252, still 12 lines OVER the 240 budget. So even the fully-counterfactual
    deletion does not bring the file inside budget; the overage is majority plan-estimate, minority DIV-1.
  The summary's own words: "Both budgets were written assuming countByWorkspace would be deleted."
    That is true for graph-store.ts and false for pipeline/index.ts.

- **Recommended action:** Restate divergence #2 as two separate facts: (i) graph-store.ts is over budget partly because of EC-6 (~18 lines) and partly because the 240 target was unreachable (~12 lines); (ii) pipeline/index.ts is over budget purely because the 105 target was an over-estimate, with no relation to EC-6.

### F-xval-4: The headline production-LOC figure (-2,613 net; 100 ins / 2,713 del) does not reproduce with the method the row itself declares, and it contradicts the project's own CHANGELOG.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.claude/knowledge-base/implementations/v9-m2-graphrag-excision-implementation.md:58`
- **Plan reference:** § 'Measured, not estimated' — the table is explicitly offered as measurement, not estimate
- **Evidence:**

  Reviewer measurement, span-independent (5 spans tried incl. the summary's own db4a85c1..50bcbf92,
  with and without -M): 42 files, 146 ins, 2,989 del => -2,843 net.
  CHANGELOG.md [Unreleased] § Removed, 3rd bullet: "Corte medido: -2.843 linhas liquidas de codigo de
  producao" — the CHANGELOG carries the reproducible number.
  Delta: the summary understates the deletion by 230 lines and disagrees with the artifact that the
  public actually reads.
  Every OTHER row of the same table reproduces exactly (whole span 132/-12,745/+1,901; lockfile 25->0;
  positive control 9), which is why this single row reads as an arithmetic slip rather than a pattern.

- **Recommended action:** Correct the row to "-2,843 net (146 ins / 2,989 del, 42 files)" so the summary agrees with the CHANGELOG and with `git`. State the exact command used, so the figure is re-derivable.

### F-xval-5: A whole family of GraphRAG-global evaluation modules survives in packages/core/src/domain/eval/ with no surviving non-test consumer, exported from the public `@usetheo/rag/eval` barrel, and still describing a production `strategy:'global'` that no longer exists.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `packages/core/src/domain/eval/gate-verdict.ts:10`
- **Plan reference:** Objective bullet 2 — 'Every module reachable ONLY from graph/global is deleted'; Unresolved Question Q4 (plan:306) raised only the EvalStratum labels, not the verdict family
- **Evidence:**

  Surviving modules whose subject is the removed strategy: gate-verdict.ts (`export const GLOBAL_CONFIG
  = 'global'` :10, plus GRAPH_BOUNDED_CONFIG), community-hit.ts, posture-gate.ts, northstar-verdict.ts,
  m1-verdict.ts, m5-verdict.ts, scale-curve.ts. All are re-exported from
  packages/core/src/domain/eval/index.ts:18,23,24 (and :19,:20,:21).
  Their only non-test consumers were run-v8-m1/m2/m5/m6/m8, run-v8-scale-eval, run-graphrag-baseline,
  run-graphrag-global-gate and eval/router-retriever.ts — ALL deleted in 41c13ad9/89df798b (T1.2).
  `grep -rn GLOBAL_CONFIG packages/ --include='*.ts'` (excl. node_modules/dist) hits only gate-verdict.ts,
  its own barrel line, and its own unit test. Same shape for posture-gate / northstar-verdict.
  They also carry now-false prose, e.g. posture-gate.ts:13 "the production `strategy:'global'` default"
  and northstar-verdict.ts:38 "Does this verdict change the production `strategy:'global'` default?".
  Related stale comment: packages/core/src/infrastructure/db/schema.ts:502 "used by M2's `strategy:'global'`".

- **Recommended action:** Do NOT expand this milestone's scope. Record the family explicitly as the deferred slice's remit, alongside the plan's Q4 (which under-scoped the problem to EvalStratum labels), and at minimum correct the three false prose claims (posture-gate.ts:13, northstar-verdict.ts:38, schema.ts:502) so the surviving code does not assert a production default that was deleted.

### F-xval-6: Item 4 is labelled "Fixed in a9be2587". It is not fixed. The nine broken tests were deleted; the structural blindness that hid them is untouched and will hide the next one.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.claude/knowledge-base/implementations/v9-m2-graphrag-excision-implementation.md:144-147`
- **Plan reference:** § 'What is NOT verified — carry into review', item 4
- **Evidence:**

  packages/core/tsconfig.contract.json `include` = ["src/**/*.ts","scripts/**/*.ts","eval/**/*.ts"] —
  no tests/ entry, at HEAD. packages/core/package.json:131 `"typecheck": "tsc --noEmit -p
  tsconfig.contract.json"`. `git show a9be2587 -- packages/core/vitest.contract.config.ts` shows the
  ONLY config change was removing one dead glob line ('eval/run-v8-scale-eval.test.ts'); the tsconfig
  was not touched by a9be2587 or by any commit in the span.
  Second inaccuracy in the same sentence: "typecheck and lint were structurally blind to them" — lint
  was NOT blind. packages/core/package.json:134 runs a second eslint pass over 'tests/**/*.ts'
  explicitly. Only typecheck was blind.

- **Recommended action:** Relabel to "Nine broken tests deleted in a9be2587; the tsconfig blindness that hid them is STILL OPEN", and open a follow-up (add tests/** to a typecheck project, or a dedicated tsconfig.tests.json wired into `pnpm typecheck`). Correct the lint half of the sentence.

### F-xval-7: Commit 41c13ad9 is titled "docs(changelog): record the M2 breaking removal and the ADR supersession" yet deletes 4,411 lines across 36 files — the entire deletion half of T1.2. Commit-level traceability from plan task to diff is broken for T1.2.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.git (commit 41c13ad9)`
- **Plan reference:** cycle-implement.md § Anti-patterns — 'Commits that mix multiple tasks. Each commit references one task ID.'
- **Evidence:**

  `git show 41c13ad9 --stat`: CHANGELOG.md (+4) plus deletions of
  packages/api/src/server/providers/query-router.ts (-103), query-classifier-selection.ts (-43), the
  whole packages/core/src/domain/query-classifier/ (5 files, -347), packages/core/eval/router-retriever.ts,
  run-graphrag-baseline.ts, run-graphrag-global-gate.ts, run-v8-m1/m2/m5/m6/m8, run-v8-scale-eval(.test).ts,
  and 15 tests/integration/eval/* files. 36 files, 4 insertions, 4,411 deletions.
  The implementation summary itself maps T1.2 to 89df798b alone (line 39) and describes 41c13ad9 merely
  as a mid-flight CHANGELOG commit written "to clear a stop-hook block" (line 48-52) — the summary does
  not disclose that this commit carries most of T1.2's production deletions.

- **Recommended action:** No history rewrite (git-safety.md § 2). Correct the summary's Tasks table to read "T1.2 | 41c13ad9 + 89df798b" and add one line explaining that the deletion set landed in the mislabelled commit, so the trail is navigable from the artifact even though the commit subject lies.

### F-dom-3: The MCP surface's own test suite still asserts that the `ask` tool forwards `strategy: 'graph'`. It is a FALSE GREEN — the fake server discards the zod config, so the test drives the callback directly past a schema that now rejects 'graph'. Worse, it was the only test covering strategy pass-through on that tool, so after this milestone there is zero regression coverage that a *valid* strategy still reaches `answers.create`.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/mcp/src/tools.test.ts` line 224
- **Plan reference:** T1.1 — 'Removidas de todos os sítios de declaração, incluindo as três cópias mantidas à mão fora de contract/ (mcp/src/tools.ts, sdk/src/types.ts)' (CHANGELOG.md:19)
- **Domain anchor:** .claude/rules/testing.md § 3 (a broken/stale test is the highest-priority bug) and § 6 (commented-out or permanently-passing-but-meaningless tests are invisible debt)
- **Evidence:**

  The stale assertion (packages/mcp/src/tools.test.ts:224-236):
  
    it('ask passes strategy through to answers.create (M23)', async () => {
      ...
      await tools.get('ask')!({ collection_id: 'col_1', question: '...',
                                strategy: 'graph' });
      expect((calls['answers.create'] as unknown[])[0]).toMatchObject({
        ..., strategy: 'graph',
      });
    });
  
  Why it cannot fail — the fake server throws the schema away
  (packages/mcp/src/tools.test.ts:13-21):
  
    registerTool(name: string, _config: unknown, cb: ToolCb): void {
      tools.set(name, cb);          // <- _config (the zod shape) discarded
    }
  
  whereas the shipped tool declares `strategy:
  z.enum(['vector','keyword','hybrid'])` (packages/mcp/src/tools.ts:151), so a real
  McpServer rejects 'graph' before the callback runs. Confirmed green on HEAD:
  
    $ pnpm --filter @usetheo/rag-mcp exec vitest run src/tools.test.ts \
        -t "ask passes strategy through"
    Test Files  1 passed (1) | Tests  1 passed | 17 skipped (18)
  
  The milestone's guard does not reach it: the contract test's production sweep
  (graphrag-excision.contract.test.ts:360-374) enumerates specific production files,
  and its MCP check (:343+) greps `tools.ts` only — `tools.test.ts` is out of scope
  by construction.

- **Recommended action:** Change the fixture value to a surviving strategy (`'hybrid'`) in both the call and the assertion (tools.test.ts:230 and :235) and retitle the test accordingly. That restores the pass-through regression guard on a value that can actually be sent. Optionally also make `makeFakeServer` keep `_config` and parse the args through it, so MCP schema narrowing is provable at the fake-server seam rather than by grep.

### F-dom-4: The fallback-observer hook survives on TWO published export subpaths (`@usetheo/rag/retrievers` and `@usetheo/rag/pipeline`) with nothing left that can ever fire it, and its docstrings still describe the removed `graph`/`global` → vector fallback as the reason it exists. The dispatcher one layer up already declares the opposite in prose.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/core/src/domain/retrievers/types.ts` line 20
- **Plan reference:** plan:287 — 'The v7-M5 fallback-observer machinery in retriever-selection.ts:33-58 also loses its last consumer and is removed with T1.1'
- **Domain anchor:** ADR 0009 / the milestone thesis (no advertised no-op); .claude/rules/architecture.md § 3 (the exported names of a package ARE its contract — minimize it)
- **Evidence:**

  Still exported and still documented in terms of the removed feature:
  
    packages/core/src/domain/retrievers/types.ts:20-26
      "ROADMAP-v7 M5 — optional per-request observer invoked EXACTLY once when a
       retriever transparently falls back ... (e.g. the API dispatcher's
       `graph`/`global` -> vector fallback)."
    packages/core/src/domain/retrievers/types.ts:28   export type RetrieverFallbackObserver
    packages/core/src/domain/retrievers/types.ts:41   retrieve(params, onFallback?: ...)
    packages/core/src/domain/retrievers/index.ts:12   export type { ... RetrieverFallbackObserver ... }
    packages/core/src/domain/pipeline/types.ts:121-125
      "...so a transparent `graph`/`global` -> vector fallback is visible to the
       pipeline caller (the `/v1/answers` + stream handlers meter it)."
      onRetrieverFallback?: RetrieverFallbackObserver;
  
  Both sentences are now false: the fallback is deleted, and the handlers no longer
  meter it (T1.2 removed the router trace). The value is still threaded
  (packages/core/src/domain/pipeline/query.ts:47 forwards it to `retrieve`), but a
  repo-wide grep finds NO production site that ever invokes the observer — the only
  firer was the removed graph/global wrapper. The dispatcher's own header already
  says so (packages/api/src/server/providers/retriever-selection.ts:19-20:
  "the dispatcher no longer special-cases anything and no fallback path exists to
  observe"), which makes the surviving port a self-contradiction inside one package.

- **Recommended action:** Either delete `RetrieverFallbackObserver`, the `onFallback` second parameter (types.ts:41), the `index.ts:12` re-export and `QueryOptions.onRetrieverFallback` (pipeline/types.ts:125) with its forwarding at query.ts:47 — a published-surface narrowing that belongs in the same § Removed block as the enum values — or, if it is deliberately retained as a seam (the argument made for `level` in D6/EC-8), rewrite both docstrings to stop citing graph/global and to state that no implementation currently fires it. Silence is the one option that recreates the defect.

### F-dom-5: The `level` REQUEST parameter got the honest inertness note that EC-8 demanded. The `community_key` RESPONSE field it correlates to — which is now provably `null` for every node on every call — did not. The asymmetry means the documented response schema still implies a value the system can no longer produce.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/api/src/server/handlers/graph.ts` line 27
- **Plan reference:** ADR D6 / EC-8 (plan:277) — 'the inertness is stated, not implied ... An undocumented inert parameter would be the defect; a documented one is a declared seam'
- **Domain anchor:** Same D6/EC-8 obligation, applied to the response half of the contract
- **Evidence:**

  Response schema, no description (packages/api/src/server/handlers/graph.ts:23-28):
  
    const nodeSchema = oz.object({
      id: oz.string(), name: oz.string(), type: oz.string(),
      degree: oz.number(),
      community_key: oz.string().nullable(),     // <- no .openapi({ description })
    });
  
  Compare the sibling request param, which DOES carry the note (graph.ts:54):
    level: ... 'Accepted but currently has NO effect: community levels are no longer
    computed (ROADMAP-v9 M2 / ADR 0009), so every node returns community_key: null
    regardless of this value.'
  
  The plan's own reasoning for why `level` needed the note applies verbatim here
  (plan:277): `listGraph` correlates a node against `graph_communities`
  (graph-store.ts:280-285) and nothing writes that table after T2.3, so
  `community_key` is structurally `null` forever. Note the honest phrasing already
  exists — it is inside the `level` description, where a client reading the response
  schema will not look.

- **Recommended action:** Add `.openapi({ description: 'Always null since ROADMAP-v9 M2 (ADR 0009): community levels are no longer computed. Retained as the seam a future wiki-owned graph store will use.' })` to `community_key` at graph.ts:27, and extend the existing assertion that pins the `level` wording to cover it, so the two halves of the contract cannot drift apart again.

### F-dom-6: `@usetheo/rag/eval` is a published export subpath, and it still exports a cluster of symbols whose entire semantics are the two removed strategies — including two constants literally named for them. The plan's Q4 defers the *stratum labels*; it does not cover these exports.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/core/src/domain/eval/index.ts` line 4
- **Plan reference:** plan:306 Q4 — 'packages/core/src/domain/eval/ still carries the EvalStratum labels that QueryClass was aligned to ... do they follow the router out in a later slice?'
- **Domain anchor:** .claude/rules/architecture.md § 3 ('Public API (exported names) of a package is the contract — minimize it')
- **Evidence:**

  `./eval` is in the manifest exports map (packages/core/package.json, verified by
  parsing: `"./eval": { types/default -> ./src/domain/eval/index.ts }`), so any
  consumer of `@usetheo/rag` can import it. Surviving exports keyed to removed
  strategies (packages/core/src/domain/eval/index.ts):
  
    :4   export { communityReportHitRate, isCommunityHit } from './community-hit.js'
    :18  export { computeGateVerdict, GLOBAL_CONFIG, GRAPH_BOUNDED_CONFIG, ... }
    :21  export { computeM1Verdict, ... }
    :24  export { computePostureGate, ... }
  
  Their own docstrings define them in terms of the deleted feature:
    community-hit.ts:7-10   "a `strategy:'global'` retrieval that returns a
                             `metadata.community_id`-tagged chunk ... reuses the
                             existing community_id tagging (`global-retriever.ts`
                             mapReport)"   <- global-retriever.ts was deleted in T2.1
    gate-verdict.ts:10,12   export const GLOBAL_CONFIG = 'global';
                            export const GRAPH_BOUNDED_CONFIG = 'graph_bounded';
    posture-gate.ts:13      "the production `strategy:'global'` default unchanged"
    m1-verdict.ts:60,64     "router-global community-hit"
  
  These are plain string labels, not typed `RetrievalStrategy`, which is why the
  build stayed green and why the milestone's grep-based production sweep
  (graphrag-excision.contract.test.ts:360-374, an explicit file allow-list) never
  looked at them.

- **Recommended action:** Decide explicitly rather than by omission, and record the decision. Either drop these from the `./eval` barrel (their only remaining consumers are their own unit tests, since the v7/v8 eval integration suites were retired in T3.3), or widen plan Q4 / ADR 0009 § Consequences from "the EvalStratum labels" to "the global/graph-keyed eval exports", so the deferred slice inherits the whole set instead of half of it.

### F-dom-2: The section titled "Proof: the wiki still works end to end" exercises `wikiLinkStage` directly plus the read route; it never traverses the worker call site that M2 edited. The only artifact guarding that call site is a source-text grep.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `.claude/knowledge-base/implementations/v9-m2-graphrag-excision-implementation.md` line 81
- **Plan reference:** T2.4 acceptance — 'wiki stage byte-untouched'; plan :1125 RED test wiki_link_stage_still_writes_nodes_and_edges(); plan :1140 worker_stage_executor_still_runs_the_wiki_stage_ungated()
- **Domain anchor:** .claude/rules/testing.md § 2 (E2E lane covers the user-visible flow) and § 6 (tests asserting internal structure instead of behavior)
- **Evidence:**

  implementation summary :85-88
    wikiLinkStage -> { node_count: 3, edge_count: 2 }
    graph_entities: Alpha/wiki_page, beta/wiki_page, gamma/wiki_page   graph_edges: 2
    GET /v1/collections/col_wikiproof/graph -> 200 ; 3 nodes, 2 edges, every community_key: null
  
  The call site is only string-checked:
  packages/api/tests/contract/graphrag-excision.contract.test.ts:686-690
    it('worker_stage_executor_still_runs_the_wiki_stage_ungated', () => {
      const src = readFileSync(resolve(REPO_ROOT, 'packages/api/src/worker-stage-executor.ts'), 'utf8');
      expect(src).toContain("doc.source_type === 'wiki'");
      expect(src).not.toContain('graphExtraction');
    });
  
  No behavioural coverage of the branch exists:
    - packages/api/tests/integration/worker-pipeline.integration.test.ts:62 seeds
      `source_type: 'raw'` only; the file is unchanged in 13f33e61..HEAD.
    - packages/core/src/domain/pipeline/stages/wiki-link-stage.test.ts uses a fake pool
      and fake store and calls the stage directly (its only change in this span was
      dropping the two removed port members from the stub, :21-22 deleted).
    - `ls packages/api/dogfood/scenarios/` shows no wiki scenario among the 18 dirs.
  
  I did verify the code is in fact intact, by reading rather than by test:
    packages/api/src/worker.ts:822-824 — `graphStore: createGraphStore(pool)` still
      unconditional (the plan's load-bearing invariant, plan :1092 / :1201).
    packages/api/src/worker-stage-executor.ts:267 — guard intact.
  So this is a proof-coverage gap, not a demonstrated break. It becomes a live regression
  risk the first time anyone edits `worker-stage-executor.ts`, because a text grep will
  keep passing across a semantic break (e.g. the guard moved after an early return).

- **Recommended action:** Add one integration test that inserts a `source_type='wiki'` document with `metadata.raw_content` containing a `[[wikilink]]`, drives `buildDefaultStageExecutor` through the `storing` stage against real Postgres, and asserts `graph_entities` gains `type='wiki_page'` rows and `graph_edges` gains a `description='wiki_link'` row — then re-title the summary section honestly, or let the new test earn the title.

### F-dom-3: The retriever fallback-observer plumbing survived the excision with zero producers left. `onFallback` is declared and threaded through three layers but is never invoked anywhere in production source.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/domain/retrievers/types.ts` line 41
- **Plan reference:** T2.1 — the graph and global retrievers are removed (commit 35f27821); contract test :355 asserts `graphWithVectorFallback` is absent
- **Domain anchor:** code-quality-golden-rule.md § 2 (orphan exported symbol / dead surface); ADR 0009's carrying-cost thesis
- **Evidence:**

  Declared and threaded:
    packages/core/src/domain/retrievers/types.ts:28  export type RetrieverFallbackObserver = (from: string, reason: string) => void;
    packages/core/src/domain/retrievers/types.ts:41  retrieve(params: RetrieveParams, onFallback?: RetrieverFallbackObserver): Promise<ScoredChunk[]>;
    packages/core/src/domain/retrievers/index.ts:12  export type { Retriever, RetrieverFallbackObserver, ... }
    packages/core/src/domain/pipeline/types.ts:125   onRetrieverFallback?: RetrieverFallbackObserver;
    packages/core/src/domain/pipeline/query.ts:47    opts.onRetrieverFallback,   // forwarded
  
  Never invoked:
    $ grep -rn "onFallback?.(\|onFallback(" packages --include="*.ts" | grep -v node_modules | grep -v "\.test\."
    (no output)
    $ grep -rn "onRetrieverFallback" packages/api/src --include="*.ts"
    (no output — the API no longer supplies an observer either)
  
  Its sole former producer was the deleted graph->vector fallback wrapper. The residue also
  keeps a now-false justification alive in the API:
    packages/api/src/server/handlers/retrievals.ts:96-101
      "Typed as `DispatchingRetriever` (ROADMAP-v7 M5) so the handler can pass the
       per-request fallback observer as the 2nd `retrieve` arg."  — the handler passes none.

- **Recommended action:** Remove `RetrieverFallbackObserver`, the optional 2nd `retrieve` parameter, `QueryOptions.onRetrieverFallback` and the `query.ts:47` forward; or, if the seam is being kept for a future fallback, say so in one sentence per site and delete the ROADMAP-v7 M5 justification in `retrievals.ts:96-99` which is now false.

### F-dom-4: Five surviving production files still document themselves by reference to deleted subjects: `extract-stage.ts`, the LLM entity extractor, the `graphExtraction` flag, and the removed `graph` strategy value.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts` line 4
- **Plan reference:** T2.3 / T2.4 — the plan mandated docstring rewrites for handlers/graph.ts (:983) and graph-extractor.ts (contract test :545); the same obligation was not applied to the surviving pipeline modules
- **Domain anchor:** .claude/rules/architecture.md § 6 (leaky abstractions — a surviving module describing itself in terms of a deleted one)
- **Evidence:**

  packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:4-5
    " * Sibling of `extract-stage.ts` (the LLM ENTITY-graph extractor). Runs for
      * `source_type='wiki'` documents AFTER store, ALWAYS-ON (NOT gated on the expensive
      * `graphExtraction` flag) ..."
    -> `extract-stage.ts` was deleted in a43368e9; the `graphExtraction` flag was deleted
       in ecc7613e. The same file at :8 also calls the store "complementar[y]" to a
       counterpart that no longer exists.
  
  packages/core/src/domain/wiki/wikilink-parser.ts:11
    "... the same `graph_entities` / `graph_edges` store as the LLM ENTITY-graph extractor"
  
  packages/core/src/domain/pipeline/types.ts:101-104
    "M23: retrieval algorithm selector threaded to the injected dispatching
     retriever (vector/keyword/hybrid/graph)."
    -> `graph` is a 422 as of T1.1. This is a PUBLIC docstring on `QueryOptions.strategy`
       advertising a value the API rejects. The contract-test guard
       (`no_production_source_declares_graph_or_global_as_a_strategy_value`, :360-374) uses
       the regex /'vector',\s*'keyword',\s*'hybrid',\s*'graph'/ and therefore does not see
       prose of this shape.
  
  packages/core/src/domain/pipeline/types.ts:119-123
    "... so a transparent `graph`/`global` -> vector fallback is visible to the pipeline
     caller" — describes a mechanism deleted in T2.1 (see F-dom-3).
  
  packages/api/src/worker.ts:822-823
    "graphStore threaded UNCONDITIONALLY so the always-on wiki LINK-graph feed
     (source_type='wiki') runs even when LLM graph extraction is off."
    -> there is no longer any LLM graph extraction to be off.
  
  Note: fixing `wiki-link-stage.ts` is NOT blocked by the "untouched" gate. Contract test
  :624-631 (`wiki_link_stage_is_untouched`) only asserts the file contains the substrings
  `upsertEntities` and `upsertEdges`; it is not a byte or hash check.

- **Recommended action:** Rewrite the five docstrings to describe the post-M2 world: the wiki link stage is the graph's sole writer (no sibling), the strategy set is vector/keyword/hybrid, and the unconditional `graphStore` exists because the wiki feed is ungated (not because some other extraction might be off).

### F-orch-1: EC-11 is unmet in substance, not merely untested. An MCP client that passes strategy:'graph' receives zod's generic enum error, which never names the removal, the version, the ADR, or the replacement. The HTTP surface got the migration message; the MCP surface did not.


- **Found by:** orchestrator
- **File:** `packages/mcp/src/tools.ts` line 125
- **Plan reference:** EC-11 (plan line 587, assigned to T1.1)
- **Evidence:**

  The plan (line 587) mandates a RED test named
  `mcp_retrieve_tool_surfaces_a_message_naming_the_removal`, whose stated
  purpose is: "asserts the returned error TEXT contains the removal wording
  (an MCP client sees the tool error, never zod's success flag)".
  
  That test does not exist anywhere in the repo:
    $ grep -rn "mcp_retrieve_tool_surfaces_a_message_naming_the_removal" packages/
    (no matches)
  
  The schema WAS narrowed and its `.describe()` does mention the removal —
  but `.describe()` is schema documentation and never reaches the error path.
  Executed against the exact schema shipped at tools.ts:125:
  
    z.enum(['vector','keyword','hybrid']).optional()
      .describe("... 'graph'/'global' were removed in v9-M2 (ADR 0009).")
      .safeParse('graph')
  
    success: false
    message: "Invalid enum value. Expected 'vector' | 'keyword' | 'hybrid',
              received 'graph'"
  
  Compare the HTTP surface for the same input:
    422 {"error":"invalid_request","detail":"strategy must be one of: vector,
    keyword, hybrid. 'graph' and 'global' were removed in v9-M2 (see CHANGELOG
    and ADR 0009); use 'hybrid'.","path":"strategy"}

- **Recommended action:** Add a zod `errorMap` (or a `.superRefine`) on the strategy field in packages/mcp/src/tools.ts so the rejection text carries the same wording the HTTP 422 carries, then write the EC-11 test the plan specified.


### F-tests-1: `no_production_source_declares_graph_or_global_as_a_strategy_value` is close to vacuous — it matches ONE exact literal ordering and never mentions 'global' at all, despite the test name promising both.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/api/tests/contract/graphrag-excision.contract.test.ts` line 374
- **Plan reference:** T1.1 — "the enum lives at seven declaration sites and each can drift independently"
- **Evidence:**

  graphrag-excision.contract.test.ts:374
    expect(src, `${f} still declares 'graph' as a strategy`)
      .not.toMatch(/'vector',\s*'keyword',\s*'hybrid',\s*'graph'/);
  
  The regex only fires on a re-introduction APPENDED in that exact order. All of the
  following reintroductions pass this guard silently:
    z.enum(['graph', 'vector', 'keyword', 'hybrid'])
    z.enum(['vector', 'graph', 'keyword', 'hybrid'])
    z.enum(['vector', 'keyword', 'hybrid', 'global'])   <-- 'global' is never matched
  The seven-site drift risk the test's own comment names (:361-362) is therefore
  only partially covered by THIS test.

- **Recommended action:** Replace the ordering-sensitive negative regex with a positive identity assertion per declaration site — parse out the enum member list and `expect(sorted).toEqual( ['hybrid','keyword','vector'])` — so ANY extra member fails regardless of position, and 'global' is covered too.


### F-tests-2: `listGraph` — the ONLY surviving graph READ path and one of the milestone's two named keeps — has ZERO integration coverage against real Postgres, while its SQL still LEFT-correlates against `graph_communities` / `graph_community_members`, tables that no writer touches any more and that the milestone's own baseline file stages for removal.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 86
- **Plan reference:** T2.3 / D6 — "KEEP GET /v1/collections/:id/graph"; EC-8 (level is inert)
- **Evidence:**

  1. The SQL still depends on the orphaned community tables:
     packages/core/src/domain/graph-store/graph-store.ts (listGraph body)
       (SELECT c.community_key
          FROM graph_community_members m
          JOIN graph_communities c ON c.id = m.community_id
         WHERE m.entity_id = e.id AND ... AND c.level = $3
         LIMIT 1) AS community_key
  2. No integration test executes it. The only surviving graph-store integration
     file is packages/core/tests/integration/graph-store/graph-store-isolation.integration.test.ts
     (unchanged in the span), whose 5 `it(` blocks exercise ONLY
     upsertEntities / upsertEdges / countByWorkspace — grep for `listGraph` in it: no hits.
  3. Every other assertion on this surface is a stub or a string match:
     - packages/api/src/server/handlers/graph.test.ts:30-40 injects `stubGraphStore`
       (no DB); it captures `opts` (:94, :103) but never runs SQL.
     - graphrag-excision.contract.test.ts:624-631 asserts wiki-link-stage.ts
       `toContain('upsertEntities')` — a readFileSync string match, not an execution.
     - packages/core/src/domain/pipeline/stages/wiki-link-stage.test.ts:6-26 uses a
       `fakeGraphStore()` + `fakePool()`.
  4. EC-8's inertness is asserted only as OpenAPI prose
     (graphrag-excision.contract.test.ts:607-617 greps for /no effect|inert/i in a
     `description:` literal). Nothing proves level=0 and level=99 actually return
     identical payloads.

- **Recommended action:** Add packages/core/tests/integration/graph-store/list-graph.integration.test.ts: seed entities+edges via upsertEntities/upsertEdges, assert degree ordering, the limit bound, and — the EC-8 claim as EXECUTED behavior — that level=0 and level=99 produce byte-identical payloads with communityKey null throughout.


### F-tests-3: The blind spot that hid the nine integration tests was NOT closed — it was stepped around. `packages/core/tsconfig.contract.json` still omits `tests/**` from `include`, so 55 of 57 core test files remain outside the typecheck program. The same shape also survives at `packages/api/tsconfig.json` for `dogfood/**` (34 files, 0 in program).


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/core/tsconfig.contract.json` line 47
- **Plan reference:** a9be2587 "T3.3 follow-up — retire nine subject-removed INTEGRATION tests"
- **Evidence:**

  packages/core/tsconfig.contract.json:46-51
    "include": [ "src/**/*.ts", "scripts/**/*.ts", "eval/**/*.ts" ]
  -- `tests/**` absent. Measured:
    $ cd packages/core && tsc -p tsconfig.contract.json --listFiles --noEmit | grep -c "packages/core/tests/"
    2                       # 2 of 57 — and those 2 only enter transitively as imports
    $ find packages/core/tests -name "*.test.ts" | wc -l
    57                      # 51 integration, 4 unit, 1 contract, 1 stage1-evidence
  packages/api/tsconfig.json:22
    "include": ["src/**/*.ts", "tests/**/*.ts"]
  -- `dogfood/**` absent. Measured:
    $ cd packages/api && tsc -p tsconfig.json --listFiles --noEmit | grep -c "packages/api/dogfood/"
    0                       # of 34 .ts files under packages/api/dogfood
  Neither gate would surface a type error in those trees: `pnpm typecheck` does not
  see them, and vitest strips types via esbuild rather than checking them.

- **Recommended action:** Add "tests/**/*.ts" to packages/core/tsconfig.contract.json include and "dogfood/**/*.ts" + "eval/**/*.ts" to packages/api/tsconfig.json include, then run `pnpm -r typecheck` and fix what surfaces. Until then, any test file under those trees can reference a deleted symbol and stay green.


### F-tests-4: Coverage is unverified AND unverifiable — there is no `test:coverage` script in the root or in any of the four packages, and both integration configs explicitly disable the coverage provider. A -91-test net deletion in core cannot be shown not to have moved line/branch coverage.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `package.json` line 3
- **Plan reference:** cycle-implement — post-halt-loop coverage gate
- **Evidence:**

  $ grep -rn "coverage" packages/*/package.json package.json
  (no matches)
  Scripts present in root package.json: test, test:deps, test:pack, test:integration,
  test:e2e, typecheck, build, lint, compose:up, compose:down — no coverage target.
  Explicitly disabled in configs:
    packages/core/vitest.integration.config.ts:22-24   coverage: { enabled: false }
    packages/api/vitest.integration.config.ts:28-30    coverage: { enabled: false }
    packages/core/vitest.contract.config.ts:23-25      coverage: { enabled: false }

- **Recommended action:** Add `"test:coverage": "vitest run --config vitest.contract.config.ts --coverage"` per package plus a root `pnpm -r test:coverage`, capture a baseline on develop, and make the delta a reported (not necessarily blocking) number in run_validation.py.


### F-wire-3: Dead-export cluster — ~14 exports across packages/core/src/domain/eval/ lost their only production caller when the nine eval runner scripts were deleted. They survive only as re-exports on the public `@usetheo/rag/eval` subpath plus their own unit tests. ADR 0009 claims "the v8 eval family" was removed; the runners were, the library behind them was not.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `packages/core/src/domain/eval/gate-verdict.ts` line 10
- **Plan reference:** T1.2 — 'the v8 eval family moved into T1.2'; ADR 0009 § Removed:104 'the v8 eval family'
- **Evidence:**

  Deleted runners (git diff --diff-filter=D 13f33e61..HEAD) and the exports they were the
  sole production caller of (proven by `git show 13f33e61:<file> | grep import`):
    eval/run-v8-m1-hypothesis.ts:28-32 -> aggregatePerStratum, classifierMetrics, computeM1Verdict
    eval/run-v8-m2-scale-law.ts:27     -> computeScaleCurve (+ R2_FLOOR, ScaleCurveResult)
    eval/run-v8-m5-hierarchical.ts:15  -> computeM5Verdict, renderM5Table
    eval/run-v8-m6-posture.ts:20       -> computePostureGate
    eval/run-v8-m8-northstar.ts:18     -> computeNorthStarVerdict
    eval/run-v8-scale-eval.ts:28       -> communityReportHitRate (and isCommunityHit via it)
    eval/run-graphrag-global-gate.ts:18-> GLOBAL_CONFIG, GRAPH_BOUNDED_CONFIG,
                                          HYBRID_RERANK_CONFIG, computeGateVerdict
  package.json diff confirms the six `eval:v8-*` scripts were removed with them.
  
  Surviving eval entrypoints (core/package.json scripts) and what they use:
    eval/run-fixtures.ts:20  runEvaluation
    eval/run-live.ts:19      compareToBaseline, parseBaseline, runEvaluation
    eval/scale-bench.ts:16   fitLogLinear, percentile, project, recallAtK
  None of them touch any symbol in the list above.
  
  Verified zero non-test, non-barrel references for every one (the only hits are the
  definition itself and, for two, a doc-comment mention):
    classifierMetrics, communityReportHitRate, isCommunityHit, computeGateVerdict,
    GLOBAL_CONFIG, HYBRID_RERANK_CONFIG, GRAPH_BOUNDED_CONFIG, aggregatePerStratum,
    computeM1Verdict, computeScaleCurve, computeM5Verdict, renderM5Table,
    computePostureGate, computeNorthStarVerdict
  All 14 are still re-exported from packages/core/src/domain/eval/index.ts:3-24, which is a
  public subpath (`"./eval"` in packages/core/package.json exports) — which is exactly why
  /code-quality's D1 (knip) reported zero `dead_code_unallowlisted_typescript`: a barrel on a
  declared package export is an entrypoint, so the cluster is invisible to it.
  
  Sharpest case — gate-verdict.ts is now unproducible, not merely unused:
    :10  export const GLOBAL_CONFIG = 'global';
    :12  export const GRAPH_BOUNDED_CONFIG = 'graph_bounded';
    :57  `# GraphRAG v5 M2 gate (strategy:'global') — ${dateLabel}`
  It scores an EvalReport keyed by config names that no surviving harness can generate,
  and renders a report titled after a strategy that now returns 422.

- **Recommended action:** Delete the orphaned eval modules (gate-verdict, community-hit, classifier-metrics, m1-verdict, m5-verdict, posture-gate, northstar-verdict, scale-curve, aggregate-runs) and their barrel lines, or record in ADR 0009 that the eval LIBRARY is deliberately retained as v9 measurement scaffolding while its RUNNERS were removed. As written, ADR 0009:104 ("the v8 eval family" removed) overstates what actually happened.


### F-wire-4: The wiring gate the implementer skipped could not have caught F-wire-2 or F-wire-3 even if it had run: pillar (b) hard-codes a repo-root `tests/integration/` that does not exist in this monorepo, and pillar (a) counts barrel re-exports and doc comments as callers.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `.claude/skills/implement/scripts/check_wiring.py` line 1
- **Plan reference:** cycle-implement.md § Hard gates (post-halt-loop) — 'Wiring summary — independently re-verified, never self-reported'
- **Evidence:**

  Ran check_wiring.py on 12 symbols. Pillar (b) returned FAIL for ALL 12 with the identical
  reason "No tests/integration/ directory found in project" — including wikiLinkStage, which
  is as well-wired as a symbol gets. This repo's integration tests live at
  packages/core/tests/integration/ and packages/api/tests/integration/. Verdict was therefore
  HALT for every symbol, well-wired or not.
  
  Pillar (a) false PASSes, from the same run:
    computeScaleCurve       -> "callers_count": 1, sample ["packages/core/src/domain/eval/index.ts"]
                               (that is the BARREL — the symbol has no real caller; see F-wire-3)
    classifierMetrics       -> "callers_count": 1, sample [barrel]                    (same)
    communityReportHitRate  -> "callers_count": 2, sample ["m1-verdict.ts", barrel]
                               (m1-verdict.ts:7 is a DOC COMMENT mention, not a call)
    countByWorkspace        -> "callers_count": 1, sample ["graph-store.ts"]
                               (its own implementation file — see F-wire-5)
  A grep-based caller count that cannot distinguish a re-export or a comment from a call
  will pass any orphan that sits behind a barrel.

- **Recommended action:** Teach pillar (b) to glob `packages/*/tests/integration/` (or read the workspace layout), and make pillar (a) exclude the symbol's own barrel line and comment-only matches. Until then, treat a `wiring_triad` PASS on this repo as advisory. This finding is about the GATE, not this milestone — file it so the next slice is not gated by a broken instrument.



## LOW findings (16)

### F-arch-6: Both of T2.4's file-size acceptance criteria fail. They were declared honestly in the implementation summary as a consequence of EC-6, but the plan's criteria are unamended and no ADR records the revised budget, so the DoD line "every file this plan names a budget for is within it" is false as written.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 270
- **Plan reference:** T2.4 Acceptance Criteria (plan:1149-1150)
- **Evidence:**

  Plan acceptance criteria with explicit oracles:
  
    plan:1149  "Pass: size — graph-store.ts ≤ 240 lines (down from 321) —
                oracle: wc -l < packages/core/src/domain/graph-store/graph-store.ts returns ≤ 240"
    plan:1150  "Pass: size — pipeline/index.ts ≤ 105 lines (down from 135) —
                oracle: wc -l < packages/core/src/domain/pipeline/index.ts returns ≤ 105"
  
  Measured at HEAD:
  
    packages/core/src/domain/graph-store/graph-store.ts   270   (> 240)
    packages/core/src/domain/pipeline/index.ts            111   (> 105)
  
  Root cause is legitimate and declared: EC-6 (plan:1111) mandated a security grep
  before deleting `countByWorkspace`; it found
  packages/core/tests/integration/graph-store/graph-store-isolation.integration.test.ts:35,57,58,82,117
  proving cross-workspace isolation through that method, and
  `.claude/rules/parsimony-ladder.md § Never on the chopping block` forbids deleting a
  security assertion for terseness. The port therefore has 4 members, not the 3 the
  budgets assumed. The implementation summary states this plainly at :109-114.
  
  The gap is procedural, not a concealment: the criteria and the Global DoD were never
  updated to match the authorized divergence.

- **Recommended action:** Amend the two acceptance criteria to the EC-6-adjusted numbers (or record a one-line ADR note), so the merged plan does not carry two criteria that its own authorized divergence makes unsatisfiable.


### F-arch-7: The wiki link stage was deliberately left byte-untouched, so its module doc now documents a deleted architecture: it introduces itself as the sibling of a file that no longer exists and explains its always-on posture by contrast with a flag that no longer exists. Same defect one file over in worker-stage-executor.ts.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts` line 4
- **Plan reference:** implementation summary T2.4 wiring claim — "wiki stage byte-untouched"
- **Evidence:**

  ```ts
  // packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:4,6
   * Sibling of `extract-stage.ts` (the LLM ENTITY-graph extractor). Runs for
   * `graphExtraction` flag) because it is deterministic and cheap — zero LLM. It parses the
  ```
  `extract-stage.ts` was deleted in a43368e9; `graphExtraction` was removed from
  PipelineDeps in the same commit.
  
  ```ts
  // packages/api/src/worker-stage-executor.ts:265
          // to the LLM entity-graph. Zero LLM, best-effort — a failure NEVER aborts ingest
  ```
  "complementary to the LLM entity-graph" — the LLM entity-graph is gone; the two lines
  above it were correctly updated ("this is the graph's only writer now"), so the file
  now contradicts itself within one comment block.
  
  Severity is LOW because behavior is unaffected and the surrounding call site WAS
  updated. It is listed because a reader arriving at the wiki stage — now the graph's
  only writer, i.e. the most load-bearing survivor of this milestone — is told to orient
  by a file that does not exist.

- **Recommended action:** Rewrite wiki-link-stage.ts:1-16 to describe the stage as the graph's sole writer, and drop the "complementary to the LLM entity-graph" clause at worker-stage-executor.ts:265.


### F-arch-8: The `@usetheo/rag/pipeline` barrel remains a cross-domain re-export hub: 12 symbols from ../wiki, plus ../graph-store and ../extraction. The excision narrowed it but did not address its identity, and the consequence is visible in the api layer, where an HTTP handler reaches a persistence port type through the pipeline barrel.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/pipeline/index.ts` line 88
- **Plan reference:** T2.4 step 6 — "Narrow graph-store/index.ts and pipeline/index.ts"
- **Evidence:**

  ```ts
  // packages/core/src/domain/pipeline/index.ts:88-104 — none of these live in pipeline/
  export { parseOkfFrontmatter } … from '../wiki/okf-frontmatter.js';
  export { buildOkfWikiPages, sanitizeConceptName } from '../wiki/okf-producer.js';
  export { parseWikilinks, slugifyWikiName } from '../wiki/wikilink-parser.js';
  export { normalizeOkfPath } from '../wiki/okf-path.js';
  export { buildOkfIndex } from '../wiki/okf-index.js';
  export { buildLogEntry, prependLogEntry } from '../wiki/okf-log.js';
  export { buildBundleEntries, bundleEntryPath } from '../wiki/okf-bundle.js';
  export { createGraphStore, type GraphStore } from '../graph-store/index.js';
  export { createHeuristicExtractor, type GraphExtractor } from '../extraction/index.js';
  ```
  
  Consumed thus:
  
  ```ts
  // packages/api/src/server/handlers/graph.ts:19
  import type { GraphStore } from '@usetheo/rag/pipeline';
  ```
  A read-endpoint handler importing a store port from the *pipeline* subpath, when
  graph-store is a module in its own right with its own barrel
  (packages/core/src/domain/graph-store/index.ts).
  
  The original rationale is recorded at 13f33e61:pipeline/index.ts — "re-exported here so
  the api worker resolves them via the existing @usetheo/rag/pipeline subpath — no new
  package export needed" — i.e. the barrel was a shortcut around adding a package export.
  That shortcut is what `.claude/rules/architecture.md § 3` calls minimizing the public
  API by accident of convenience rather than by design. It predates this milestone and
  is correctly out of its declared scope; recorded as the deferred-slice companion to
  ADR 0009 § Deferred ("the wiki stays coupled to a module … named for a deleted feature").

- **Recommended action:** In the deferred wiki-owned-store slice, add explicit `./wiki` and `./graph-store` package exports and point handlers/graph.ts and the worker at them, leaving `./pipeline` to export the pipeline.


### F-arch-9: Minor naming stretch, not a god-module. `parseBatchSize` parses a positive-integer concurrency setting, which is not a flag. The rename is otherwise a clear improvement and the module is cohesive (two boot-time env parsers, 33 lines).


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/api/src/env-flags.ts` line 26
- **Plan reference:** T3.1 — "rename graph-token-cap -> env-flags"
- **Evidence:**

  ```ts
  // packages/api/src/env-flags.ts:16,26
  export function isEnvFlagTrue(raw: string | undefined): boolean
  export function parseBatchSize(raw: string | undefined): number   // THEORAG_INGEST_BATCH_SIZE
  ```
  The header at :3-9 justifies the rename correctly against
  `.claude/rules/architecture.md § 6` (a file named for a helper it no longer contains).
  With F-arch-3 applied, the module reduces to `parseBatchSize` alone and the name
  becomes actively wrong.

- **Recommended action:** Resolve together with F-arch-3: if `isEnvFlagTrue` goes, rename to `env-config.ts` or fold `parseBatchSize` into the worker boot module that is its only caller.


### F-xval-8: The GraphRAG eval datasets survive as orphans, and their README documents a removed env flag and two consumers that no longer exist. It is also the sole non-test reason T3.1's own acceptance oracle fails.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `packages/core/eval/datasets/graphrag-v6-real-README.md:44-48`
- **Plan reference:** T3.3 Objective — 'Delete every eval harness, integration test and dogfood scenario whose subject is a removed strategy or a removed module'
- **Evidence:**

  Surviving orphans: packages/core/eval/datasets/graphrag-stage1.json, graphrag-v6-real.json,
  graphrag-v6-real-corpus.json, graphrag-v6-real.test.ts, graphrag-v6-real-README.md.
  README § Consumers names (i) "M4's gate driver ... with THEORAG_GRAPH_EXTRACTION_LLM=1" — the driver
  run-graphrag-global-gate.ts was deleted in 41c13ad9 and the flag in ecc7613e; (ii) "The M3 `s018`
  dogfood scenario" — deleted in 783d261a.
  This README is the ONLY production-tree hit for T3.1's acceptance oracle
  `grep -rn "THEORAG_GRAPH" packages/ | grep -v dogfood/scenarios` (the other 4 hits are inside the
  guard test that asserts the absence).

- **Recommended action:** Either delete the orphaned graphrag-v6-real* dataset family with the rest of T3.3's assets, or add a one-line header to the README stating the consumers were removed in v9-M2 (ADR 0009) and the dataset is retained only as corpus material. Prefer deletion — it is the parsimony-ladder rung-1 answer and it makes T3.1's oracle honest.

### F-xval-9: Four acceptance-criteria oracles fail literally while their intent is fully satisfied, because the greps cannot distinguish a live strategy value from prose describing its removal, nor from the guard test that asserts the absence.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md:602,603,1244,1246`
- **Plan reference:** T1.1 AC 2-3; T3.1 AC 3 and 5
- **Evidence:**

  T1.1 "`'graph'` appears zero times as a strategy value in production source" => 10 hits, ALL prose:
    strategy.ts:6,17 (the removal notice and REMOVED_STRATEGY_MESSAGE itself), the three oz.enum
    `description:` strings (retrievals.ts:124, answers.ts:143, answers-stream.ts:92), answers.ts:68,
    answers-stream.ts:56, sdk/types.ts:28, mcp/tools.ts:125,151. Zero are live enum members.
  T1.1 "`'global'` ... zero" => 18 hits: the same prose set plus the domain/eval family covered by
    F-xval-5 plus schema.ts:502.
  T3.1 "`grep -rn THEORAG_GRAPH packages/ | grep -v dogfood/scenarios` returns no lines" => 5 hits:
    4 inside packages/api/tests/contract/graphrag-excision.contract.test.ts (the guard asserting the
    absence) + 1 in the stale README of F-xval-8.
  T3.1 "`grep -rn graph-token-cap packages/` returns no lines" => 4 hits, ALL inside the same guard test.
  The behavioural intent is proven independently: the enum has exactly 3 members, the 422 fires on all
  three routes, and grepProductionSources() inside the contract test (which excludes tests) returns [].

- **Recommended action:** Record in the review report that these four oracles are over-broad rather than violated; if the plan is ever re-run, scope them with `--include='*.ts' | grep -v tests/ | grep -v '^\\s*\\*'`.

### F-xval-10: Three files land one task earlier than the plan assigns them. Every file is deleted, none is missed, and no commit ships a red tree — but the task->commit mapping in the summary is imprecise.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.git (commits 5e659333, 35f27821)`
- **Plan reference:** T1.2 '#### Files to edit' (router-observability.contract.test.ts, query-router.test.ts); T2.1 '#### Files to edit' (global-retriever.test.ts)
- **Evidence:**

  5e659333 (T1.1) deletes packages/api/tests/contract/router-observability.contract.test.ts (-512),
  packages/api/src/server/handlers/query-router.test.ts (-215) and
  packages/core/src/domain/retrievers/global-retriever.test.ts (-114) — the plan assigns the first two
  to T1.2 (plan:654-655) and the third to T2.1 (plan:769).
  Cause is the EC-2 rule the plan itself established ("the task that removes a symbol removes every file
  importing it") applied one hop earlier than the plan anticipated: all three import symbols the T1.1
  enum narrowing already invalidated. Consistent with the plan's spirit, ahead of its letter.

- **Recommended action:** No action beyond noting it. Optionally annotate the summary's Tasks table so T1.1's row acknowledges it absorbed three deletions the plan scheduled later.

### F-dom-2: The per-job handler factory's ENTIRE documented concurrency rationale — "its own per-job extraction usage sink", "never share the extraction usage sink (the extract-stage contract)", "closing the extract-stage.ts:88-91 contract" — survives T2.4 verbatim across four sites, while the sink, the stage and the file it cites were all deleted. The factory now builds nothing job-scoped that requires freshness (a `createGraphStore(pool)` closure, a tokenizer and a chunker), so a maintainer who believes the comment and then finds no sink is led to a wrong conclusion in either direction: either "the invariant is broken, panic", or "the factory is pointless, delete it" — without the real answer (it is now vestigial but harmless).

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `packages/api/src/worker.ts` line 439
- **Plan reference:** T2.4 — delete the extract stage; narrow the GraphStore port
- **Domain anchor:** .claude/rules/cycle-implement.md § Anti-patterns (stale rationale after deletion); Unbreakable Rule 3 (honesty — a comment asserting a safety property whose mechanism was deleted is a false statement in the codebase).
- **Evidence:**

  worker.ts:438-444  (SetupWorkerDeps.handlerFactory jsdoc)
     * ROADMAP-v8 M4 — a factory that builds a FRESH ingest handler (with its own per-job extraction
     * usage sink) per job. ... so concurrent jobs at `batchSize>1` never share the extraction usage
     * sink (the extract-stage contract).
  
  worker.ts:473-475
    // ROADMAP-v8 M4: when a per-job handler factory is wired, run the batch CONCURRENTLY with a
    // FRESH handler (per-job extraction usage sink) per job — closing the extract-stage.ts:88-91
    // contract so concurrent docs never share the sink.
  
  worker.ts:484   "(concurrent execution + per-job sink)"
  worker.ts:1036-1037  "The factory makes concurrent extraction usage-sink-safe"
  worker-stage-executor.ts:48-49  "The worker now builds a per-job stage executor
                                   (fresh extraction usage sink per job)"
  
  Proof the cited target no longer exists:
    $ ls packages/core/src/domain/pipeline/stages/
    chunk-stage.ts  embed-stage.ts  parse-stage.ts  store-stage.ts  types.ts  wiki-link-stage.ts
    (no extract-stage.ts)
    $ grep -rn "extractionLastUsage" packages --include="*.ts"   # zero production hits

- **Recommended action:** Rewrite the four comments to state the surviving reason the factory exists (per-job executor construction; the SHARED token bucket is injected precisely so it is NOT per-job — worker.ts:815,821), or collapse the factory to a single handler if the team accepts that no job-scoped state remains. Either way, drop every reference to `extract-stage.ts` and to the usage sink. Note that `env-flags.ts:28-32` already did this correctly for `parseBatchSize` — it dropped the old "batchSize > 1 is only SAFE because M4 made the extraction usage sink per-job" sentence. The worker did not follow through.

### F-dom-3: Same class as F-dom-2 but in a file this milestone DID edit — the graph-flag block was surgically removed from the `buildDefaultStageExecutor` call at :262-269 while the concurrency-safety comment eight lines above it, which justifies the per-job `buildHandler` factory by "each carries its own LLM extractor + its own `extractionLastUsage` sink", was left untouched and is now false for the very call it annotates. It also cites `extract-stage.ts` as the governing authority, a file deleted by T2.4 in this same span.

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `packages/api/dogfood/runner.ts` line 255
- **Plan reference:** T3.3 — retire the dogfood scenarios
- **Domain anchor:** Unbreakable Rule 3 (honesty); .claude/rules/error-handling.md § 5 (a comment that misdescribes a safety mechanism is worse than no comment).
- **Evidence:**

  runner.ts:253-257 (surviving comment)
    // Build a FRESH handler per job (see the concurrent worker below): each carries its own LLM
    // extractor + its own `extractionLastUsage` sink. `extract-stage.ts` documents that batchSize>1
    // MUST NOT share one extractor/usage-sink across concurrent docs (the last-write `onUsage` sink
    // would race), so the factory is invoked per job — never shared.
  
  runner.ts:262-269 (the call it annotates, AFTER this milestone's edit)
    executeStage: buildDefaultStageExecutor({
      pool, env: process.env, logger: workerLogger,
      embedder: meteredEmbedder.embedder,
      graphStore: createGraphStore(pool),
    }),
    # no extractor, no extractionLastUsage — the comment describes deleted arguments
  
  runner.ts:278 — a SECOND dangling citation:
    // buildHandler() (isolated extractor + usage sink), so the extract-stage.ts batchSize>1 MUST

- **Recommended action:** Delete or rewrite runner.ts:253-257 and :278 in the same commit family as T3.3. Full inventory of dangling references to deleted modules that survived the span (`grep -rn "extract-stage\|global-retriever" packages/*/src packages/api/dogfood --include="*.ts"`): worker.ts:441, worker.ts:474, runner.ts:255, runner.ts:278, wiki-link-stage.ts:4 ("Sibling of `extract-stage.ts`"), packages/core/src/domain/eval/community-hit.ts:10,14 ("global-retriever.ts mapReport"). The last two are outside my domain — flagged for the cross-validation and data-pipeline reviewers.

### F-dom-5: EC-8 decided the inertness of the `level` PARAMETER and documented it, but the SQL that makes it inert still runs: a correlated subquery over two permanently-empty tables is evaluated once per returned node on every `/graph` read.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 229
- **Plan reference:** ADR D6 + EC-8 — the `level` parameter is retained but provably inert and must be documented as such
- **Domain anchor:** ADR 0009 — an operation that structurally cannot affect the result is the defect class this milestone exists to remove
- **Evidence:**

  packages/core/src/domain/graph-store/graph-store.ts:229-234
    (SELECT c.community_key
       FROM graph_community_members m
       JOIN graph_communities c ON c.id = m.community_id
      WHERE m.entity_id = e.id
        AND c.workspace_id = $1 AND c.collection_id = $2 AND c.level = $3
      LIMIT 1) AS community_key
  evaluated per row up to `limit`, which is clamped to 2000 at :206.
  
  Live confirmation that both correlated tables are permanently empty (no writer survives):
    $ psql -U therag -d therag -c "select count(*) from graph_communities;"   -> 0
    $ psql -U therag -d therag -c "select count(*) from graph_community_members;" -> 0
  and the producers (`communities-stage`, `community-detection`, `community-store`) were
  all deleted in 325c58fc.
  
  This is not a correctness bug (NULL is the intended, documented answer) and it is not a
  measured hot-path problem — I did not benchmark it, and on empty tables the index probe
  is cheap. It is flagged because the milestone's own standard is that provable no-ops are
  declared, and the declaration stopped at the request parameter.

- **Recommended action:** Either replace the subquery with a literal `NULL::text AS community_key` plus a one-line comment pointing at EC-8/D4 (keeps the response shape and the `level` seam, removes the per-row work), or add an inline comment at :229 recording that the subquery is retained deliberately as the wiki-owned-store slice's seam. Do not leave it undeclared.

### F-dom-6: Orphaned schema is deliberate and correctly handled — no migration was written, the drizzle schema still declares all six tables, and the deferral has a recorded baseline. Recording as verified-clean with two residual notes rather than a defect.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/infrastructure/db/schema.ts` line 437
- **Plan reference:** ADR D4 — the six graph tables are NOT dropped in this milestone (plan :247-251)
- **Domain anchor:** pgvector/drizzle migration discipline; ADR D4's deferral + row-count baseline
- **Evidence:**

  No schema or migration file changed in the span:
    $ git diff --name-only 13f33e61..HEAD | grep -iE "schema|migration|\.sql"
    (no output)
  This matters specifically here: had `schema.ts` dropped the tables, a later
  `drizzle push --force` would DROP live data as drift. It did not. Correct call.
  
  Still declared: schema.ts:437 graph_communities, :479 graph_community_members (FK to
  graph_entities :484), :504 graph_community_reports, :537 graph_extraction_cache.
  Live DB (`\dt`) shows all six graph_* tables present; all six at 0 rows today.
  Baseline artifact for the deferred DROP exists and is asserted by the contract suite:
  `.claude/knowledge-base/releases/graph-table-row-counts-2026-07-26.md`
  (graphrag-excision.contract.test.ts:909).
  
  Residual notes (neither introduced by M2):
    1. `graph_entities` has NO document_id column and no FK to `documents`
       (verified via `\d graph_entities`), so a wiki page's `wiki_page` node and its
       `wiki_link` edges survive deletion of the document that created them. With the
       wiki stage now the graph's only writer, this orphan-accumulation behaviour is the
       graph's only lifecycle behaviour and deserves a line in the deferred wiki-store slice.
    2. Four of the six tables (communities, members, reports, extraction_cache) now have no
       writer at all; `graph_extraction_cache` also lost its last reader when T2.4 dropped
       `getCachedExtraction`/`putCachedExtraction` from the port.

- **Recommended action:** No action for this milestone — D4's deferral is the right call and is properly recorded. Carry note (1), document lifecycle, into the wiki-owned-store slice's scope alongside the table DROP, so the drop slice is not the first time anyone asks who deletes a wiki node.

### F-dom-7: Re-ingesting the same wiki document is node-idempotent but monotonically inflates `mention_count` and edge `weight`; `weight` is returned by `GET /graph`. Pre-existing semantics, but M2 makes them the graph's sole accumulation behaviour, and nothing tests it.

- **Found by:** review-v9-m2-graphrag-excision-domain-data-pipeline
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 116
- **Plan reference:** T2.4 — the wiki stage is the graph's only surviving writer
- **Domain anchor:** .claude/rules/testing.md § 4.1 (edge cases — re-running a valid operation at its boundary); pipeline idempotency
- **Evidence:**

  packages/core/src/domain/graph-store/graph-store.ts:116
    ON CONFLICT (workspace_id, collection_id, normalized_name)
    DO UPDATE SET mention_count = graph_entities.mention_count + EXCLUDED.mention_count
  packages/core/src/domain/graph-store/graph-store.ts:165
    ON CONFLICT (workspace_id, collection_id, src_entity_id, dst_entity_id)
    DO UPDATE SET weight = graph_edges.weight + EXCLUDED.weight, ...
  
  `wikiLinkStage` (packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:63-87)
  re-emits the page node and one edge per parsed wikilink on every ingest, and never
  deletes the page's prior edges. So editing and re-saving a wiki page N times yields
  weight = N for every unchanged link.
  Mitigations that keep this LOW: node identity is stable (`normalized_name` unique index),
  `degree` in the `/graph` response is `COUNT(*)` over edge ROWS (:210-217), not weight, so
  the primary ranking is unaffected; only the `weight` field inflates.
  Neither file was modified in this span — this is inherited behaviour, not a regression.
  No test exercises a second ingest of the same document through the wiki stage.

- **Recommended action:** Decide and document: either `weight` is a legitimate edit-frequency signal (say so in the stage docstring), or the stage should delete the page's outbound `wiki_link` edges before re-upserting. Add a re-ingest test alongside the F-dom-2 integration test so the chosen semantics is pinned rather than inherited.

### F-tests-5: `no_theorag_graph_flag_in_any_production_source` scans 1 of 34 dogfood files. `grepProductionSources` walks only packages/{core,api,mcp,sdk}/src (:51), and the caller adds exactly `packages/api/dogfood/runner.ts` as an extra.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/api/tests/contract/graphrag-excision.contract.test.ts` line 711
- **Plan reference:** T3.1 / EC-7 — "no THEORAG_GRAPH_* flag survives"
- **Evidence:**

  graphrag-excision.contract.test.ts:50-63  productionSources() roots =
    ['core','api','mcp','sdk'].map(p => resolve(REPO_ROOT,'packages',p,'src'))
  :711  grepProductionSources(/THEORAG_GRAPH/, ['packages/api/dogfood/runner.ts'])
  $ find packages/api/dogfood -name "*.ts" | wc -l
  34
  The 33 unscanned files are the scenario modules + helpers.

- **Recommended action:** Change the extras argument to a directory walk of packages/api/dogfood/**/*.ts (the file already has a `walk` helper at :53-60 and :885-893 it can reuse).


### F-tests-6: A surviving eval asset still instructs the reader to set a flag this milestone deleted, and names a gate driver this milestone deleted. T3.3's guard cannot see it because that guard only walks `.ts` files.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/core/eval/datasets/graphrag-v6-real-README.md` line 44
- **Plan reference:** T3.3 — "no eval/dogfood asset references a removed strategy"
- **Evidence:**

  packages/core/eval/datasets/graphrag-v6-real-README.md:44
    "- M4's gate driver ingests `graphrag-v6-real-corpus.json` (with
       `THEORAG_GRAPH_EXTRACTION_LLM=1`), then"
  THEORAG_GRAPH_EXTRACTION_LLM no longer exists (asserted absent for src at :708-712).
  The named "M4 gate driver" is packages/core/eval/run-graphrag-global-gate.ts,
  deleted in this span (git diff --diff-filter=D).
  The guard that should have caught it:
    graphrag-excision.contract.test.ts:882-896 no_eval_asset_references_a_removed_strategy
    -> `else if (e.name.endsWith('.ts') && ...)` — .md assets are skipped, and the
       regex is /strategy:\s*'(graph|global)'/ which would not match a flag name anyway.

- **Recommended action:** Either delete the stale bullet or extend the T3.3 walk to `.md` under packages/core/eval with a /THEORAG_GRAPH|run-graphrag-|strategy: '(graph|global)'/ regex.


### F-tests-7: `classifierMetrics` survives with a green unit test but its last production consumer was deleted with the router. It is now live code kept reachable ONLY by its own test — the inverse of the risk this milestone was auditing for.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/core/src/domain/eval/classifier-metrics.ts` line 1
- **Plan reference:** T1.2 — "remove the query router end to end (ADR D7)"
- **Evidence:**

  Surviving: packages/core/src/domain/eval/classifier-metrics.ts (+ .test.ts, 2 `it(`).
  Its only non-test consumer at 13f33e61 was
    packages/core/tests/unit/eval/router-accuracy.test.ts:12
      import { classifierMetrics } from '../../../src/domain/eval/classifier-metrics.js';
  which this span deleted (its real subject, createHeuristicQueryClassifier, is gone).
  $ grep -rn "classifierMetrics" packages --include='*.ts' | grep -v node_modules | grep -v '\.test\.'
  -> only the definition and the eval barrel re-export.

- **Recommended action:** Either delete classifier-metrics.ts + its test and drop the barrel re-export, or record an allowlist entry with a sunset in .claude/rules/code-quality-allowlist.txt stating the intended future consumer.


### F-wire-5: `countByWorkspace` survives on the narrowed GraphStore port with ZERO production callers — it is exercised only by an isolation integration test. The keep was authorized, but ADR 0009 was not updated and still documents a three-member port.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 80
- **Plan reference:** EC-6; implementation.md:109-114 divergence 1; ADR 0009:116-118
- **Evidence:**

  Port members at HEAD (graph-store.ts:76-86): upsertEntities, upsertEdges, countByWorkspace,
  listGraph — four, as the implementation summary states.
  Callers of countByWorkspace:
    packages/core/tests/integration/graph-store/graph-store-isolation.integration.test.ts:35,57,58,82,117 (real assertions)
    packages/api/src/server/handlers/graph.test.ts:39            (interface-satisfying stub)
    packages/core/src/domain/pipeline/stages/wiki-link-stage.test.ts:22  (vi.fn() stub)
  Zero non-test callers. check_wiring.py's "callers_count: 1" is its own impl file, not a caller.
  ADR 0009:116-118 still reads: "domain/graph-store, with its port narrowed to three members
  (upsertEntities, upsertEdges, listGraph)". The 4th member is absent from the ADR.
  Downstream cost, already conceded at implementation.md:112-114: graph-store.ts is 270 LoC
  against a <=240 budget and pipeline/index.ts 111 against <=105.

- **Recommended action:** Update ADR 0009 § Kept to say four members and why (the cross-workspace isolation proof), and either re-baseline the two file-size budgets or record them as accepted overruns. Keeping a port member solely to let a test assert tenancy is defensible; leaving the ADR describing a port that does not exist is not.



## INFO findings (13)

### F-arch-10: No issues found — this is the milestone's cleanest outcome and worth recording as the standard the other survivors did not meet.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 68
- **Plan reference:** T1.1 / ADR 0009 § Removed — graphWithVectorFallback and the two dispatch branches
- **Evidence:**

  ```ts
  // packages/api/src/server/providers/retriever-selection.ts:68-74
  const byStrategy: Record<RetrievalStrategy, Retriever> = { vector, keyword, hybrid };
  return {
    retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      const strategy = params.strategy ?? 'vector';
      return byStrategy[strategy].retrieve(params);
    },
  ```
  The map is now TOTAL over `RetrievalStrategy` (down from 108 lines with a
  `graphWithVectorFallback` wrapper and two special-cased branches). Type exhaustiveness
  makes reintroducing an unbacked strategy a compile error — the silent-no-op defect is
  structurally prevented, not merely deleted. The module doc at :17-20 states the change
  and its consequence accurately. OCP: a new strategy is one map entry, no branch edit.


### F-arch-11: No issues found. The kept endpoint discharges the ADR's honesty obligation in full — rewritten header explaining what now feeds it, why it survives where the two /communities* siblings did not, and an OpenAPI description that states the `level` parameter's inertness verbatim.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/api/src/server/handlers/graph.ts` line 8
- **Plan reference:** ADR 0009 § Kept — "GET /v1/collections/{id}/graph … Its documentation is rewritten to say what it now serves"
- **Evidence:**

  handlers/graph.ts:8-14 (what feeds it changed, and why the siblings died) and :55
  (the inert-parameter description quoted in F-arch-4). Scope check intact at :73
  (`requireScopeOnPrincipal('rag:read')`), workspace scoping from the principal at :74 —
  the excision did not weaken tenancy. This file is precisely the standard graph-store.ts
  should be held to.


### F-arch-12: No issues found on the mechanical rules — no DIP inversion, no new `any`, no new `console.log`, no CommonJS, no circular dependency introduced by the excision.


- **Found by:** review-v9-m2-graphrag-excision-architecture
- **File:** `packages/core/src/domain/pipeline/ingest.ts` line 124
- **Plan reference:** Hygiene sweep across 13f33e61..HEAD
- **Evidence:**

  ```
  $ grep -rn "@usetheo/rag-api\|packages/api" packages/core/src --include="*.ts"
  (no output)                          ← core never imports api (architecture.md § 2)
  
  $ git diff 13f33e61..HEAD -- "packages/*/src" | grep "^+.*: any\b\|^+.*as any"
  (no output)
  $ git diff 13f33e61..HEAD -- "packages/*/src" | grep "^+.*console\.log"
  (no output)
  ```
  The one `console.warn` in the span was REMOVED, not added — the best-effort
  graph-extract warning in ingest.ts went out with the extract block.
  packages/core/src/domain/graph-store/graph-store.ts now imports only `node:crypto` and
  `pg` types: T2.4's removal of `CachedExtraction` severed the last graph-store →
  extraction coupling exactly as plan:1084 predicted. app.ts (688 lines) and worker.ts
  (1068 lines) both shrank; both remain oversized, but that is pre-existing M9-owned debt
  the plan explicitly scopes out (plan:680).


### F-xval-11: Two plan criteria are unmeasurable by construction in this repository: no `test:coverage` script exists in any package, so neither the Global DoD coverage item nor the Final Phase coverage AC can ever be satisfied or refuted by any implementer.

- **Found by:** review-v9-m2-graphrag-excision-cross-validation
- **File:** `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-implement-validate-2026-07-27.md`
- **Plan reference:** Global Definition of Done — 'Coverage on changed files does not regress'; Final Phase AC 2
- **Evidence:**

  Validation report :25-27 — "coverage — SKIP — no 'test:coverage' script in package.json".
  `grep '"test:coverage"' packages/core/package.json packages/api/package.json` => no match.
  packages/core/vitest.contract.config.ts sets `coverage: { enabled: false }`.

- **Recommended action:** Not a defect of this implementation. Either add a `test:coverage` script (v9 backlog) or strike the criterion from future plan templates rather than carrying an item no run can discharge.

### F-dom-7: `GET /v1/analytics?collection_id=` keeps `scale.communities` and `scale.extraction.tokens`, both now permanently zero. Recording it as INFO rather than a defect because it is fully disclosed in three places and the values are honest zeros, not wrong values.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/api/src/server/handlers/analytics.ts` line 48
- **Plan reference:** plan:296 (R4) and plan:304 (Q2); ADR 0009:136
- **Domain anchor:** N/A — declared deferral
- **Evidence:**

  plan:296 "R4 — ... The fields are honest zeros, not wrong values. | v9 owner"
  plan:304 "Q2 — ... Does it belong to the deferred wiki-store slice, or to a third
            slice of its own?"
  adrs/0009-*.md:136 same consequence recorded.
  Contrast F-dom-1, whose `router` sibling on the SAME response has none of this.

- **Recommended action:** No action this slice. Keep Q2 open. If F-dom-1 is fixed by documenting rather than deleting, fold the two into one consistent statement about the analytics response.

### F-dom-8: The GQSR dogfood helper survived the scenario cull; its only remaining consumer is its own unit test, and its subject (global-query success rate over community reports) no longer exists.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/api/dogfood/_helpers/gqsr.ts` line 7
- **Plan reference:** T3.3 — retire the dogfood scenarios whose subject was removed
- **Domain anchor:** N/A — dead helper, not a published surface
- **Evidence:**

  packages/api/dogfood/_helpers/gqsr.ts:7 "GQSR reads 1 or 0 depending on whether the
  corpus forms communities."
  Grep for importers outside itself finds exactly one file:
  packages/api/dogfood/_helpers/gqsr.test.ts:3. The scenarios that used it
  (s017/s018/s021) were deleted in T3.3 (CHANGELOG.md:17).

- **Recommended action:** Delete `gqsr.ts` + `gqsr.test.ts`. Deferring to the dead-code / tests reviewers — raising here only so it is not lost between domains.

### F-dom-9: The three OpenAPI route defs still hand-duplicate the strategy enum instead of deriving it from `RetrievalStrategySchema`, so the structural drift risk this milestone paid to discover is retained. Recorded as INFO, not a defect, because the milestone added guards and they fail CLOSED.

- **Found by:** review-v9-m2-graphrag-excision-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 124
- **Plan reference:** plan:87-88 — 'hand-duplicated OpenAPI enum'
- **Domain anchor:** DRY (Unbreakable Rule 12) applied to contract declaration sites
- **Evidence:**

  Duplication sites: retrievals.ts:124, answers.ts:143, answers-stream.ts:92 — each
  an independent `oz.enum(['vector','keyword','hybrid'])` with no compile-time link
  to strategy.ts:28. Same for packages/sdk/src/types.ts:29 (the file's own comment at
  graphrag-excision.contract.test.ts:336-338 admits "the SDK union is hand-written
  and NOT imported from core, so nothing type-checks it against strategy.ts").
  
  Mitigation is real and passing (78/78, run above): the live spec is asserted for
  all three routes (:322-333), and the SDK/MCP copies are pinned textually
  (:335-341, :343+). The SDK pin is an exact-literal regex, so ADDING a value breaks
  the match and the test goes red — it fails closed, which is the property that
  matters. (A pure reformat would also go red: a false red, acceptable.)

- **Recommended action:** No action required for this slice. If a future slice touches these route defs, prefer deriving the OpenAPI enum from `RetrievalStrategySchema.options` so the guard becomes structural instead of textual.

### F-dom-4: The dogfood harness runs `batchSize: 4` with `Promise.all` (runner.ts:283-285) but never passes `tokenBucket` to `buildDefaultStageExecutor`, so each of the four concurrent per-job executors builds its OWN default bucket (worker-stage-executor.ts:107 `deps.tokenBucket ?? defaultBucket(deps.env)`) — exactly the "N jobs get N independent full-burst buckets (rate ceiling × N)" hazard that :48-50 documents. Reported for completeness of the concurrency sweep, NOT as a milestone defect: `git show 13f33e61:packages/api/dogfood/runner.ts` confirms `tokenBucket` was absent before this span too, and the production worker (worker.ts:821) does inject the shared bucket correctly. Harness-only blast radius.

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `packages/api/dogfood/runner.ts` line 262
- **Plan reference:** (pre-existing — NOT introduced by this milestone)
- **Domain anchor:** worker-stage-executor.ts:48-50 (the shared-token-bucket invariant)
- **Evidence:**

  $ git show 13f33e61:packages/api/dogfood/runner.ts | grep -n "tokenBucket"
  (no output — absent at the diff base as well)
  
  runner.ts:262-269   buildDefaultStageExecutor({ pool, env, logger, embedder, graphStore })
  runner.ts:283       { batchSize: 4, pollingIntervalSeconds: 1 },
  runner.ts:285       await Promise.all(
  worker-stage-executor.ts:107  const tokenBucket = deps.tokenBucket ?? defaultBucket(deps.env);

- **Recommended action:** Out of scope for v9-M2. File as a separate issue against the dogfood harness: hoist one `defaultBucket(process.env)` above `buildHandler` and inject it, mirroring worker.ts:815,821.

### F-dom-5: Confirming the plan's own claim rather than contradicting it, and handing it off: the surviving `listGraph` still correlates against `graph_communities` / `graph_community_members` at :229-234, and `analytics-sink-pg.ts:221,226` still aggregates `graph_communities` and `graph_extraction_cache`. T2.3/T2.4 deleted every WRITER of all three tables, so these reads are now permanently empty/zero rather than broken. I verified this is a dead-read, not a race: no locking, transaction boundary or shared state is involved, which is why it is INFO from the concurrency lens. The API-contract question ("should `communityKey` still be in the response shape at all?") belongs to the api-design and data-pipeline reviewers.

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `packages/core/src/domain/graph-store/graph-store.ts` line 229
- **Plan reference:** Plan line 943 — "the community key at :280-285 is a correlated subquery that yields NULL when `graph_communities` is empty, so the route degrades gracefully"
- **Domain anchor:** (cross-domain hand-off — data-pipeline / api-design, not concurrency)
- **Evidence:**

  graph-store.ts:229-234
    (SELECT c.community_key
       FROM graph_community_members m
       JOIN graph_communities c ON c.id = m.community_id
      WHERE m.entity_id = e.id AND c.workspace_id = $1 ... AND c.level = $3 LIMIT 1)
  
  analytics-sink-pg.ts:221  SELECT level, count(*)::text AS n FROM graph_communities
  analytics-sink-pg.ts:226  SELECT coalesce(sum(tokens),0)::text AS tokens FROM graph_extraction_cache
  
  Writers deleted this span: community-store.ts (-425), communities-stage.ts (-76),
  community-reports-stage.ts (-134), graph-store.ts putCachedExtraction (-27).
  Schema retained: schema.ts:437,504,537 (tables still declared — no drop migration).

- **Recommended action:** No concurrency action. Hand to data-pipeline/api-design: decide whether to keep the tables as historical data with permanently-null reads, or schedule a drop migration plus response-shape change in a follow-up milestone.

### F-dom-6: The plan justified keeping `isEnvFlagTrue` through the rename on the grounds that it "has non-graph callers". After the span it has NONE: its two production callers were `app.ts` (the router read, deleted by T1.2 — see the tombstone comment at app.ts:69) and `runner.ts:27` (deleted with the graph-extraction block). Every surviving reference is a test. `parseBatchSize`, the sibling the same plan line defends, IS genuinely still called (worker.ts:53). Raised here only because the surviving caller of `parseBatchSize` is the ingest-concurrency knob and I had to walk this file to clear it; the dead-export judgement itself is code-quality's call.

- **Found by:** review-v9-m2-graphrag-excision-domain-concurrency
- **File:** `packages/api/src/env-flags.ts` line 16
- **Plan reference:** Plan line 122 — "`isEnvFlagTrue` and `parseBatchSize` have non-graph callers and MUST survive"
- **Domain anchor:** (cross-domain hand-off — code-quality / tests, not concurrency)
- **Evidence:**

  $ grep -rn "isEnvFlagTrue" packages --include="*.ts"
  packages/api/src/env-flags.ts:16                       <- definition
  packages/api/src/env-flags.test.ts:3,27,30,31,...      <- test only
  packages/api/tests/contract/graphrag-excision.contract.test.ts:728-732  <- test only
  packages/api/src/server/app.ts:69  "v9-M2 T1.2: the router's isEnvFlagTrue/parseTokenCap reads are gone with the router."

- **Recommended action:** Confirm against the `/code-quality` audit whether `dead_code_unallowlisted_typescript` fired for this export. If it did not, understand why before trusting that gate. Either restore a production caller, delete the export, or allowlist it with a sunset per code-quality-golden-rule.md § 4.

### F-orch-2: The edge-case coverage ratio for this milestone (10/73 = 13.7%) is a matcher artifact and MUST NOT be read as a coverage number.


- **Found by:** orchestrator
- **File:** `.claude/skills/review/scripts/edge_case_coverage.py`
- **Plan reference:** Step 6 of skills/review/SKILL.md
- **Evidence:**

  Of the 63 items reported "missing", only 3 carry an EC-N identifier, and all
  three are the same acceptance bullet: "`pnpm -r typecheck` zero errors
  (EC-2)" — a GATE, not a test, so no test can ever keyword-match it. The
  remaining 60 are prose bullets from a deletion plan describing what was
  removed; keyword matching against a test tree cannot resolve them.
  
  Scoped by identifier instead, the plan declares EC-1..EC-15 and the tree
  cites every one except EC-11 (see F-orch-1). Caveat on that count: EC-N
  numbering is reused across plans (the tree also cites EC-16..EC-23, which
  belong to other milestones), so identifier presence is suggestive, not
  conclusive.

- **Recommended action:** Report the identifier-scoped result (14/15 with EC-11 open) in the review report, and record the 13.7% only alongside the reason it is meaningless here. Consider teaching the script to skip acceptance bullets that name a gate command rather than a behaviour.


### F-tests-8: One of the deleted core test files was never collected by any vitest config, so it contributed 0 to the 1051 baseline. The -91 arithmetic is therefore NOT inflated — but the collection blind spot that made a test file invisible is the same family as F-tests-3 and still exists.


- **Found by:** review-v9-m2-graphrag-excision-tests
- **File:** `packages/core/vitest.contract.config.ts` line 8
- **Plan reference:** test-count arithmetic (core 1051 -> 960 = -91)
- **Evidence:**

  Deleted: packages/core/eval/run-v8-scale-eval.test.ts
  packages/core/vitest.contract.config.ts:6-16 include list:
    'src/**/*.test.ts', 'scripts/**/*.test.ts', 'tests/unit/**/*.test.ts',
    'tests/contract/**/*.test.ts', 'eval/datasets/v8-scale/**/*.test.ts',
    'eval/with-llm-timeout.test.ts'
  `eval/run-v8-scale-eval.test.ts` matches none of these globs — not the
  `eval/datasets/v8-scale/**` prefix, not the single-file `eval/with-llm-timeout.test.ts`
  literal. Combined with `passWithNoTests: true`, the file was silently never run.

- **Recommended action:** Replace the two narrow eval globs with 'eval/**/*.test.ts' so no future test file under eval/ can be authored into silence.


### F-wire-6: `scale.communities` and `scale.extraction.tokens` on GET /v1/analytics are now permanently zero — their writers were deleted. Recorded here for traceability only: this one IS documented as an accepted, owned deferral.


- **Found by:** review-v9-m2-graphrag-excision-wiring
- **File:** `packages/api/src/server/store/analytics-sink-pg.ts` line 221
- **Plan reference:** plan.md:296 (R4), plan.md:304 (Q2), ADR 0009 § Consequences (deferred)
- **Evidence:**

  analytics-sink-pg.ts:221 SELECT ... FROM graph_communities  — community substrate deleted (T2.3)
  analytics-sink-pg.ts:226 SELECT sum(tokens) FROM graph_extraction_cache — the LLM extractors
    that were its only writer were deleted (T2.2); schema.ts:536 states plainly "Only the LLM
    extractor populates it; the heuristic path never touches it."
  plan.md:296 R4 names both fields, rates them Medium, assigns them to the v9 owner, and
  justifies the deferral by the one-risk-dimension rule; plan.md:304 Q2 carries the open
  question. Contrast F-wire-1, where the equivalent router surface got no such record.

- **Recommended action:** No action this milestone. Ensure the deferred slice that answers Q2 also picks up F-wire-1 so the analytics surface is narrowed once, not twice.



## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-architecture.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-cross-validation.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-domain-api-design.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-domain-concurrency.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-domain-data-pipeline.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/orchestrator.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-tests.md`
- `.claude/agents/review-v9-m2-graphrag-excision-2026-07-27/review-v9-m2-graphrag-excision-wiring.md`

---

# Orchestrator verdict analysis

Written after consolidation. The script counts findings; this section judges whether
they are 9 problems or one problem with 9 faces, because the two demand different fixes.

## Verdict: NEEDS_FIXES (not NEEDS_DEEPER)

`cycle-review § Verdicts` sets `READY_TO_MERGE` at "no BLOCKER, ≤ 2 HIGH". There are
**0 BLOCKER and 9 HIGH**, so merge is blocked.

It is **not** `NEEDS_DEEPER`. That verdict returns to `/to-plan` for re-scoping, and is
warranted when a review finds the plan itself was wrong. Here the plan was right and was
executed: cross-validation measured **8 tasks fully implemented, 1 partial, 1 authorized
divergence, 0 missing**, with **0 false claims** against 77 acceptance criteria and 7/7
ADRs respected. Every HIGH is a targeted, well-understood deletion or documentation fix.
The scope does not change.

## The 9 HIGH are one systemic defect

**The milestone deleted producers and kept the surfaces they fed.**

| Surface kept | Producer deleted | Found independently by |
|---|---|---|
| `PipelineDeps.graphStore?` + docstring asserting a writer | extract-stage reader (T2.4) | architecture, data-pipeline |
| `GET /v1/analytics` `router` block (required, permanently 0) | 3 handlers wrote `query_router_class` (T1.2) | wiring, api-design, orchestrator |
| `domain/eval` — 14 symbols on the published `./eval` subpath | `run-v8-*` runners (T1.2) | architecture, wiring, cross-validation |
| `RetrieverFallbackObserver` + its threading | graph/global branches (T1.1) | wiring, data-pipeline |
| `GLOBAL_CONFIG = 'global'` | the literal became a 422 in T1.1 | architecture |

**Each instance reproduces the exact defect class this milestone exists to remove** — a
surface advertising something the system does not deliver — one layer down. A caller of
`GET /v1/analytics` receives `fallback_rate: 0` and cannot distinguish "no fallback
occurred" from "nothing records fallbacks anymore". That is the silent-degradation
pattern, relocated from retrieval to analytics.

Three-reviewer convergence on the analytics block, and two-reviewer convergence on three
others, was reached with no shared context — the agents ran in parallel and could not see
each other's output. Independent convergence is the strongest signal this pipeline
produces, and it is why these are HIGH rather than MEDIUM.

## Why the gates did not catch any of it

Not bad luck — three separate gates were structurally incapable:

| Gate | Why it was blind |
|---|---|
| `/code-quality` D1 (knip) | An orphan exported on a **declared package subpath** is an entry point by knip's model. Publication hides death. Its sole cap was `symbol_fab_unverifiable_typescript` — the detector declaring it could not check. |
| `wiring_triad` | Never ran (no `.progress` file). And per the wiring reviewer it **could not have caught these anyway**: pillar (b) hard-codes a repo-root `tests/integration/` absent from this monorepo, failing all 12 symbols including the correctly-wired `wikiLinkStage`; pillar (a) counts barrel re-exports and doc comments as callers. Treat any `wiring_triad` PASS on this repo as advisory. |
| typecheck | `packages/core/tsconfig.contract.json:47` admits **2 of 57** core test files and **0 of 34** dogfood files. |

A fourth was found and fixed during this review: `consolidate_findings.py` globbed
`*.yml` only, so every `*.yaml` findings file would have been discarded silently — the
verdict computed over a subset with no warning and no count mismatch
(`cycle-judge-codex.md` calls this `META_DEFECT_FOUND`). Fixed in `e3560b8a`; it was live
in this run.

## What the milestone got right — this is not a failing slice

- **The headline goal is met.** `strategy:'graph'` and `strategy:'global'` return a typed
  422 naming the removal, the version, the ADR and the replacement, on all three routes,
  re-verified live. **All four contract surfaces agree** on `['vector','keyword','hybrid']`
  — core, OpenAPI, SDK, MCP.
- **Nothing live was broken.** The wiki link-graph still writes and reads; `wikiLinkStage`
  and `GET /v1/collections/:id/graph` verified at the exact lines claimed; no scope regressed.
- **The deletion itself is clean.** `pnpm -r typecheck` exit 0, `pnpm -r build` exit 0,
  api 1511 passed, core 960 passed — all re-run independently by the wiring reviewer.
- **No orphaned test deletions.** All **49** deleted test files traced individually, not
  sampled; every subject was itself deleted.
- **The ADR is honest.** 9/9 sections, bidirectional supersession, and it argues carrying
  cost rather than falsification — `/falsif/i` appears exactly once, on the heading denying it.

## Fix list, ordered

1. `GET /v1/analytics` `router` block — remove it, or document the permanent zeros the way
   D6/EC-8 documented the inert `level`. It is **not** covered by the declared deferral
   (plan `:296`/`:304` and ADR `:136` scope the accepted zeros to `scale.communities` /
   `scale.extraction.tokens` only). Restore coverage: its guarding test and dogfood `s019`
   were deleted with the producers, not with the surface.
2. `PipelineDeps.graphStore?` — drop the field, or state its inertness. Today its docstring
   asserts a writer that does not exist in the module. `@usetheo/rag` is published, so this
   is external contract.
3. `domain/eval` 14 orphans — delete, or add to the ADR's `§ Kept` list with the same
   explicitness used for `graph-store` and the heuristic extractor. At minimum drop
   `GLOBAL_CONFIG` / `GRAPH_BOUNDED_CONFIG`, which publish a value the contract rejects.
4. `RetrieverFallbackObserver` and its threading — no firer remains.
5. EC-11 (MEDIUM, orchestrator) — the MCP client sees zod's generic enum error, not the
   migration message the HTTP surface gives. Fail-closed holds; the affordance does not.
6. Stale docstrings citing deleted modules — `worker.ts:441,474`, `runner.ts:255,278`,
   `wiki-link-stage.ts:4`, `community-hit.ts:10,14`, `pipeline/types.ts:101-104`.

## Resolved during this review

- **5.2 MB `packages/core/eng.traineddata`** — a tesseract.js model swept in by an unscoped
  `git add` in `a9be2587`, invisible to every LOC figure because binaries contribute 0/0 to
  `--numstat`. Untracked and gitignored in `825ad29d`. **It remains in local commit
  `a9be2587`**; the 19 commits are unpushed, so a history rewrite is still available and is
  the repo owner's call, not one to make mid-review.
- **Two false claims in the implementation summary**, both the orchestrator's, both caught by
  cross-validation and corrected in `bff9e731`: LOC stated as −2,613 when measured −2,843
  (contradicting the project's own CHANGELOG), and "tsconfig blindness fixed in `a9be2587`"
  when that commit touched zero tsconfig files.

## Release warning — do NOT use `--bump auto`

Measured: `compute_next_version.py --current v0.0.0-rc.88 --bump auto` returns **`1.0.0`**,
because `cycle-release § Bump-level derivation` promotes to major when `§ Removed` is
non-empty, and the prerelease-line special case only protects `patch`. That would cut a
first stable major off a deletion milestone — an implicit production-ready claim that
`public-copy.md § 3` forbids without sustained measured evidence. Pass an explicit bump.

*(The tag lookup itself is fine: the release skill uses `git tag -l 'v*' --sort=-v:refname`,
which resolves `v0.0.0-rc.88` correctly. `git describe` returns the stale `v0.0.0-rc.8`
because tags live on `main`, but the skill already documents and avoids that.)*

## Carried into review unverified — and still unverified

1. **`wiring_triad` never ran**, and is broken on this repo regardless (above).
2. **Coverage is unmeasurable by construction** — no `test:coverage` script exists anywhere;
   three configs set `coverage: { enabled: false }`. The plan wrote two criteria no run can
   discharge. Not satisfied, not violated: **unmeasured**.
3. **`dogfood-run` and the api integration suite did not run** (no `OPENAI_API_KEY`). Both
   cross-validation and wiring flag this as the item review should weigh most, since it is
   the only guard against a broken live product. Partly compensated by the real-Postgres
   wiki proof, which the tests reviewer re-ran green (core 315 passed, api 164 passed).

## Handoff

`NEEDS_FIXES` → return to `/implement` for the 6-item fix list. Re-run `/review` once, after
the batch — not after each fix (`cycle-review § Anti-patterns`).
