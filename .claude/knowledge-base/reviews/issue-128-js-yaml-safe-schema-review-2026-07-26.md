# Review — `issue-128-js-yaml-safe-schema`

- **Cycle:** `cycle-review` (Phase R)
- **Date:** 2026-07-26
- **Branch:** `develop`
- **Scope:** exactly 6 commits — `0d930295`, `ba0a8933`, `4c5ad6e4`, `7e10d8c1`, `f809e0b6`, `9f744a5f`
- **Work type:** AD-HOC (issue #128) — no `milestone_id`; `cycle-release` will skip the ROADMAP checkbox flip with a WARN. Correct.
- **Verdict:** **`READY_TO_MERGE`** — 0 BLOCKER, 0 HIGH, 6 MEDIUM, 6 LOW, 3 INFO.

> Both HIGH findings raised by the specialist reviewers were **empirically falsified** during
> consolidation and downgraded. Details in § Downgraded findings. This is the reason review
> findings are re-verified rather than aggregated on trust.

---

## Severity matrix

| Severity | Count | IDs |
|---|---|---|
| BLOCKER | 0 | — |
| HIGH | 0 | — |
| MEDIUM | 6 | M-1 … M-6 |
| LOW | 6 | L-1 … L-6 |
| INFO | 3 | I-1 … I-3 |

Per `.claude/rules/cycle-review.md § Verdicts`: `READY_TO_MERGE` requires no BLOCKER and ≤ 2 HIGH
with documented mitigation. Both conditions hold.

---

## Hard gates (all 5 — PASS)

| Gate | Result | Evidence |
|---|---|---|
| Failing tests on branch | **PASS** | `pnpm -r test` exit 0 — core 1049, api 1420+3 todo, sdk 72, mcp 77. `pnpm -r typecheck` exit 0. `pnpm -r lint` exit 0. |
| New secrets committed | **PASS** | `git diff 0d930295^..9f744a5f` grepped for key/secret/token/PEM patterns — only a CHANGELOG prose mention of `refresh_token`. No `.env` / `credentials*` / `*.pem` / `*.key` in the diff. |
| Direct commit to `main` | **PASS** | `git branch -a --contains 9f744a5f` → `develop`, `origin/develop` only. |
| `Co-Authored-By` trailer | **PASS** | `git log -1 --format=%(trailers)` over all 6 commits → empty for every one. |
| `CHANGELOG.md` updated | **PASS** | `[Unreleased]` gains `§ Security` (GHSA-52cp-r559-cp3m), `§ Changed`, `§ Fixed`, 3× `§ Added` — one consumer-facing entry per task. |

---

## The mutation matrix — independently reproduced

Every mutation below was applied to the **final tree**, measured, and reverted. Tree verified
pristine afterwards (`git diff --stat HEAD -- packages/ eslint*.ts CHANGELOG.md` empty).

| # | Mutation | Lint | Contract test | Other | Real output |
|---|---|---|---|---|---|
| 1 | raw importer in `packages/core/src/` | **RED** | **RED** | — | lint: `error 'js-yaml' import is restricted … no-restricted-imports` · test: `expected [ …(2) ] to deeply equal [ Array(1) ]` naming `scratch-mut1.ts` |
| 2 | raw importer in `packages/core/tests/` | **RED** | **RED** | — | lint (via `eslint.tests.config.ts`): `… Tests are NOT exempt: a test-directory carve-out is precisely how this class of guardrail fails` |
| 3 | raw importer in `packages/api/dogfood/` | **blind (exit 0)** | **RED** | — | `pnpm -r lint` exit **0** — genuinely blind · test RED naming `packages/api/dogfood/scratch-mut3.ts` |
| 4 | bare `import 'js-yaml';` (no `from`) | **RED** | **RED** | — | Both catch it. The implementer's self-found regex hole is confirmed closed. |
| 5 | delete `{ schema: JSON_SCHEMA }` from facade | n/a | n/a | **5 tests RED** | `expected 'Merged Title' to be undefined` · `expected 'undefined' to be 'string'` · oracle `date-like-timestamp` diverged · 2 facade tests RED |
| 6 | truncate oracle snapshot to 2 entries | n/a | n/a | **RED** | `expected [...] to have a length of 12 but got 2` |

**Claim 3 confirmed exactly as reported:** lint is genuinely blind to `packages/api/dogfood/`
(`pnpm -r lint` exit 0) and the contract test is the *only* mechanism covering it. This is
EC-3 absorbed *beyond* what the plan itself predicted — the plan's EC-3 said dogfood evades
**both** mechanisms; the implementer added `dogfood` to `SCANNED_DIRS`, closing it.

**Mutations 5 + 6 complete the plan's `## Final Phase` four-step matrix on the final tree**
(see M-3 resolution below).

### Additional evasions probed (NOT tested by the implementer)

| Shape | Lint | Contract test | Typecheck | Runtime | Net |
|---|---|---|---|---|---|
| `import y from 'js-yaml/dist/js-yaml.mjs'` (subpath) | MISS | MISS | **TS2307** | **ERR_PACKAGE_PATH_NOT_EXPORTED** | cannot ship → **L-2** |
| `await import('js-yaml')` (dynamic) | MISS | **CATCH** | — | — | closed by ADR D6 defense-in-depth |
| `createRequire(...)('js-yaml')` via alias | MISS | MISS | **passes** | **works** | **exploitable → M-1** |
| `import"js-yaml"` (no whitespace) | MISS | MISS | passes | works | **L-1** |
| `'https://…'` + import on one line | MISS | MISS | passes | works | **M-3** |

M-1 proved exploitable end-to-end:

```
DEFAULT-schema merge spliced -> {"base":{"title":"PWNED"},"title":"PWNED"}
date coercion -> object
```

---

## Verdicts on the 4 self-reported items

### 1. Wiring not independently re-verified (`wiring_triad` SKIPped) — **ACCEPTED, re-verified by hand**

`run_validation.py` re-run: exit **0**, 11 checks — 4 PASS, 0 FAIL, 4 SKIP, 2 WARN, 1 N/A. The
SKIPs are real (no `.progress-{slug}.json`, because the halt-loop was not used).

Independently re-derived pillar (a) for the slice's **only** production symbol:

```
parseYamlSafely            safe-yaml.ts:26
  ← okf-frontmatter.ts:62                                (production call)
    ← exported via domain/pipeline/index.ts:90           (looprag/pipeline barrel)
      ← packages/api/src/server/handlers/documents-write.ts:352
      ← packages/api/src/server/handlers/documents.ts:144
      ← packages/api/src/server/handlers/documents.ts:244
```

Exactly the three API handler call sites the plan's Baseline Context claims. Pillar (b):
`test:integration` green — 239 passed / 33 files. Pillar (c): the plan declares
`(none — …)` with per-task written justification; documented waiver, accepted.

All four new test files confirmed **collected** (`vitest list --filesOnly` → 146 files, incl.
`yaml-import-boundary.contract.test.ts`, `okf-parse-oracle.test.ts`, `safe-yaml.test.ts`).
Facade confirmed exported from **no** barrel and carrying **no** public subpath in
`packages/core/package.json` `exports`.

### 2. `code_quality: PASS` was vacuous — **RESOLVED; re-run gives a real verdict**

```json
{ "verdict": "PASS_WITH_CAVEATS", "score_cap": 89,
  "languages_audited": ["typescript"],
  "severity_counts": { "HARD": 0, "SOFT_CAP": 0, "SOFT_FLOOR": 324, "INFO": 0 } }
```

Real verdict for this slice: **`PASS_WITH_CAVEATS` (89)**, HARD **0**. Does not block `/review`.
The 324 SOFT_FLOOR findings are repo-wide `symbol_fab_unverifiable_typescript` (D2 TS
member-access introspection is a documented v0.2 deferral) — **zero** touch any file in this
slice. See I-1 for a tool inconsistency observed while running it.

### 3. `pnpm why js-yaml` deviation — **REJECTED. The disclosure is factually wrong; the AC was MET.**

The implementer disclosed the AC as FALSE repo-wide. **Measured, it is TRUE.**

| Evidence | Result |
|---|---|
| `grep 'js-yaml@' pnpm-lock.yaml` | **only** `js-yaml@4.3.0` (lines 2325, 5714). Zero 4.2.0 entries. |
| `@eslint/eslintrc@3.3.5` symlink | `js-yaml -> ../../js-yaml@4.3.0/node_modules/js-yaml` |
| every `js-yaml` symlink target in `node_modules` | all → `js-yaml@4.3.0`. **0** resolve to 4.2.0. |
| `node_modules/.pnpm/js-yaml@4.2.0` | orphan store dir dated **Jun 5**, referenced **0×** by the lockfile |

`pnpm why -r` reports "2 versions" because it enumerates the **on-disk pnpm store**, which
retains unpruned directories — not the resolved dependency graph. `@eslint/eslintrc` declares
`^4.1.1`, which 4.3.0 satisfies, and the bump commit itself moved that snapshot 4.2.0 → 4.3.0.

So the criterion was **not** quietly weakened — it was met, and then wrongly disclosed as
missed. The error direction is safe (over-cautious), but it plants a false *measured* claim in
the permanent record. See **M-2**.

### 4. Facade coverage AC could not be measured — **ACCEPTED as a documented deviation; recorded as M-5**

Independently confirmed: `@vitest/coverage-v8` is installed nowhere; the run fails
`MISSING DEPENDENCY  Cannot find dependency '@vitest/coverage-v8'`. Not adding it is correct per
the plan's own `## Dependencies` ("No new dependency is added by this plan").

The reasoned claim is **deductively sound** — `safe-yaml.ts` has one executable statement and
zero branches, exercised by 5 passing tests. And mutation 5 supplies evidence *stronger* than
line coverage: deleting the schema turned those tests RED, and **you cannot mutate a line that
never executes**. The AC as written is nonetheless unmet with no waiver path in the plan.

---

## Oracle claim — re-derived from scratch

Regenerated all 12 constructs through the public `parseOkfFrontmatter` API under the installed
js-yaml (verified `4.3.0` at regen time) and diffed against the committed snapshot:

```
md5 committed  (captured under 4.2.0): ac44ff127cee1da9c72ba923598bd1aa
md5 regenerated (under 4.3.0)        : ac44ff127cee1da9c72ba923598bd1aa
diff → ZERO DIFF (exit 0)
```

Provenance verified from git, not from the commit message: the snapshot first appears in
`0d930295` (T0.1, pre-bump), and `git diff --name-only ba0a8933^ ba0a8933` shows the bump
touched only `CHANGELOG.md`, `packages/core/package.json`, `pnpm-lock.yaml` — the snapshot was
**never** regenerated to absorb a diff. Global DoD satisfied.

Advisory independently confirmed via OSV: `js-yaml@4.2.0` → 1 vuln (GHSA-52cp-r559-cp3m, HIGH);
`js-yaml@4.3.0` → 0 vulns.

Pin verified: `packages/core/package.json:168` = `"js-yaml": "4.3.0"` — exact, no caret, no
drift to the 5.x line. `pnpm why --prod` in core → `Found 1 version`.

Relabelled test verified: `okf-frontmatter.test.ts` case renamed to *"fails closed on an unknown
YAML tag"*, not deleted, with a 7-line in-file comment. Independently confirmed the relabel is
honest — `!!js/function` throws `unknown tag` under **all four** js-yaml v4 schemas:

```
DEFAULT => throws: unknown tag !<tag:yaml.org,2002:js/function>
CORE    => throws: unknown tag …    JSON => throws … FAILSAFE => throws …
```

The old name was lying; the new one measures something real.

---

## Findings

### MEDIUM

**M-1 — `createRequire` alias evades both mechanisms and is fully exploitable.**
`packages/core/tests/contract/yaml-import-boundary.contract.test.ts:41-44` matches literal
`require(`; an aliased binding (`const require_ = createRequire(...)`) defeats it. ESLint
`no-restricted-imports` does not cover `require()` at all. Typecheck passes; runtime works —
demonstrated splicing `title: PWNED` via the merge key and coercing a date to `object`. The
file's own docblock claims *"All four import shapes are covered"* and the slice claims the
property holds *"BY CONSTRUCTION"*. Fix: match `\brequire\w*\(` or assert on resolved module
graph rather than source regex.

**M-2 — A factually false "measured" claim is committed to the public CHANGELOG and the audit trail.**
`ba0a8933` body: *"Repo-wide that is now FALSE — `@eslint/eslintrc@3.3.5` pulls js-yaml@4.2.0"*.
`CHANGELOG.md` `§ Security`: *"Nota honesta: `@eslint/eslintrc` continua trazendo `js-yaml@4.2.0`
como transitiva de devDependency"*. Both contradicted by the lockfile (0 entries) and by every
symlink (all → 4.3.0). Evidence table in § item 3 above. Direction is safe, but Unbreakable
Rule 3 cuts both ways: an over-cautious falsehood is still a falsehood in the public contract,
and a future reader will believe a vulnerable parser ships in the toolchain. **Cheapest fix in
this report — correct the CHANGELOG sentence before the release cut.**

**M-3 — `stripComments` produces false negatives, empirically.**
`yaml-import-boundary.contract.test.ts:80-82` is a regex, not a lexer. A `//` inside a string
literal truncates the rest of the line. Verified with the file's exact logic:
`const u = 'https://x'; const y = await import('js-yaml');` → **MISSED**. Symmetrically, a `/*`
inside a string swallows to the next `*/`, potentially hiding imports many lines away.

**M-4 — The facade's only negative-case test asserts merely "it throws".**
`packages/core/src/domain/yaml/safe-yaml.test.ts:28` —
`expect(() => parseYamlSafely('a: [unclosed')).toThrow();`. `.claude/rules/testing.md § 4.1` is
explicit that a negative-case test asserts *the specific typed error and message*. This would
pass on a `TypeError` or on a future refactor throwing a generic `Error`. Fixable without
importing `js-yaml` (which T4.1 bans here): assert `err.name === 'YAMLException'` + a message
match.

**M-5 — T3.1 coverage AC unmet (no waiver path).**
See § item 4. Cascades to the Final-Phase AC *"the facade at 100%"*. Real risk ≈ 0. Resolve by
either adding `@vitest/coverage-v8` as a devDependency in a follow-up or amending the AC to
accept mutation evidence.

**M-6 — Package-root and repo-root `.ts` files are guarded by neither mechanism.**
`SCANNED_DIRS = ['src','tests','scripts','eval','dogfood']` rooted at `packages/`, so
`packages/*/vitest.*.config.ts`, `packages/*/eslint.config.ts` and repo-root `eslint*.config.ts`
are unscanned; no package lint script reaches repo root either. The Global DoD asserts *"Exactly
one `js-yaml` importer exists **repo-wide**"* — stronger than what ships. Blast radius small (a
build-config file cannot reach tenant frontmatter). Verified no live violation exists today
(root `scripts/` contains no `js-yaml`). `SCANNED_DIRS` is an allowlist, so it **fails open** on
any new directory — the inverse of the fail-closed posture the rest of the slice adopts.

### LOW

- **L-1** — `IMPORT_RE` uses `\s+` where `\s*` is correct: `import"js-yaml"` and
  `import x from"js-yaml"` (both valid JS) are MISSED. Empirically confirmed. One-character fix.
- **L-2** — Subpath imports (`js-yaml/dist/js-yaml.mjs`) bypass lint **and** the contract test.
  Not exploitable today: js-yaml 4.3.0 ships a strict `exports` map (`.` and `./package.json`
  only), so tsc emits TS2307 and Node emits `ERR_PACKAGE_PATH_NOT_EXPORTED`. The boundary
  therefore leans on an external package's `exports` map it does not control. Harden with
  `patterns: ['js-yaml/*']`.
- **L-3** — Walker filters `endsWith('.ts')`; `.mjs`/`.cjs`/`.mts`/`.cts`/`.tsx` unscanned.
  Verified **zero** such files under scanned dirs today — latent, not live.
- **L-4** — T4.2 AC literally requires the source to *"contain no `toBeLessThan`"*; the string
  appears at `yaml-import-boundary.contract.test.ts:102` **inside a comment** explaining why it
  is not used. Semantic intent fully met; a grep-based AC verifier returns a false failure.
- **L-5** — `okf-frontmatter.test.ts:43-47` asserts only `okf.type === 'concept'`; the fallback
  contract is two properties (type **and** original body preserved). The sibling oversized-input
  test asserts both. Add `expect(r.content).toBe(body)`.
- **L-6** — Repo-wide `pnpm -r test:integration` not evidenced in any commit body; only core's
  run is recorded (239 pass, which this review reproduced).

### INFO

- **I-1** — `/code-quality` returns `hard_caps_triggered: ["symbol_fab_unverifiable_typescript"]`
  while `severity_counts.HARD == 0` and the verdict is `PASS_WITH_CAVEATS` (89). A non-empty
  hard-cap list with a non-blocking verdict is internally inconsistent. Tooling artifact from
  `05d83c99` (outside this slice); worth a follow-up on the detector, not on this work.
- **I-2** — `/deps-audit` for this slice: `PASS_WITH_CAVEATS`, soft finding `outdated_major_npm`
  (4.3.0 vs 5.2.2 latest — ADR D1 deliberately does not evaluate the major). It also reports
  **17 pre-existing repo-wide vulnerabilities (8 HIGH, 9 MODERATE)**, unrelated to this slice.
  Recommend a separate tracking issue.
- **I-3** — Running `test:integration` writes an untracked 5.2 MB `packages/core/eng.traineddata`
  (OCR language data) into the package directory; it is not gitignored, so it can be committed by
  accident. Pre-existing, not caused by these commits. Removed during this review.

---

## Downgraded findings (why review findings get re-verified, not aggregated)

| Raised as | Downgraded to | Reason |
|---|---|---|
| HIGH — "subpath imports bypass all three configs; js-yaml 4.x ships **no `exports` field**" | **L-2** | The premise is false. Measured: js-yaml **4.3.0** ships `exports` = `{".": …, "./package.json": …}`. The subpath yields `ERR_PACKAGE_PATH_NOT_EXPORTED` at runtime and `TS2307` at typecheck. It cannot ship. |
| HIGH — "mandatory Final-Phase `test:deps` / `test:pack` never ran" | **process note, closed** | Correct that no commit records them. This review **executed both**: `test:deps` → `dependency check: OK (3 publishable package(s) audited)`, exit 0; `test:pack` → `pack smoke: OK (3 packages, 6 scenarios)`, exit 0. No latent defect; gate now evidenced. |
| MEDIUM — "Final-Phase 4-step mutation matrix never re-run on the final tree" | **closed** | This review executed all four steps on the final tree (matrix rows 1–6 above), all RED, all reverted, md5 restored. |

---

## Coverage Matrix and MUST-FIX absorption

Coverage Matrix: **13/13 rows shipped**. All six `## Objective` bullets delivered.

| MUST-FIX | Genuinely in the code? |
|---|---|
| EC-1 (JSON import form) | ✔ `okf-parse-oracle.test.ts:31-33` — `readFileSync` + `JSON.parse`, reason documented in-file |
| EC-2 (`passWithNoTests` vacuous RED) | ✔ RED restated as a collection assertion; 145→146 collected files, independently reproduced |
| EC-3 (dogfood evades both) | ✔ `dogfood` in `SCANNED_DIRS`; mutation 3 above proves lint blind / contract test RED |
| EC-4 (no glob dependency) | ✔ `node:fs` recursion; no devDependency added anywhere in the slice |

---

## What could NOT be verified, and why

1. **That the snapshot was originally captured under js-yaml 4.2.0 by direct execution.** I did
   not downgrade the workspace to 4.2.0 to regenerate. Instead the claim is established
   *two-sidedly*: git proves the snapshot landed in T0.1 before the bump and was untouched by it,
   and regeneration under 4.3.0 is byte-identical. That is sufficient, but it is inference from
   provenance plus one measured side, not two measured sides.
2. **The "26 pre-existing api lint warnings" figure.** I measured **24** on the current tree.
   The delta is almost certainly the three unrelated commits that landed on top of the slice
   (`05d83c99`, `3c50192f`, `a06a7e49`); I did not stash back to the slice tip to confirm. The
   material fact — warnings, not errors, `pnpm -r lint` exit 0, pre-existing — is verified.
3. **Whether M-1 / M-3 / L-1 are reachable through an actual product input path.** They are
   source-shape evasions of a repository guard, verified at the guard level. I did not attempt to
   drive them through a tenant-facing request, because doing so would require first committing
   the evasion.
4. **Mutation-score (D4) data for the slice.** `/code-quality` D4 did not run — no
   `## Critical paths` section in the plan and no stryker configuration in the workspace.

---

## Recommendation

Merge is not blocked. Before the release cut, **fix M-2** — it is a two-minute CHANGELOG
correction of a public, factually false statement, and leaving it contradicts the very rule the
slice's own disclosure discipline is otherwise exemplary about.

M-1, M-3, M-6, L-1 and L-2 are one coherent piece of work (harden the boundary regex + widen the
walker + add `patterns: ['js-yaml/*']`). **Filed as issue
[#131](https://github.com/getloopscale/loop-rag/issues/131)** with full repro and measured output —
they belong there, not in this slice. The guard as shipped is a large, measured improvement over
the status quo, and every *plain, idiomatic* import shape is caught by at least one mechanism.

M-4 and L-5 are small test-quality fixes that could ride either this slice or the follow-up.

### Honest assessment of the work

The disclosure discipline here is the best I have reviewed in this repo: the vacuous-test
discovery, the nested→top-level merge pivot, the regex hole found *by mutation rather than by
reasoning*, and the refusal to add a coverage dependency are all volunteered together with the
measurement that forced them. The one place it slipped is M-2 — and it slipped in the direction
of claiming *more* risk than exists, which is the right direction to be wrong in.

---

## Cross-references

- Cycle SoT: `.claude/rules/cycle-review.md`
- Plan: `.claude/knowledge-base/plans/issue-128-js-yaml-safe-schema-plan.md`
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/issue-128-js-yaml-safe-schema-blueprint.md`
- Code-quality audit: `.claude/knowledge-base/audits/issue-128-js-yaml-safe-schema-code-quality-2026-07-26.md`
- Deps audit: `.claude/knowledge-base/audits/issue-128-js-yaml-safe-schema-deps-audit-2026-07-26.md`
- Implement validation: `.claude/knowledge-base/reviews/issue-128-js-yaml-safe-schema-implement-validate-2026-07-26.md`
- Follow-up issue filed by this review: [#131 — boundary evasions](https://github.com/getloopscale/loop-rag/issues/131) (covers M-1, M-3, M-6, L-1, L-2)
- Upstream issue: [#128](https://github.com/getloopscale/loop-rag/issues/128) (OPEN — closes on merge)
