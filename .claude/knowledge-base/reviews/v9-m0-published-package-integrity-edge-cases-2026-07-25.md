# Discover Edge Case Review — v9-m0-published-package-integrity

Date: 2026-07-25
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/v9-m0-published-package-integrity-plan.md`
Research questions analyzed: 8
Edge cases found: 10 (MUST FIX: 4, SHOULD TEST: 3, DOCUMENT: 3)

Every edge case below was produced by actually running the plan's Fase A queries against the clones, not by reading the plan and imagining failures. Four of them fired.

## MUST FIX

### EC-1: Q5's bullmq hotspot does not exist where the plan points
- **Affected question:** Q5
- **Family:** Method
- **Scenario:** The plan's Fase A runs `await import(` over `.claude/knowledge-base/references/bullmq/src/`. Executed: it returns **3 hits, none of them related to `redis`** — bullmq's optional peer. The optional-provider gating in bullmq lives in `.claude/knowledge-base/references/bullmq/src/classes/redis-connection.ts` (the `redis` handling is concentrated there, e.g. `redis-connection.ts:87`, `:105`, `:728`), reached by a different mechanism than a top-level `await import`.
- **Impact:** Q5 loses its second source and the `await import` recommendation for SIS-3 becomes single-source (inngest-js only), which the plan's own two-source checkpoint would then downgrade from recommendation to observation — i.e. the milestone's central optional-dependency decision would ship unsupported.
- **Suggested fix:** In Q5's Fase A, add the fallback `grep -rn "redis" .claude/knowledge-base/references/bullmq/src/classes/redis-connection.ts` and name that file as the bullmq hotspot.

### EC-2: Q7's Fase A filters on a file suffix that exists nowhere in scope
- **Affected question:** Q7
- **Family:** Method
- **Scenario:** Fase A greps `--include=*.test-d.ts`. Executed: `find inngest-js nango mcp-typescript-sdk -name "*.test-d.ts"` returns **zero files**. The type-level assertions in these projects live *inline in `.test.ts`* (`expectTypeOf` matches in `.claude/knowledge-base/references/inngest-js/packages/inngest/src/react.test.ts`, `.../components/Inngest.test.ts`, and four more).
- **Impact:** Executed as written, the query returns empty and the halt-loop marks Q7 BLOCKED after 3 retries — losing the entire contract-test corner that DEL-17's remedy depends on.
- **Suggested fix:** Drop the `*.test-d.ts` filter from Q7's Fase A; keep `*.test.ts` and search `expectTypeOf|assertType|Equal<`.

### EC-3: Q1's strongest corroborating source is excluded by the In-Scope table
- **Affected question:** Q1
- **Family:** Coverage / Citation
- **Scenario:** Q1 declares nango and mcp-typescript-sdk. A sweep for jobs installing a published artifact also surfaced `.claude/knowledge-base/references/composio/.github/workflows/cli.install-health-check.yml` — a scheduled canary that resolves the newest *published* release, installs it pinned, and fails when the release is broken, with commentary explaining why a previous non-pinned canary silently passed. But the In-Scope table restricts composio to `ts/packages/`, so a compliant executor must skip it.
- **Impact:** Q1 — the question that decides M0's headline gate — resolves against essentially one source (nango), which `cycle-discover § Anti-patterns` calls out explicitly ("Stopping at one source").
- **Suggested fix:** Extend composio's In-Scope row to `ts/packages/`, `.github/workflows/cli*.yml`.

### EC-4: Q2 excludes the one CI-native instance of the pack+publint+attw gate
- **Affected question:** Q2
- **Family:** Coverage / Citation
- **Scenario:** Q2 scopes to anthropic-sdk and openai-node, where the gate lives in shell scripts (`scripts/lint`). The only instance wired directly into a CI workflow is `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:86-100` (`pnpm run local:pack` → `publint --pack npm ./dist` → `attw inngest.tgz` → explicit fail step). inngest-js's In-Scope row lists only `packages/inngest/`, excluding it. Separately, `publint` also appears in `.claude/knowledge-base/references/composio/package.json`, giving the technique five instances across four projects — but the plan can currently cite two.
- **Impact:** The blueprint would under-report how settled this pattern is, and would lack the one example shaped like the CI job M0 must actually write.
- **Suggested fix:** Extend inngest-js's In-Scope row to `packages/inngest/package.json`, `packages/inngest/src/`, `.github/workflows/pr.yml`.

## SHOULD TEST

### EC-5: shell glob-quoting silently converts a real hit into a false "no matches"
- **Affected question:** Q3, Q5, Q6, Q7, Q8 (every grep-based Fase A)
- **Suggested halt-loop checkpoint:** Before marking any question BLOCKED for "Fase A exhausted", re-run the query with the `--include` pattern quoted (`--include="*.ts"`). This is not hypothetical — during plan preparation the unquoted form returned `no matches found` from zsh for `inngest-js` while the quoted form returned 65 hits. An unquoted retry is not a valid retry, and three of them would fabricate a BLOCKED verdict.

### EC-6: the clones are shallow, so any history-based method is unavailable
- **Affected question:** all
- **Suggested halt-loop checkpoint:** Assert that no method uses `git log`/`git blame` against `.claude/knowledge-base/references/` — `git -C nango rev-parse --is-shallow-repository` returns `true` (same for anthropic-sdk and inngest-js). If the loop drifts into a "when was this introduced?" sub-question, mark it BLOCKED with reason "shallow clone — history unavailable" rather than reporting a truncated history as fact.

### EC-7: Q3's headline finding is an absence claim, which one missed manifest falsifies
- **Affected question:** Q3
- **Suggested halt-loop checkpoint:** Q3 is expected to conclude that peers use `peerDependenciesMeta.optional` and not `optionalDependencies`. Before recording that, run the census over **every** `package.json` in `.claude/knowledge-base/references/` excluding `node_modules/`, and record the denominator (how many manifests were examined) alongside the numerator in the blueprint. A census that reports "0 users" without saying "out of N manifests scanned" is not evidence.

## DOCUMENT

### EC-8: tool semantics cannot be verified against the tools' own documentation
- **Accepted risk:** `publint.dev`, `pnpm.io` and `npmjs.com` are absent from `.claude/rules/discover-web-allowlist.txt`; only `github.com` and `raw.githubusercontent.com` are available. The blueprint can therefore state *that* five peer instances run `publint`/`attw` and *how* they invoke them, but its account of exactly which problem classes those tools detect is limited to the tools' GitHub READMEs. Per ADR D3 this is accepted rather than resolved by widening the allowlist mid-cycle; the consequence is that any claim of the form "publint would/would not have caught BND-1" must be labelled with its evidence grade instead of asserted.

### EC-9: "already broken for registry consumers" is stronger than the repo can prove
- **Accepted risk:** `ROADMAP-v9.md § M0` states that anyone installing `@usetheo/rag-mcp` from the registry dies with `ERR_MODULE_NOT_FOUND`. The defect in the artifact is real and verified (`packages/mcp/dist/tools.js:1`), but `.github/workflows/publish.yml` publishes a **Docker image only** — there is no npm-publish job in this repo, and all four packages sit at version `0.0.0-rc.0`. Whether a broken tarball is currently live on a public registry was not verified (it would require a network call outside the allowlist). The blueprint must carry BND-1 as **latent-at-publish, certain-on-publish** rather than repeating the roadmap's live-breakage phrasing. This weakens nothing about the fix's priority; it changes only what may honestly be claimed (Unbreakable Rule 3).

### EC-10: Q4 may legitimately find no peer instance of the pattern
- **Accepted risk:** Q4 asks how a published package expresses a value-import of a workspace sibling. It is possible that pg-boss's and composio's workspace children are mutually independent and that only nango exercises the pattern (via `.claude/knowledge-base/references/nango/scripts/publish.mjs`). If so, Q4 returns one instance plus a documented absence. That is a legitimate answer, not a failed question — an absence across three workspaces is itself evidence about how rare the mcp→core edge would be. The blueprint should record it as such rather than padding Q4 with unrelated hotspots.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 1 | 0 | 0 |
| Q2 | 1 | 1 | 0 | 0 |
| Q3 | 2 | 0 | 2 | 0 |
| Q4 | 2 | 0 | 1 | 1 |
| Q5 | 3 | 1 | 2 | 0 |
| Q6 | 2 | 0 | 2 | 0 |
| Q7 | 3 | 1 | 2 | 0 |
| Q8 | 2 | 0 | 2 | 0 |
| cross-cutting | 2 | 0 | 0 | 2 |

(EC-5 and EC-6 are counted against every question they touch; the MUST FIX / SHOULD TEST / DOCUMENT totals at the head of this report count each edge case once.)

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 4 MUST FIX items, all of them narrow (two Fase A query corrections, two In-Scope row extensions). None requires a new research question or a new reference project; the plan's structure, budget and coverage are sound.
