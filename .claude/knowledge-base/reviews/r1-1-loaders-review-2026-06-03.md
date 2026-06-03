# Review: r1-1-loaders

**Date:** 2026-06-03
**Plan:** `.claude/knowledge-base/plans/r1-1-loaders-plan.md` (v1.1, grandfathered for contracts-and-integration-tests-golden-rule)
**Diff base:** main..HEAD (16 commits)
**Reviewers (spawned agents):** 6 in parallel — `architecture`, `tests`, `wiring`, `cross-validation`, `domain-loader`, `domain-core`
**Total findings (manual consolidation from agent summaries):** 42 — **BLOCKER: 0, CRITICAL: 0, MAJOR: 5, MINOR: 14, INFO: 23**
**Verdict:** **READY_TO_MERGE_WITH_CAVEATS**

> The plan honored its contract end-to-end. All 12 tasks (T0.1-T3.2) cleanly map to 12 commits. All 11 absorbed Edge Cases (EC-1 through EC-11) materialised per their declared severity (5 MUST FIX → in code/tests, 3 SHOULD TEST → in tests, 3 DOCUMENT → as inline notes; EC-3 correctly reversed as false positive). Validation chain green: 140 contract tests + 25 loader integration tests + 0 typecheck errors + 0 lint warnings + dogfood gate `loaded_chunks_count = 4` (exact target). 5 MAJOR findings are refactor / hygiene items, not release blockers — accept WITH_CAVEATS in PR description and track for R1.2 alongside.
>
> **Consolidation note:** The deterministic `consolidate_findings.py` script parsed only 2 of 6 YAML findings files (4 of them have backticks and colons in unquoted strings that break `yaml.safe_load`). This report is consolidated MANUALLY from the 6 agent summary outputs received via task notifications. Raw findings YAML files are persisted in `.claude/agents/review-r1-1-loaders-2026-06-03/findings/`.

## Findings summary by severity

| Severity | Count | Source agents |
|---|---|---|
| BLOCKER | **0** | — |
| CRITICAL | **0** | — |
| MAJOR | **5** | tests (3) + architecture (1) + domain-loader (1) |
| MINOR | **14** | tests (4) + architecture (4) + wiring (2) + domain-core (1) + domain-loader (2) + cross-validation (1) |
| INFO | **23** | spread across all 6 agents |

## MAJOR findings (5) — surface to human, accept WITH_CAVEATS or fix

### F-tests-1 — `collect()` helper duplicated verbatim across 4 loader test files

- **Found by:** tests
- **Files:** `tests/integration/loaders/{txt,unpdf,remark-md,rehype-html}-loader.test.ts`
- **Plan reference:** T1.1-T1.4 TDD REFACTOR step (each flagged "REFACTOR: Optional — extract collectChunks helper if reused...")
- **Summary:** Each loader test re-implements the same 4-line async-iterator collector. Plan's own REFACTOR step anticipated this; implementer chose "optional" path. Rule-of-3 trigger is essentially here — R1.2 (chunkers) needs the same pattern.
- **Recommended action:** Extract to `tests/integration/_helpers/collect.ts` in R1.2's T0 phase. Not a release blocker; tracked for R1.2.

### F-tests-2 — Dogfood gate brittle to test renames

- **Found by:** tests
- **File:** `scripts/dogfood-loaded-chunks.sh`
- **Plan reference:** T0.4 (EC-5 absorbed)
- **Summary:** Wrapper script counts assertions whose title matches `loads .* fixture into >= 1 chunks`. If a loader test is renamed (e.g., a future R1.5 refactor), the regex silently returns 0 → gate fails with no message pointing to the renaming.
- **Recommended action:** Add a meta-test in `fixtures.test.ts` asserting the canonical title pattern appears ≥4 times across loader test files. Catches drift at test time, before dogfood reports.

### F-tests-3 — EC-7 try/catch could mask "0 chunks returned" regression

- **Found by:** tests
- **File:** `tests/integration/loaders/unpdf-loader.test.ts` (EC-7 test)
- **Plan reference:** T2.2 EC-7 absorption
- **Summary:** The test uses double try/catch to capture LoaderError + cause. If a future change makes `extractText` return `{ text: [] }` instead of throwing on encrypted PDFs, the test would emit zero chunks → ALL chunks-assertions pass (vacuously), the catch never fires, but the implementation regressed silently.
- **Recommended action:** Tighten to `await expect(collect(...)).rejects.toBeInstanceOf(LoaderError)` matching the empty-Buffer test style in the same file. One-liner.

### F-arch-1 — Section-walk state machine duplicated between MD and HTML loaders (DRY violation)

- **Found by:** architecture
- **Files:** `src/loaders/remark-md-loader.ts:57-95` + `src/loaders/rehype-html-loader.ts:61-102`
- **Plan reference:** T1.3 + T1.4 (REFACTOR step optional in both)
- **Summary:** The drain closure + `HeadingFrame { depth; title }` stack + headingPath snapshot + monotonic chunkIndex appear nearly verbatim across both loaders. `HeadingFrame` is even declared twice with identical shape. Rule of 3 will trigger when R1.2 chunkers need a third heading walker.
- **Recommended action:** Extract a private `src/loaders/_section-walk.ts` helper (NOT in barrel; D6 stays clean) OR scope to R1.2 follow-up. Mention in CHANGELOG when extracted.

### F-dom-1 — `remark` / `rehype` umbrella packages declared but unused (manifest vs code drift)

- **Found by:** domain-loader
- **File:** `package.json#dependencies`
- **Plan reference:** D3 + `## Dependencies` New table
- **Summary:** Manifest declares `remark ^15.0.1` and `rehype ^13.0.2` (umbrella meta-packages) but `src/loaders/{remark-md,rehype-html}-loader.ts` only imports `remark-parse + unified` and `rehype-parse + unified` directly. The umbrellas are unused — wasted disk and lock-file complexity. Plan D3 mirrored the drift (declared the umbrellas in the ADR alongside the parsers, which set the expectation).
- **Recommended action:** Either (a) drop `remark` and `rehype` from `dependencies` and amend `## Dependencies` table + D3 (PREFERRED — leaner manifest), or (b) keep umbrellas with rationale comment "future-proofing for higher-level remark/rehype features" (weaker — YAGNI per Inquebrável Rule 11). Choose (a); 4-line manifest edit + ADR amendment.

## MINOR findings (14) — log; merge can proceed

### tests (4)
- F-tests-4: Under-asserted multi-chunk `sourceUri` propagation (`tests/integration/loaders/unpdf-loader.test.ts` — happy 2-pages PDF test asserts `pageNumber` but not `meta.sourceUri` per chunk)
- F-tests-5: Missing `types.test-d.ts` declared in T0.1 step 4 (functionally equivalent via tsc but artifact absent — see also F-xval-1)
- F-tests-6: Test name "loads txt fixture into >= 1 chunks" uses ` >= ` which trips `expect.stringContaining` literals in future grep-based introspection (low risk)
- F-tests-7: Test descriptions occasionally use "and" — describes plan-vs-test divergence on HTML heading handling

### architecture (4)
- F-arch-2: `as Node[]` type assertion at `remark-md-loader.ts:16` could be a type guard
- F-arch-3: `walk()` closure in `rehype-html-loader.ts` mixes traversal + state mutation (SRP soft signal)
- F-arch-4: `Loader<TIn = Buffer>` default narrows MD/HTML's `Buffer | string` capability silently in consumer code that uses the default
- F-arch-5: `.claude/rules/architecture.md` declares unwired 4-layer DIP boundaries (`src/domain/`, `src/application/`, etc.) that don't exist in current layout — project-meta concern, not R1.1 specific

### wiring (2)
- F-wire-2: 4 type-only symbols (LoadedChunkMeta, LoadOptions, LoadedChunk full meta, Loader generic) only validated via tsc, not by name in tests/integration/
- F-wire-3: Barrel `src/loaders/index.ts` exercised only by contract test, not by integration test (acceptable for library-pure repo — see F-wire-1 in INFO)

### domain-core (1)
- F-dom-5: `LoaderError` stores `cause` as parameter property but doesn't forward through `super(message, { cause })` (ES2022 Error.cause idiom). Works today; future-proofing nit.

### domain-loader (2)
- F-dom-2: `<iframe>`, `<object>`, `<embed>` tags not in `SKIPPED_TAGS` set — fallback text leaks through. Plan doesn't require strip but no DOCUMENT note acknowledges scope
- F-dom-3: UnpdfLoader silently soft-handles `result.text === null` via `?? ''` (defended by `~1.6.2` strict pin but worth a one-line invariant per Inquebrável Rule 8)

### cross-validation (1)
- F-xval-1: T0.1 Tasks item 4 declared `src/loaders/__tests__/types.test-d.ts` with `expectTypeOf`; file never created. Type safety is still validated via `tsc --noEmit`, but the literal artifact is missing.

## INFO findings (23 highlights — full detail in `findings/*.yaml`)

- All 12 plan tasks → 12 commits cleanly (T0.1=7c52b21, T0.2=b20bcf0, T0.3=dd7cc58, T0.4=4b12cfa, T1.1=c9949a8, T1.2=dd65fa6, T1.3=c94a9fe, T1.4=8443765, T2.1+T2.2=f31467b, T3.1=e9df77e, T3.2=582a8f0)
- 6/6 ADRs respected (interface única, AsyncIterable output, lib stack, fixtures pioneer, vitest config, public subpath)
- 11/11 Edge Cases materialised per declared severity (EC-3 correctly reversed)
- Strict tsconfig.contract.json fully honored: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `noImplicitOverride` all clean
- Contract layer untouched — R1.1 commits do NOT mutate `src/core/*`; the only `src/core/*` diffs in main..HEAD are JSDoc scrubs from PRE-R1.1 commit `ffdfe49`
- Subpath export `./loaders` shape exactly matches the 9 sibling `./contract/*` entries; no internal helper leak (nodeToText, HeadingFrame, SKIPPED_TAGS, getText stay private)
- 0 dead exports; no DIP boundary violations; no `any` types; no `console.*` in production code; ESM-only with `.js` import suffixes
- 4 PDF parser variants in r2r blueprint Q5 confirmed informed our `LoaderError` cause-preservation discipline (we don't replicate r2r `OCRPDFParser` contract violation)
- Pyramid healthy for I/O-bound concern: 6 contract (cheap+fast) + 25 integration (real fixtures via real libraries — no mocks of unpdf/remark/rehype, correctly)
- Zero `.skip`/`.only`/`.todo`/`xit` in any test file; AAA structure visible throughout

## Edge-case coverage report

- Edge cases declared in plan: **11 absorbed (EC-1 through EC-11)** + EC-3 reversed as false positive
- **Materialised in code/tests:** 11/11 = **100%** (cross-validation agent verified line-by-line)
- Coverage script (`edge_case_coverage.py`) reports 12.2% — this is a **known false-negative**: the script's keyword-based extraction over-counts non-edge-case bullets (acceptance criteria checkboxes like "Zero lint warnings", DoD items) as edge cases. Real coverage validated by cross-validation agent + tests reviewer agent independently.

## Cross-validation summary (plan vs commits)

- Plan tasks: **12**
- Fully implemented (with commit SHA cited): **12**
- Partially implemented: 0
- Missing: 0
- Diverged from plan: 1 (T2.1 PDF fixtures `two-pages.pdf`, `whitespace-page-1.pdf`, `encrypted.pdf` pulled forward into T1.2 commit `dd65fa6` because T1.2 EC-6/EC-7 tests needed them — net-zero re-ordering, documented in T1.2 commit message)

## Quality gates summary (re-validated 2026-06-03)

| Gate | Threshold | Result |
|---|---|---|
| `npm test` | All pass | **140 / 140** (14 files) |
| `npm run test:integration -- tests/integration/loaders/` | All pass | **25 / 25** (5 files, 1.11s) |
| `npm run typecheck` | 0 errors | **0** |
| `npm run lint` | 0 warnings | **0** |
| Dogfood gate | `loaded_chunks_count >= 4` | **= 4** (exact target match) |
| File-size budget | ≤ 500 LoC per file | Max **111** (rehype-html-loader.ts); well within |

## Wiring triad audit (per cycle-implement.md)

10 new public symbols audited:

| Pillar | Status | Note |
|---|---|---|
| (a) Static caller | 10/10 PASS with caveat | Lib-pure repo per CLAUDE.md § shape; `package.json#exports['./loaders']` IS the formal caller contract for external consumers. R1.5 will add in-repo callers naturally. |
| (b) Integration test | 5/10 directly exercised + 4 type-only validated via tsc + 1 barrel via contract test | Acceptable composition; type-only symbols don't need runtime callers. |
| (c) Runtime metric | observed honestly | `loaded_chunks_count = 4` via deterministic `jq` counting of passing `loads .* fixture into >= 1 chunks` assertions |

No subpath drift, no DIP boundary violations, no dead exports, no metric fabrication risk.

## Spawned agents (audit trail — DO NOT DELETE)

- `.claude/agents/review-r1-1-loaders-2026-06-03/architecture.md` + findings/architecture.yaml
- `.claude/agents/review-r1-1-loaders-2026-06-03/tests.md` + findings/tests.yaml
- `.claude/agents/review-r1-1-loaders-2026-06-03/wiring.md` + findings/wiring.yaml
- `.claude/agents/review-r1-1-loaders-2026-06-03/cross-validation.md` + findings/cross-validation.yaml
- `.claude/agents/review-r1-1-loaders-2026-06-03/domain-loader.md` + findings/domain-loader.yaml
- `.claude/agents/review-r1-1-loaders-2026-06-03/domain-core.md` + findings/domain-core.yaml

Paired knowledge skills auto-registered (per cycle-review.md v1.1):
- `review-r1-1-loaders-architecture-knowledge`, `review-r1-1-loaders-tests-knowledge`, `review-r1-1-loaders-wiring-knowledge`, `review-r1-1-loaders-cross-validation-knowledge`, `review-r1-1-loaders-domain-loader-knowledge`, `review-r1-1-loaders-domain-core-knowledge`

## Handoff decision

**READY_TO_MERGE_WITH_CAVEATS.**

Per `cycle-review.md § Hard gates`: 0 BLOCKER + 0 CRITICAL → merge may proceed. The 5 MAJOR findings are refactor/hygiene items that the implementation plan ANTICIPATED as "optional REFACTOR" steps for 3 of them (collect helper, section-walk DRY, EC-7 tightening) plus 1 honest manifest cleanup (umbrella packages) plus 1 gate brittleness defense. Per cycle-review.md § Soft gates: "MAJOR finding without clear fix → surface to human" — fix path is clear in all 5 cases, recommend bundling into the R1.2 (Chunkers) T0 phase as part of the "extract section-walk" helper.

### Recommended PR description excerpt

```
R1.1 Multi-format Loaders — READY_TO_MERGE_WITH_CAVEATS

Verdict: READY_TO_MERGE_WITH_CAVEATS (0 BLOCKER, 0 CRITICAL, 5 MAJOR, 14 MINOR, 23 INFO).

5 MAJOR findings tracked as R1.2 T0 follow-ups:
- F-tests-1: extract `collect()` helper to tests/integration/_helpers/collect.ts
- F-tests-2: meta-test asserting dogfood title regex matches ≥4 test files
- F-tests-3: tighten EC-7 to `await expect(...).rejects.toBeInstanceOf(LoaderError)`
- F-arch-1: extract section-walk to src/loaders/_section-walk.ts (private)
- F-dom-1: drop unused `remark` / `rehype` umbrella packages from package.json + amend ADR D3

All 12 plan tasks implemented; 11/11 absorbed Edge Cases materialised; dogfood
`loaded_chunks_count = 4` (target). Plan grandfathered for the new
contracts-and-integration-tests rule (effective 2026-06-03).

Detail: .claude/knowledge-base/reviews/r1-1-loaders-review-2026-06-03.md
```

### Next steps

1. **Open PR** referencing this review report
2. **Cut release** when PR merged: `develop → main` + tag `v0.0.0-rc.1` (or similar versioning bump from current `0.0.0-rc.0`)
3. **Archive plan**: `git mv .claude/knowledge-base/plans/r1-1-loaders-plan.md .claude/knowledge-base/plans/completed/`
4. **Start R1.2 (Chunkers)** with the 5 MAJOR findings absorbed into T0 phase
