# Discovery Plan: Preventing regression of an argument-scoped security invariant (js-yaml schema)

> **Version 1.0** — Issue #128 reports `js-yaml@4.2.0` inside the vulnerable range of GHSA-52cp-r559-cp3m (HIGH, merge-key quadratic CPU, `>=4.0.0 <4.3.0`, patched 4.3.0). The advisory is **not exploitable today** because the single production call site passes `{ schema: JSON_SCHEMA }`, under which merge keys are never resolved. The vulnerability is therefore not the object of this discovery. The object is the *structural* defect the issue exposes: **the safety of this call depends entirely on one argument at one call site, and nothing in the codebase mechanically prevents that invariant from regressing.** This discovery investigates how mature codebases — the 18 peer projects cloned under `.claude/knowledge-base/references/` — prevent exactly this class of regression, so `/to-plan` can choose between three forks with evidence: (a) bump + safe-wrapper + lint ban, (b) bump + regression test only, (c) drop the YAML dependency entirely.

**Slug:** `issue-128-js-yaml-safe-schema`
**Owner:** paulohenriquevn
**Created:** 2026-07-25
**Revised:** 2026-07-25 → **v1.1**, absorbing the 2 MUST-FIX items from `.claude/knowledge-base/reviews/issue-128-js-yaml-safe-schema-edge-cases-2026-07-25.md` (EC-1 rewrites Q4's method; EC-2 changes the citation convention for `packages/**`). The 3 SHOULD-TEST items are added as halt-loop checkpoints; the 2 DOCUMENT items are recorded as D5 and D6.
**Time budget:** 4h total (per-project breakdown in ADR D1)

## Citation convention (v1.1 — absorbs EC-2)

A concurrent `/implement` run for milestone v9-M0 owns `packages/**` and `.github/**` for the duration of this discovery. The js-yaml declaration in `packages/core/package.json` was observed at line **162** (issue #128), **167** (session start) and **168** (mid-session) within one working day, and `pnpm-lock.yaml` was rewritten at 17:23 during the edge-case review.

Therefore, for any path under `packages/**` or `.github/**`, the anchor is the **symbol or key**, with any line number qualified as "as of `<sha>`":

- Correct: `packages/core/package.json → dependencies["js-yaml"]` (line 168 as of `ed5faac`)
- Forbidden: a bare `packages/core/package.json:168`

Line-exact `file:line` anchors remain the convention for the read-only `.claude/knowledge-base/references/` tree, which no agent is editing.

## Context

Issue #128 (`gh issue view 128 --repo usetheodev/theo-rag`) was raised by `/deps-audit` during the `cycle-plan` chain of milestone v9-M0, which returned `PASS_WITH_CAVEATS`. The finding is repo-wide, not plan-scoped, and was explicitly declared out of `ROADMAP-v9.md § M0` (published-package integrity) as its own small slice.

Verified facts on disk at the time of writing (re-measured for this plan, not copied from the advisory):

| Fact | Evidence |
|---|---|
| Declared runtime dep, exact pin (no caret) | `packages/core/package.json:167` → `"js-yaml": "4.2.0"` |
| Installed version matches the pin | `node_modules/js-yaml/package.json` → `"version": "4.2.0"` |
| Sole production import | `packages/core/src/domain/wiki/okf-frontmatter.ts:12` → `import { JSON_SCHEMA, load } from 'js-yaml';` |
| Sole `load()` call | `packages/core/src/domain/wiki/okf-frontmatter.ts:59` → `load(fmText, { schema: JSON_SCHEMA })` |
| Security intent is documented in prose only | `packages/core/src/domain/wiki/okf-frontmatter.ts:8` (a doc comment — not a mechanism) |
| Input is attacker-influenceable | `fmText` is OKF page frontmatter arriving via document ingest |
| No lint rule restricts the import | `eslint.config.ts` and `packages/api/eslint.config.ts` contain no `no-restricted-imports` / `no-restricted-syntax` |

**New evidence found while preparing this plan — the trigger that makes this discovery necessary rather than merely tidy.** A test that *appears* to pin the safety invariant already exists at `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36` (`'does NOT execute an unsafe YAML tag (js-yaml safe-load)'`, payload `!!js/function`). Direct execution against the installed js-yaml 4.2.0 shows that payload throws `YAMLException: unknown tag` under **all four** schemas — `FAILSAFE_SCHEMA`, `JSON_SCHEMA`, `CORE_SCHEMA` and `DEFAULT_SCHEMA` — because js-yaml v4 extracted the JS types into the separate `js-yaml-js-types` package. The existing test therefore **passes identically if someone deletes the `schema:` argument**. It is a vacuous guard that supplies false assurance. Measured in the same run: the merge-key chain resolves only under `DEFAULT_SCHEMA` (`{"b":{"k":1}}`) and stays literal under `JSON_SCHEMA` and `CORE_SCHEMA` (`{"b":{"<<":{"k":1}}}`). The discriminating oracle for a real regression test is the **merge key**, not the JS tag.

This matches the failure mode `.claude/rules/testing.md § 6` names directly ("tests asserting on internal structure"/happy-path-only) and the fail-fast discipline of `.claude/rules/error-handling.md § 1`: the parser currently fails closed on malformed input, but nothing fails at all when the *safety configuration itself* silently changes.

## Objective

Produce a blueprint that lets `/to-plan` decide, with peer evidence rather than taste, **which mechanism theo-rag should adopt to make the js-yaml schema invariant unbreakable** — and whether the js-yaml dependency should exist at all for the OKF frontmatter grammar.

Measurable success criteria for the blueprint:

- [ ] All research questions in this plan answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project (which YAML lib, which schema, which guardrail, which test)
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] An explicit recommendation on the three-way fork (wrapper+lint / test-only / drop-the-dep), each with the peer evidence backing it
- [ ] A parsimony-ladder verdict (`.claude/rules/parsimony-ladder.md` rungs 1–4) on whether js-yaml is the right dependency for this grammar
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/anythingllm/` | `server/`, `collector/`, `frontend/`, `eslint.config.js`, `server/eslint.config.mjs`, `collector/eslint.config.mjs` | Closest analog: a JS/TS RAG product that ingests untrusted user documents. Three separate ESLint configs → best chance of finding a real import-ban in a JS codebase. |
| `.claude/knowledge-base/references/mcp-typescript-sdk/` | `src/`, `eslint.config.mjs`, `package.json` | Published TS SDK with a security-sensitive protocol surface; peer for the "published package must not expose an unsafe API" posture. |
| `.claude/knowledge-base/references/stripe-node/` | `src/`, `.eslintrc.js`, `test/.eslintrc.js`, `package.json` | Highest-assurance JS peer in the set (payments). Best candidate for a restricted-import or per-directory override pattern. |
| `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/anthropic-sdk/`, `.claude/knowledge-base/references/bullmq/`, `.claude/knowledge-base/references/pg-boss/`, `.claude/knowledge-base/references/inngest-js/`, `.claude/knowledge-base/references/composio/`, `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/superglue/` | `package.json`, `eslint.config.*` / `.eslintrc.*`, any YAML call sites | Breadth sample for the dependency + lint-config corners. Cheap to scan, establishes the base rate for "does anyone actually ship an import ban". |
| `.claude/knowledge-base/references/graphrag/` | `pyproject.toml`, source tree | Python peer with a ruff config → the strongest chance of finding a **mechanical** ban (`S506` / bandit `B506` `yaml.load`), which is the Python analogue of this exact problem. |
| `.claude/knowledge-base/references/lightrag/`, `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/cocoindex/`, `.claude/knowledge-base/references/r2r/py/` | `pyproject.toml`, source tree | Additional ruff/bandit-configured Python peers (all four confirmed to mention ruff or bandit in their pyproject). Establishes whether the safe-load ban is idiomatic or rare. |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/hipporag/`, `.claude/knowledge-base/references/langgraph/` | Neither declares a root `pyproject.toml` (verified absent). Excluded from the Python lint-config corner to avoid guessing at their build config. |
| `.claude/knowledge-base/references/*/node_modules/`, `*/dist/`, `*/build/`, `*/.venv/` | Build artifacts and vendored trees — not the peers' authored decisions. |
| `.claude/knowledge-base/references/*/docs/`, `*/README*.md` as a *primary* source for guardrail claims | Marketing/docs prose is not a mechanism. A README claiming "we parse YAML safely" does not answer Q4–Q6; only a config file or a test does. Readable as corroboration, never as the sole citation. |
| YAML **serialization** (`dump`) anywhere | The advisory and the invariant are about parsing untrusted input. `packages/core/src/domain/wiki/okf-producer.ts` writes its `---` fences by hand (lines 83/87) and calls no YAML library, so the write path is already out of the blast radius. |
| The GHSA advisory text itself as a severity source | Severity was established by direct execution against the installed 4.2.0 (see Context). Re-reading the advisory adds nothing. |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source. |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** Python peers (graphrag, lightrag, llama-index, cocoindex, r2r): 1.5h combined — they are the highest-yield target because ruff/bandit ship a *named rule* for this exact hazard. JS/TS peers (anythingllm, stripe-node, mcp-typescript-sdk + the 8-project breadth sample): 1.5h combined. theo-rag's own tree (call-site + test + contract-test precedents): 0.5h. Synthesis + ADR drafting: 0.5h.

**Rationale:** The crux question (Q4–Q6, the Tools corner) is "does a *mechanical* ban exist and what does it cost to maintain". Python's ecosystem has a first-class answer (`ruff` rule `S506`, bandit `B506`) that JS's does not, so the Python peers are budgeted first even though theo-rag is a TS project — a confirmed Python idiom is direct evidence that the pattern is sound, and the ESLint translation (`no-restricted-imports`) is mechanical. **Alternatives considered:** (i) JS-only investigation — rejected, it would likely return "nobody does this" and mistake a language-ecosystem gap for a design verdict; (ii) equal split across all 18 — rejected, 12 of them are breadth-sample only and a `grep` over `package.json` + eslint config exhausts their value in minutes; (iii) single deep dive on anythingllm — rejected, one peer cannot establish a base rate.

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next. Do NOT pad with unrelated hotspots from a different question's scope. **A negative result is a first-class answer here:** "zero of 12 JS peers ship an import ban" is a finding, not a blocked question, and MUST be recorded as `done` with the enumerated evidence of absence (the configs read, and what they did contain).

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue with the next project. If every remaining project is in the same state (every question either `done` or honestly `blocked`), emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest blocked-questions report. Never emit `BLUEPRINT_COMPLETE` from a state with blocked questions.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Unbreakable Rule 3).

**Consequences:** The blueprint will be strong on the mechanism question and deliberately shallow on peer *architecture*. If the Python peers turn out to ban `yaml.load` universally while JS peers do nothing, the blueprint must say so plainly rather than manufacturing a JS precedent.

### D2 — Investigation depth: config files read end-to-end, source trees sampled by grep

**Decision:** Every lint/build config in scope (`eslint.config.*`, `.eslintrc*`, `pyproject.toml`) is read **end-to-end**. Peer *source* trees are searched by pattern only (Fase A), with Fase B `Read` restricted to the matched hotspots ±30 lines.

**Rationale:** A guardrail lives in a config file, and a guardrail that is *absent* can only be proven by reading the whole config — a grep for `no-restricted-imports` that returns nothing is indistinguishable from a grep run against the wrong file. Conversely, peer source trees are large (llama-index alone is enormous) and reading them end-to-end would exhaust the entire budget to answer a question that a pattern match answers precisely. **Alternatives considered:** (i) grep-only everywhere — rejected, it cannot support a credible claim of absence, which is the most likely outcome for the JS peers; (ii) read-everything — rejected, violates the time budget and `.claude/rules/parsimony-ladder.md` rung 1 (do not do work that does not need to exist).

**Consequences:** Claims of the form "project X has no import ban" will be backed by the full config content; claims of the form "project X calls `yaml.safe_load` in N places" will be backed by pattern matches with line-exact citations, and will not assert anything about places the pattern could not reach (e.g., dynamic imports).

### D3 — The regression-test oracle is the merge key, not the JS tag

**Decision:** Any regression test this discovery recommends MUST use a **merge-key chain** as its payload. Tests using `!!js/function`, `!!python/object` or similar tag payloads are explicitly rejected as schema oracles for js-yaml v4.

**Rationale:** Measured against the installed js-yaml 4.2.0, `!!js/function` throws under all four schemas, so a test asserting it is rejected proves nothing about which schema is in force — it is precisely the vacuous guard that already exists at `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36`. The merge key is the only observed behavior that *differs* between the safe set (`FAILSAFE`/`JSON`/`CORE`) and the unsafe one (`DEFAULT`). **Alternatives considered:** (i) asserting on the imported symbol identity (`expect(schemaUsed).toBe(JSON_SCHEMA)`) — plausible, but tests implementation rather than behavior, which `.claude/rules/testing.md § 6` names as an anti-pattern; to be evaluated against peer practice in Q8, not pre-judged here. (ii) Keeping the `!!js/function` test — rejected as a *schema* oracle, though it may be retained as a general "unknown tags are rejected" regression.

**Consequences:** This constrains the recommendation, not the investigation: the blueprint still reports honestly what oracle each peer chose, even where a peer picked one this ADR would reject for theo-rag.

### D4 — Deferral: no web research; peers-on-disk only

**Decision:** This discovery consults only the 18 repositories already cloned under `.claude/knowledge-base/references/` plus theo-rag's own tree. No `WebFetch`/`WebSearch` against ESLint docs, the GHSA advisory, or blog posts about safe YAML parsing.

**Rationale:** `.claude/rules/cycle-discover.md § Anti-patterns` requires ≥2 independent references, which the on-disk set satisfies many times over, and the crux question ("what do real projects *actually ship*") is answered by reading shipped configs, not by reading documentation about what is possible. **Alternatives considered:** consulting `rules/discover-web-allowlist.txt` domains for ESLint rule semantics — rejected as unnecessary; the rule's behavior can be verified directly by running ESLint locally if the plan phase needs it, which is stronger evidence than documentation.

**Consequences:** If zero peers ship an import ban, the blueprint cannot cite an external authority saying the pattern is nonetheless recommended. It will have to reason from the measured facts and say so explicitly — a documented limitation rather than a hidden one.

### D5 — The 4.3.0 drop-in verdict is deferred to implement-time, not claimed here (v1.1, absorbs EC-1)

**Decision:** This discovery does NOT state whether `js-yaml@4.3.0` is a behavior-compatible drop-in. It produces the **baseline oracle** (Q4) against which the bump is verified when it is actually made.

**Rationale:** The verdict is not verifiable from this machine under the constraints that apply. Measured: the package ships no `CHANGELOG.md` (contents of `node_modules/.pnpm/js-yaml@4.2.0/node_modules/js-yaml/` are `bin, dist, index.js, lib, LICENSE, node_modules, package.json, README.md`), and `node_modules/.pnpm/js-yaml@4.3.0` does not exist, so 4.3.0 cannot be loaded offline. Fetching it requires an install that rewrites `pnpm-lock.yaml` and `packages/core/package.json` — files owned by the concurrent v9-M0 `/implement` run. **Alternatives considered:** (i) install 4.3.0 anyway — rejected, it corrupts another agent's working tree; (ii) assert "patch bump within a major, should be fine" from the advisory's wording — rejected outright as exactly the unsourced claim Unbreakable Rule 3 and the plan's own Q4 checkpoint forbid; (iii) defer the whole of Q4 — rejected, because the baseline oracle is both valuable and fully verifiable offline, and is the thing the bump's RED test actually needs.

**Consequences:** `/to-plan` inherits a named implementation task ("diff OKF parse output across 4.2.0→4.3.0 under `JSON_SCHEMA`, using the Q4 baseline table") rather than a discovery-time guarantee. The blueprint must not use the word "safe" about 4.3.0 unqualified.

### D6 — Q9 delivers a parsimony verdict, never a parser (v1.1, absorbs EC-6)

**Decision:** Q9 outputs a rung-by-rung verdict with the honest cost of each alternative stated. It does NOT output a design, a grammar, or code for a replacement frontmatter parser.

**Rationale:** Hand-rolling a parser for a format with a published spec is the named anti-pattern in `.claude/rules/parsimony-ladder.md § Anti-patterns` and Unbreakable Rule 9. A discovery that drifts into parser design has both overrun its scope and pre-committed the implementation. **Alternatives considered:** allowing a sketch "to make the cost concrete" — rejected; the cost is made concrete by naming which constructs attacker-authored input can contain, which requires no code.

**Consequences:** If the blueprint contains parser code, Q9 overran and the reviewer should reject it.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — pattern map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | Do any peers ship a test whose oracle is the **parser safety configuration itself** (a payload that behaves differently under safe vs unsafe mode), as opposed to a test that merely parses valid input? | tests | `.claude/knowledge-base/references/graphrag/`, `.claude/knowledge-base/references/lightrag/`, `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/r2r/py/`, `.claude/knowledge-base/references/anythingllm/` | Grep test trees for `!!python/`, `!!js/`, `<<:`, `safe_load`, `unsafe`, `yaml.load`, `merge` (text-shape — Fase A is grep, not ast-grep) | Read each matched test end-to-end; classify the oracle: schema-discriminating / tag-rejection / none | Table: project → test file:line → payload used → does it discriminate safe-vs-unsafe? (yes/no, with the reason) |
| Q2 | What is theo-rag's own established pattern for pinning a decision that no compiler can enforce, and is `tests/contract/` the idiomatic home for a schema-invariant guard? | tests | theo-rag tree (`packages/*/tests/contract/`), esp. `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` | Glob `packages/*/tests/contract/*.contract.test.ts` (20+ files confirmed present) | Read `dependency-integrity.contract.test.ts` end-to-end + sample 3 others; extract the shared shape (what they assert, how they read the artifact, how they avoid vacuous passes) | Prose description of the house pattern + a verdict on whether a js-yaml guard belongs in `packages/core/tests/contract/` or beside the unit test |
| Q3 | Which YAML library, at which version range, do the JS/TS peers declare — and does any of them pin exactly (no caret) the way `packages/core/package.json:167` does? | deps | `package.json` of anythingllm, mcp-typescript-sdk, stripe-node, openai-node, anthropic-sdk, bullmq, pg-boss, inngest-js, composio, nango, superglue | Grep all 11 `package.json` for `js-yaml`, `"yaml"`, `gray-matter`, `front-matter` (text-shape) | Read each hit's surrounding dependency block to classify: runtime vs dev, exact pin vs range | Table: project → package → version spec → runtime/dev. Plus the base rate for exact-pinning. |
| Q4 | **(v1.1 — rescoped per EC-1)** What is the exact behavioral baseline the OKF parser depends on under `JSON_SCHEMA` on 4.2.0, such that a 4.3.0 bump can be verified against it at implement-time? | deps | theo-rag tree + the js-yaml 4.2.0 copy on disk at `node_modules/.pnpm/js-yaml@4.2.0/node_modules/js-yaml/` | Enumerate every YAML construct the OKF parser consumes, from the `OkfFrontmatter` interface + the test corpus in `okf-frontmatter.test.ts` + the emission shape of `okf-producer.ts` | Execute each construct against the on-disk 4.2.0 under all four schemas and record the observed output as the baseline oracle | A baseline table (construct → `JSON_SCHEMA` output → `DEFAULT_SCHEMA` output) that the bump's RED test asserts against. **Explicitly NOT a drop-in verdict** — see D5. |
| Q5 | **(crux)** Does any Python peer *mechanically* ban the unsafe parser call via lint — ruff `S` rules (`S506`), bandit `B506`, flake8 — and if so, is the ban global or scoped? | tools | `.claude/knowledge-base/references/graphrag/pyproject.toml`, `lightrag/pyproject.toml`, `llama-index/pyproject.toml`, `cocoindex/pyproject.toml`, `r2r/py/pyproject.toml` (all five confirmed to mention ruff or bandit) | Read each `pyproject.toml` end-to-end per D2; locate `[tool.ruff.lint] select`/`ignore`/`per-file-ignores`, `[tool.bandit]`, `[tool.flake8]` | For every project whose config selects `S`, grep the source for `yaml.load(` / `Loader=` to see whether the rule is actually binding or universally ignored | Table: project → tool → rule selected? → scoped how → any `# nosec` escapes found |
| Q6 | **(crux)** Does any JS/TS peer ship `no-restricted-imports` / `no-restricted-syntax` / `no-restricted-modules`, for **any** module — and if so, what is the escape-hatch mechanism for the one file legitimately allowed to import it? | tools | `anythingllm/eslint.config.js` + `anythingllm/server/eslint.config.mjs` + `anythingllm/collector/eslint.config.mjs` + `anythingllm/frontend/eslint.config.js`, `stripe-node/.eslintrc.js` + `stripe-node/test/.eslintrc.js`, `mcp-typescript-sdk/eslint.config.mjs`, `openai-node/eslint.config.mjs`, `anthropic-sdk/eslint.config.mjs`, `bullmq/eslint.config.mjs`, `pg-boss/eslint.config.js`, `composio/eslint.config.mjs` (all 12 paths confirmed to exist) | Read all 12 configs end-to-end per D2 | For every hit, extract the exact rule config text and the `overrides`/`files` scoping that exempts the wrapper file | Table: project → rule present? → target modules → exemption mechanism (`overrides` block / `eslint-disable` comment / none). Negative results enumerated explicitly. |
| Q7 | What does the ecosystem do about an advisory that is **true at the dependency but false at the call site** — is suppression-with-sunset used, or is the version bump always taken? | tools | All peers: `.github/dependabot.yml`, `renovate.json*`, `.nsprc`, `audit-ci.json`, `.snyk`, `.trivyignore`, `**/security*.yml` workflows | Glob those filenames across all 18 reference roots; also grep workflows for `audit`, `osv`, `snyk`, `--audit-level` | Read each hit; classify: auto-bump policy / suppression file with entries / no policy | Table: project → mechanism → does it allow suppression? Plus a verdict on whether `.claude/rules/deps-audit-allowlist.txt` (sunset-based) is the right instrument for #128 or whether the bump is strictly cheaper |
| Q8 | Is there a **safe-facade** technique in the peer set — a single module that wraps a default-unsafe API so the unsafe mode is unreachable by construction (parameter not exposed) rather than merely discouraged? | techniques | `.claude/knowledge-base/references/anythingllm/`, `mcp-typescript-sdk/src/`, `stripe-node/src/`, `graphrag/`, `r2r/py/` | Fase A: locate every YAML call site per project (grep `yaml.safe_load`, `yaml.load`, `js-yaml`, `from 'yaml'`); then test the wrapper hypothesis — does exactly ONE file import the raw lib while others import a local helper? | Read the candidate wrapper module end-to-end; determine whether the unsafe mode is *unreachable* (no schema/Loader parameter in the facade signature) or merely *defaulted* | Verdict per project: no wrapper / defaulted wrapper / unreachable-by-construction wrapper, with the facade signature quoted |
| Q9 | Does the actual OKF frontmatter grammar justify a YAML dependency at all, per `.claude/rules/parsimony-ladder.md` rungs 1–4 — and is there an already-installed runtime dependency that covers it? | techniques | theo-rag tree: `packages/core/src/domain/wiki/okf-frontmatter.ts`, `okf-frontmatter.test.ts`, `okf-producer.ts`; peers' frontmatter handling | Enumerate every YAML construct the OKF parser actually consumes (from the typed `OkfFrontmatter` interface + the test corpus + `okf-producer.ts` emission shape); enumerate runtime deps already declared in `packages/core/package.json` | Read the producer's emission path to see which subset theo-rag itself *writes*; check whether any peer hand-parses frontmatter instead of depending on a YAML lib | Verdict against each rung: (1) needed at all? (2) stdlib? (3) native platform? (4) already-installed dep? — with the honest cost of a hand-rolled subset parser on attacker-authored input |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered |
| Dependencies | Q3, Q4 | Covered |
| Tools | Q5, Q6, Q7 | Covered |
| Techniques | Q8, Q9 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question budget: 9 total (within the 5–10 band); max 3 in any one corner (Tools); min 1 in every corner. No corner is ADR-deferred.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `.claude/knowledge-base/references/{project}/{path}` declared in that question's Fase A exists | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results: if the question is an *existence* question (Q5, Q6, Q7), record `done` with an enumerated negative result citing every config actually read; otherwise mark BLOCKED with reason "Fase A exhausted" |
| After answering Qx | The blueprint section under Qx has at least one citation to a real path | Re-iterate Qx (1 retry max) |
| Q4 specifically | Every row of the baseline table was produced by an executed parse against the on-disk 4.2.0, and no claim is made about 4.3.0 (per D5) | Refuse to close Q4 on an unsourced "should be fine" |
| Q5/Q6 specifically | Any claim that a project "has no ban" is backed by the full config content, not a bare grep miss (per D2) | Re-read the config end-to-end before recording the negative |
| Q5/Q6 — inherited presets (v1.1, EC-3) | If a config `extends`/spreads a preset not vendored in-repo (`tseslint.configs.*`, `airbnb`, ruff `extend =`), the verdict is recorded as **"not visible in-repo — inherited preset not vendored"** | Never record a bare "absent" for a config whose rule set is not fully local |
| Q1/Q8 — judgment calls (v1.1, EC-4) | Q1 verdicts state the payload AND which schemas it distinguishes; Q8 verdicts quote the facade signature, and classify `unreachable-by-construction` only when no schema/Loader parameter is exposed (`defaulted` otherwise) | Reject the verdict as unfalsifiable; re-answer with the quote |
| Q7 — peer set (v1.1, EC-5) | The surveyed denominator is the 16 in-scope projects; any `langgraph`/`hipporag` hit is reported as out-of-scope-but-noted | Recompute the base rate with the correct denominator |
| Mid-loop sanity | Total citations to `.claude/knowledge-base/references/` ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project time budget per D1 not exhausted | When exhausted, mark remaining Qx for that project BLOCKED with reason "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated sections AND the three-way fork has an explicit recommendation | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path or a real theo-rag path
- [ ] At least one ADR section in the blueprint synthesizes decisions taken
- [ ] The three-way fork (bump+wrapper+lint / bump+test-only / drop-the-dep) receives an explicit recommendation with peer evidence
- [ ] The parsimony-ladder verdict on the js-yaml dependency is stated against rungs 1–4 individually
- [ ] Negative results (e.g. "no JS peer ships an import ban") are stated as enumerated findings, never as silence
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/issue-128-js-yaml-safe-schema-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one project rule: D1/D2 cite `.claude/rules/parsimony-ladder.md`; D3 cites `.claude/rules/testing.md § 6`; D4 cites `.claude/rules/cycle-discover.md § Anti-patterns`; the Context section cites `.claude/rules/error-handling.md § 1` and `.claude/rules/deps-audit-golden-rule.md` via `.claude/rules/deps-audit-allowlist.txt`
- [ ] **Write-boundary constraint honored:** this discovery writes ONLY under `.claude/knowledge-base/`. A concurrent `/implement` run for v9-M0 owns `packages/**` and `.github/**`; no file there is modified by any phase of this cycle.
