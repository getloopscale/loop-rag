# Discover Edge Case Review — issue-128-js-yaml-safe-schema

Date: 2026-07-25
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/issue-128-js-yaml-safe-schema-plan.md`
Research questions analyzed: 9
Edge cases found: 7 (MUST FIX: 2, SHOULD TEST: 3, DOCUMENT: 2)

Every edge case below was confirmed by direct execution against the tree, not inferred from reading the plan.

## MUST FIX

### EC-1: Q4's verification method is unexecutable offline AND would violate the write-boundary constraint
- **Affected question:** Q4 (is `js-yaml@4.3.0` a safe drop-in?)
- **Family:** Method
- **Scenario:** Q4 declares two methods: read the js-yaml `CHANGELOG.md`, and "run the OKF test corpus against both versions and diff the parsed output". Both fail on this machine. (a) The package on disk is at `node_modules/.pnpm/js-yaml@4.2.0/node_modules/js-yaml/` — the root `node_modules/js-yaml` does not exist (pnpm layout) and the package contents are `bin, dist, index.js, lib, LICENSE, node_modules, package.json, README.md`: **there is no CHANGELOG.md**. (b) `node_modules/.pnpm/js-yaml@4.3.0` does not exist, so 4.3.0 cannot be loaded offline. Obtaining it means an install, which rewrites `pnpm-lock.yaml` and `packages/core/package.json` — both owned right now by the concurrent v9-M0 `/implement` run (`pnpm-lock.yaml` mtime 17:23 today).
- **Impact:** `/discover-execute` either fabricates a "should be fine" drop-in verdict with no source — exactly the failure the plan's own Q4 checkpoint forbids — or it performs an install and corrupts a concurrent agent's working tree.
- **Suggested fix:** Rewrite Q4 to what is verifiable offline — enumerate the YAML constructs the OKF parser actually depends on and record the measured `JSON_SCHEMA` behavior on 4.2.0 as the **baseline oracle** — and demote the 4.2.0→4.3.0 output diff to a named `/to-plan` implementation task (run under the bump's own RED test), explicitly out of this discovery's deliverable.

### EC-2: line-exact citations into `packages/**` will be stale before the blueprint is read
- **Affected question:** All questions citing theo-rag paths (Q2, Q4, Q9) and the plan's own Context table
- **Family:** Citation
- **Scenario:** A concurrent `/implement` run for v9-M0 is editing `packages/`. The js-yaml declaration in `packages/core/package.json` was reported at line **162** in issue #128, read at line **167** at the start of this session, and sits at line **168** now — three values within one working day. `pnpm-lock.yaml` was modified at 17:23 during this review.
- **Impact:** Every `file:line` anchor into `packages/**` decays silently. A blueprint that says `packages/core/package.json:167` sends the `/to-plan` reader to the wrong line, and the drift is invisible — it reads as a fabricated citation even though it was accurate when written.
- **Suggested fix:** For any path under `packages/**`, cite the **symbol or key** as the anchor (`packages/core/package.json → dependencies["js-yaml"]`) with the line number marked as "as of `<short-sha>`"; reserve bare `file:line` for the read-only `.claude/knowledge-base/references/` tree, which no agent is editing.

## SHOULD TEST

### EC-3: a lint rule inherited from a shared preset is invisible to a file read, so "absent" can be wrong
- **Affected question:** Q5, Q6 (the two crux questions)
- **Suggested halt-loop checkpoint:** Before recording any "project X ships no import ban", check whether the config `extends` / spreads a preset it does not define in-repo (e.g. `tseslint.configs.recommendedTypeChecked`, `airbnb`, an org-internal shareable config, or a ruff `extend = "..."`). If it does, record the verdict as **"not visible in-repo — inherited preset not vendored"** rather than "absent". A bare absence claim is only permitted when the config defines its full rule set locally. (This applies to theo-rag's own `eslint.config.ts` too, which spreads `tseslint.configs.recommendedTypeChecked` and `.stylistic`.)

### EC-4: Q1 and Q8 require judgment, and an unqualified verdict is unfalsifiable
- **Affected question:** Q1 ("does this test discriminate safe vs unsafe?"), Q8 ("is this a wrapper?")
- **Suggested halt-loop checkpoint:** No verdict on Q1 closes without stating the **payload** and which schemas it distinguishes; no verdict on Q8 closes without **quoting the facade signature**. A wrapper is classified `unreachable-by-construction` only when the signature exposes no schema/Loader parameter — "it defaults to safe" is a different class and must be labelled `defaulted`, not conflated.

### EC-5: Q7's peer set contradicts the plan's own Out-of-Scope table
- **Affected question:** Q7
- **Suggested halt-loop checkpoint:** Q7 says "All peers", but the Out-of-Scope table excludes `hipporag` and `langgraph`. A glob run during this review found 8 dependabot/renovate files across the reference set, and `.claude/knowledge-base/references/langgraph/.github/dependabot.yml` is one of them. Before closing Q7, assert the surveyed set is the **16 in-scope projects**; any `langgraph`/`hipporag` hit is reported as out-of-scope-but-noted, never folded silently into the base-rate denominator.

## DOCUMENT

### EC-6: Q9 invites scope creep into designing a replacement parser
- **Accepted risk:** The "drop the dependency" fork naturally pulls toward sketching a hand-rolled frontmatter parser. That is implementation design, not discovery, and hand-rolling a parser for a spec'd format is the named anti-pattern in `.claude/rules/parsimony-ladder.md § Anti-patterns` and Unbreakable Rule 9. Q9's deliverable is a **rung-by-rung verdict with the honest cost stated**, not a parser. Accepted because the guardrail is cheap to hold: if the blueprint contains parser code, the question overran.

### EC-7: a frontmatter helper can re-introduce the unsafe schema behind an innocent-looking API
- **Accepted risk:** If a peer is found using a frontmatter convenience library (`gray-matter`, `front-matter`) rather than a YAML library directly, its safety posture is set by that library's internal defaults, not by the peer's visible code — and it may well be the permissive one. This is an interpretation rule rather than a defect in the plan: any such finding is recorded as "posture delegated to `<lib>`, not verified" instead of being scored as a safe or unsafe call site. Accepted because verifying a third library's internals is outside the time budget of D1 and outside the question actually being asked.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 | 0 |
| Q2 | 1 | 1 (EC-2) | 0 | 0 |
| Q3 | 1 | 0 | 0 | 1 |
| Q4 | 2 | 2 (EC-1, EC-2) | 0 | 0 |
| Q5 | 1 | 0 | 1 | 0 |
| Q6 | 1 | 0 | 1 | 0 |
| Q7 | 1 | 0 | 1 | 0 |
| Q8 | 1 | 0 | 1 | 0 |
| Q9 | 2 | 1 (EC-2) | 0 | 1 |

(EC-2 is cross-cutting; counted against each question that cites a `packages/**` path.)

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 2 MUST FIX items. EC-1 makes Q4 unexecutable as written and, if executed literally, would violate the concurrent-write boundary; EC-2 makes every theo-rag citation decay silently. Both are absorbed into plan v1.1 before `/discover-execute` runs.
