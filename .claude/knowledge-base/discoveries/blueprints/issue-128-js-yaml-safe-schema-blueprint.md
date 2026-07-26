# Blueprint: Preventing regression of an argument-scoped security invariant (js-yaml schema)

**Slug:** `issue-128-js-yaml-safe-schema`
**Plan:** `.claude/knowledge-base/discoveries/plans/issue-128-js-yaml-safe-schema-plan.md` (v1.1)
**Edge-case review:** `.claude/knowledge-base/reviews/issue-128-js-yaml-safe-schema-edge-cases-2026-07-25.md`
**Plan-confidence verdict:** SHIPPABLE_WITH_CAVEATS (89.0) — 19/19 citations verified, 0 fabricated
**Date:** 2026-07-25
**Corpus:** 18 peer repositories under `.claude/knowledge-base/references/`, plus the theo-rag tree
**`/discover-confidence` verdict: SHIPPABLE (95.3)** — no hard caps triggered; 39/39 `.claude/knowledge-base/references/` citations verified to exist, 0 fabricated; 4/4 coverage corners populated; 10/10 mandatory sections present; structural-risk 69.0 (weighted_avg 95.3). Calibration status `PROVISIONAL_v1`. `/discover-improve` not required.

## Context

Issue #128 reports `js-yaml@4.2.0` inside the vulnerable range of GHSA-52cp-r559-cp3m (HIGH — YAML merge-key chains force quadratic CPU consumption; `>=4.0.0 <4.3.0`, patched 4.3.0). The advisory is **not exploitable in theo-rag today**: the single production call site passes `{ schema: JSON_SCHEMA }`, under which the merge type `tag:yaml.org,2002:merge` is not implemented and `<<` stays a literal key.

The vulnerability is therefore not what this discovery is about. It is about the structural defect the advisory exposed: **the safety of that call rests on one argument at one call site, and nothing mechanically prevents it from regressing.** A second call site that omits `schema:`, or a refactor to `DEFAULT_SCHEMA`, makes the exposure real in silence.

Verified on the theo-rag tree (per the plan's v1.1 citation convention, `packages/**` is anchored by symbol, not line, because a concurrent v9-M0 `/implement` run owns that tree — the js-yaml line moved 162 → 167 → 168 within one working day):

| Fact | Anchor |
|---|---|
| Exact pin, no caret, runtime dep | `packages/core/package.json → dependencies["js-yaml"] = "4.2.0"` (line 168 as of `ed5faac`) |
| Sole production import | `packages/core/src/domain/wiki/okf-frontmatter.ts → import { JSON_SCHEMA, load } from 'js-yaml'` (line 12) |
| Sole `load()` call | `packages/core/src/domain/wiki/okf-frontmatter.ts → parseOkfFrontmatter`, `load(fmText, { schema: JSON_SCHEMA })` (line 59) |
| Safety intent recorded in prose only | `okf-frontmatter.ts` doc comment (line 8) — a comment, not a mechanism |
| Input is attacker-influenceable | `fmText` is OKF page frontmatter arriving via document ingest |
| No lint rule restricts the import | `eslint.config.ts` and `packages/api/eslint.config.ts` contain no `no-restricted-imports`/`no-restricted-syntax` |

**The finding that motivated the whole investigation.** A test that appears to pin the invariant already exists — `packages/core/src/domain/wiki/okf-frontmatter.test.ts`, `it('does NOT execute an unsafe YAML tag (js-yaml safe-load)')` (line 36), payload `!!js/function`. Executed against the installed 4.2.0, that payload throws `YAMLException: unknown tag` under **all four** schemas (`FAILSAFE`, `JSON`, `CORE`, `DEFAULT`), because js-yaml v4 moved the JS types out to the separate `js-yaml-js-types` package. **The existing test passes unchanged if someone deletes the `schema:` argument.** It is a vacuous guard supplying false assurance — the exact shape of defect `.claude/rules/testing.md § 6` warns about.

## Objective

Give `/to-plan` an evidence-backed decision on which mechanism makes the schema invariant unbreakable, across a three-way fork — (a) bump + safe wrapper + lint ban, (b) bump + regression test only, (c) drop the YAML dependency — plus a parsimony-ladder verdict on whether js-yaml should exist here at all.

### Research question status

All 9 questions are `done`. None blocked. Q4 was **rescoped** at plan v1.1 (ADR D5) after the edge-case review proved its original method unexecutable offline; it is answered in its rescoped form.

| Q | Corner | Status | One-line answer |
|---|---|---|---|
| Q1 | tests | done | **Zero peers** ship a test that discriminates safe vs unsafe parser configuration. |
| Q2 | tests | done | theo-rag already has a 20+ file `tests/contract/` convention; it is the idiomatic home. |
| Q3 | deps | done | 2 of 16 JS peers parse YAML; **both pin exactly**, both use the default schema. |
| Q4 | deps | done (rescoped, D5) | Baseline oracle built; **two** constructs differ between schemas, not one. |
| Q5 | tools | done | Exactly **one** peer has a mechanical ban (graphrag, ruff `S`), and it is provably holed. |
| Q6 | tools | done | 5 peers ship `no-restricted-imports`; **none** for YAML; the scoped-override escape hatch is proven. |
| Q7 | tools | done | **No peer ships a suppression file.** Auto-bump is the universal instrument. |
| Q8 | techniques | done | 3 partial wrappers; **none** unreachable-by-construction; 2 of 3 are routed around in-repo. |
| Q9 | techniques | done | Ladder says **keep js-yaml**; rung 4 fails on a technicality worth stating. |

## Coverage Corner 1 — Integration Tests

**Q1 — Does any peer test the parser's safety *configuration*, as opposed to testing that valid input parses?**

**No. Zero of 18.** This is an enumerated negative, not silence: a literal grep for `!!python/`, `!!js/function`, `!!js/regexp`, `!!js/undefined`, `unsafe_load`, `yaml.UnsafeLoader`, `<<:`, `billion laughs`, `yaml bomb`, and `prototype pollution` across every `*.py`, `*.ts`, `*.js`, `*.mjs`, `*.cjs`, `*.yaml`, `*.yml` and `*.md` in the corpus returned exactly four matches — and all four are in a MkDocs config, not a test:

- `.claude/knowledge-base/references/graphrag/mkdocs.yaml:99` — `format: !!python/name:pymdownx.superfences.fence_code_format`
- `.claude/knowledge-base/references/graphrag/mkdocs.yaml:103` — `emoji_index: !!python/name:material.extensions.emoji.twemoji`
- `.claude/knowledge-base/references/graphrag/mkdocs.yaml:104` — `emoji_generator: !!python/name:material.extensions.emoji.to_svg`
- `.claude/knowledge-base/references/graphrag/mkdocs.yaml:108` — `slugify: !!python/object/apply:pymdownx.slugs.slugify`

Those are *intentional* python-tag usage consumed by mkdocs' own loader — a live example of an in-repo YAML file that **requires** an unsafe loader, sitting in the same repository whose ruff config bans S506 for source code. It is a useful reminder that "ban the unsafe loader" is never a whole-repo statement.

The YAML-adjacent tests that do exist assert **content validity, never safety posture**:

- `.claude/knowledge-base/references/nango/packages/cli/lib/services/config.service.unit.test.ts:69` (and `:79, :98, :121, :144, :168, :182`) — `validateYaml(yaml.load(...))`, schema-validity of the *document*, nothing about the parser.
- `.claude/knowledge-base/references/lightrag/tests/extraction/test_entity_extraction_stability.py:1087` — `test_prompt_file_malformed_yaml_raises_valueerror`, asserting `pytest.raises(ValueError, match="invalid YAML")`. Notably it is gated by `_require_yaml()` at `:71` (`pytest.importorskip("yaml")`), so it silently skips where PyYAML is absent.
- `.claude/knowledge-base/references/graphrag/tests/unit/load_config/test_load_config.py:25` (and `:36, :42`) — invalid-format parse-error tests.

**No peer has a test that would catch a `safe_load` → `load` downgrade.** theo-rag's existing `!!js/function` test is, in that light, above the field average — it is simply measuring the wrong thing.

**Q2 — What is theo-rag's own convention for pinning a decision no compiler enforces?**

Well established: 20+ files matching `packages/*/tests/contract/*.contract.test.ts` (`packages/mcp/tests/contract/` alone holds `dependency-integrity`, `e2e`, `no-stdout-pollution`, `tool-parity`, `package-shape`).

The house pattern, read end-to-end from `packages/mcp/tests/contract/dependency-integrity.contract.test.ts`, has three properties directly relevant here:

1. **It states its own reasoning in the file header** — the docstring explains *why* the workflow is asserted by an indentation-scoped block read instead of a YAML parser (`packages/mcp` has no YAML parser and borrowing core's would create the `mcp -> core` edge the milestone exists to avoid). The contract test documents the constraint it is defending.
2. **It refuses vacuous passes explicitly.** `expect(block).not.toBeNull(); // an absent job must never satisfy this guard vacuously` — the exact discipline the existing `!!js/function` test lacks.
3. **It strips comments before asserting**, so a commented-out step can never satisfy an assertion.

This is the idiomatic home for an invariant guard. A schema-invariant test belongs beside the unit test when it asserts *behavior through the public API*, and in `packages/core/tests/contract/` when it asserts *repository shape* (e.g. "no file outside the wrapper imports js-yaml"). The recommendation in § Recommendations uses both.

## Coverage Corner 2 — Dependencies

**Q3 — Which YAML library, which version spec, and does anyone else pin exactly?**

Only **2 of the 16 in-scope peers parse YAML in JS at all** — `nango` and `superglue`. Both pin exactly, with no caret, exactly as theo-rag does:

| Project | Declaration | Spec |
|---|---|---|
| nango | `.claude/knowledge-base/references/nango/packages/nango-yaml/package.json:16` | `"js-yaml": "4.1.1"` (runtime) |
| nango | `.claude/knowledge-base/references/nango/packages/shared/package.json:49` | `"js-yaml": "4.1.1"` (+ `@types/js-yaml` at `:72`) |
| nango | also `packages/providers/package.json:16`, `packages/cli/package.json:65`, `packages/database/package.json:19`, `scripts/package.json:15` | `"js-yaml": "4.1.1"` ×6 total |
| superglue | `.claude/knowledge-base/references/superglue/packages/core/package.json:70` | `"js-yaml": "4.2.0"` (runtime) — the *same* vulnerable version theo-rag pins |
| bullmq | `.claude/knowledge-base/references/bullmq/package.json:205` | `"yaml": ">=2.8.3"` inside `"resolutions"` (block opens `:202`) — a transitive pin, not a dependency; bullmq has zero YAML parse calls |

Python peers use PyYAML: `.claude/knowledge-base/references/graphrag/packages/graphrag-common/pyproject.toml:34` → `"pyyaml~=6.0"`; `.claude/knowledge-base/references/llama-index/llama-index-core/pyproject.toml:76` → `"PyYAML>=6.0.1"`.

**Two findings matter here.**

First, **exact pinning is the idiomatic choice, not an oversight.** 2/2 of the JS peers that take a YAML runtime dependency pin exactly. Issue #128 frames the exact pin as an aggravating factor ("no lockfile refresh will ever move it"), and operationally that is true — but it is not a deviation to be corrected. It is what everyone doing this does. The correct response is a deliberate bump, not a loosening to `^4.2.0`.

Second, and more striking: **`nango` and `superglue` — the only two JS peers with YAML attack surface — never pass a schema argument.** A literal grep for `JSON_SCHEMA`, `CORE_SCHEMA`, `FAILSAFE_SCHEMA`, `DEFAULT_SCHEMA` and `DEFAULT_SAFE_SCHEMA` across the entire corpus returns **zero** genuine hits (the only `JSON_SCHEMA` matches are unrelated identifiers: `EMPTY_OBJECT_JSON_SCHEMA` at `.claude/knowledge-base/references/mcp-typescript-sdk/src/server/mcp.ts:155`, and error codes at `.claude/knowledge-base/references/composio/ts/packages/core/src/errors/ValidationErrors.ts:11`).

Every JS call site in the corpus — `.claude/knowledge-base/references/nango/packages/nango-yaml/lib/load.ts:21`, `.claude/knowledge-base/references/superglue/packages/core/files/parsers/yaml.ts:50`, `.claude/knowledge-base/references/superglue/packages/core/documentation/strategies/openapi-direct.ts:37`, and ~20 others — calls `yaml.load(content)` bare, i.e. under `DEFAULT_SCHEMA`, i.e. **inside the merge-key blast radius**. superglue does so on `js-yaml@4.2.0`, the identical version.

**theo-rag is the only project in the 18-peer corpus that restricts the YAML schema at all.** That reframes issue #128 substantially: this is not a laggard catching up, it is the corpus leader hardening a lead. The lead is undefended, which is the real problem — but the posture is already ahead.

**Q4 (rescoped per D5) — the behavioral baseline oracle**

Per ADR D5, no claim is made about 4.3.0: the package on disk ships no `CHANGELOG.md` (contents of `node_modules/.pnpm/js-yaml@4.2.0/node_modules/js-yaml/` are `bin, dist, index.js, lib, LICENSE, node_modules, package.json, README.md`), `node_modules/.pnpm/js-yaml@4.3.0` does not exist, and fetching it would rewrite `pnpm-lock.yaml` and `packages/core/package.json` — owned by the concurrent v9-M0 run.

What *is* verifiable offline is the baseline the bump must be diffed against. Every row below was produced by an executed parse against the on-disk js-yaml 4.2.0:

| Construct | `JSON_SCHEMA` | `DEFAULT_SCHEMA` | Differs |
|---|---|---|---|
| scalar string `title: Revenue` | `{"title":"Revenue"}` | `{"title":"Revenue"}` | no |
| flow seq `tags: [revenue, finance]` | `{"tags":["revenue","finance"]}` | same | no |
| block seq | `{"tags":["revenue","finance"]}` | same | no |
| quoted with colon | `{"title":"Q3: revenue"}` | same | no |
| trailing comment | `{"type":"metric"}` | same | no |
| **date-like `timestamp: 2024-01-01`** | `{"timestamp":"2024-01-01"}` (string) | `{"timestamp":"2024-01-01T00:00:00.000Z"}` (**Date object**) | **YES** |
| bool / null / anchor+alias | identical | identical | no |
| **merge key `<<: *a`** | `{"a":{"k":1},"b":{"<<":{"k":1}}}` | `{"a":{"k":1},"b":{"k":1}}` | **YES** |
| block scalar, unicode/emoji | identical | identical | no |

**The date row is a discovery in its own right and was not anticipated by the issue.** `OkfFrontmatter.timestamp` is typed `string?`, and the parser guards with `if (typeof m['timestamp'] === 'string')`. Under `DEFAULT_SCHEMA`, `timestamp: 2024-01-01` yields a `Date`, whose `typeof` is `'object'` — so **the field is silently dropped**. A regression to `DEFAULT_SCHEMA` therefore causes a silent data-loss bug on a real OKF field, entirely independent of the CVE.

This is the most valuable output of the corner, because it means the regression test can be written **through the public `parseOkfFrontmatter` API**, asserting user-visible behavior, with no reference to js-yaml internals — satisfying `.claude/rules/testing.md § 6` ("tests asserting on internal structure break on every refactor") rather than fighting it.

## Coverage Corner 3 — Tools

**Q5 (crux) — Does any Python peer mechanically ban the unsafe call?**

**Exactly one of five, and it is provably holed.**

`.claude/knowledge-base/references/graphrag/pyproject.toml`:
- `:156` `[tool.ruff.lint]`, `:158` `select = [`, and at **`:181` `"S",`** — the whole flake8-bandit family, which includes **S506 (`unsafe-yaml-load`)**.
- `:211` opens `ignore = [`; entries at `:212-225` are `A005, ARG002, ANN204, PD002, PERF203, C901, B008, ASYNC240` — **no `S` rule is ignored**.
- **`:226` `[tool.ruff.lint.per-file-ignores]`**, and **`:227` `"tests/*" = ["S", "D", "ANN", "T201", "ASYNC", "ARG", "PTH", "TRY"]`** — tests are fully exempted from `S`.
- Enforcement is wired: `:69` `_ruff_check = 'ruff check .'`, sequenced at `:139` `sequence = ['check_format', '_ruff_check', '_pyright']`.

The hole is not hypothetical. **The only unsafe-variant YAML call in the entire 18-repo corpus lives precisely inside the exempted path**: `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:13` and `:27` both call `yaml.load(..., Loader=yaml.FullLoader)`. Production code in the same repo is clean — `.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:65` uses `yaml.safe_load(data)`.

So the corpus's single mechanical guardrail, with a blanket `tests/*` exemption, is **bypassed in its own repository**. This is the sharpest lesson available for theo-rag's design: *a ban with a blanket test-directory exemption does not hold.*

The other four Python peers have no such rule: `.claude/knowledge-base/references/llama-index/pyproject.toml:120-193` selects 60+ codes with **no `S`**; `.claude/knowledge-base/references/r2r/py/pyproject.toml:127` selects `["E", "F", "I", "B"]` (and `:124` excludes `py/tests/*` wholesale); `.claude/knowledge-base/references/lightrag/pyproject.toml:195` has `[tool.ruff]` with **no `select` at all** (ruff defaults to `E4,E7,E9,F`); `.claude/knowledge-base/references/cocoindex/ruff.toml` is six lines of `[format]` only. No `[tool.bandit]`, no `.bandit`, no `.flake8` lint section exists anywhere, and — notably — **no `# nosec`, no `noqa: S506`, no `B506` appears anywhere in the corpus**.

**The best structural template is in a peer that does not use it for YAML.** `.claude/knowledge-base/references/langgraph/libs/langgraph/pyproject.toml:92` selects `TID251`, and `:99-100` declares `[tool.ruff.lint.flake8-tidy-imports.banned-api]` with `"typing.TypedDict".msg = "Use typing_extensions.TypedDict instead."`. That is a **named-symbol ban with a mandatory human-readable message** — precisely the mechanism one would point at `yaml.load`, wired and enforced, just aimed elsewhere.

A second transplantable pattern, from a repo with no ruff `S`: `.claude/knowledge-base/references/r2r/.pre-commit-config.yaml:16-23` defines `id: check-typing-imports`, a `bash -c` hook that greps for banned import forms and `exit 1`s, with a sibling `id: check-print-statements` at `:25-33`. Both exclude `test_`, `/tests/`, `/migrations/` — **the same test-exemption hole as graphrag**, in an independently-authored mechanism. Two of two hand-rolled bans in the corpus share the identical weakness.

**Q6 (crux) — Does any JS/TS peer ship `no-restricted-imports`, and how is the one legitimate importer exempted?**

Five peers ship it. **None targets a YAML library.** Exact rule text:

| Project | Rule |
|---|---|
| composio | `.claude/knowledge-base/references/composio/eslint.config.mjs:25-42` — `"no-restricted-imports": ["error", { "paths": [{"name":"crypto","message":"Use Web Crypto API instead."}, {"name":"node:crypto",…}, {"name":"buffer","message":"Use Uint8Array instead."}, {"name":"node:buffer",…}] }]` — bans node builtins for edge-runtime portability. Also `:24` `'no-restricted-globals': ['error', 'Buffer']`. |
| openai-node | `.claude/knowledge-base/references/openai-node/eslint.config.mjs:20-30` — `['error', { patterns: [{ regex: '^openai(/.*)?', message: 'Use a relative import, not a package import.' }] }]` |
| anthropic-sdk | `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:20-30` — same shape, `regex: '^@anthropic-ai/sdk(/.*)?'` |
| bullmq | `.claude/knowledge-base/references/bullmq/eslint.config.mjs:72-77` — `['error', { patterns: ['src/*'] }]` |
| stripe-node | `.claude/knowledge-base/references/stripe-node/.eslintrc.js:133-137` — `'no-restricted-globals': 'error'`, `'no-restricted-imports': 'error'`, `'no-restricted-modules': 'error'`, `'no-restricted-properties': 'error'`, `'no-restricted-syntax': 'error'` — **all five enabled with no options object**, i.e. an empty deny-list. The rules are on; they restrict nothing. Cargo-cult configuration, worth naming so theo-rag does not copy the shape without the payload. |

**The escape-hatch question is answered decisively, and there are two mechanisms in evidence.**

1. **Scoped `files:` override (preferred).** `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` sets `'no-restricted-imports': 'off'` for `tests/**, examples/**, ecosystem-tests/**`; `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36` does the same for `tests/**, examples/**, packages/**`. The exemption is declared **centrally, in the config, visible in one place**, and reviewable in a diff.
2. **Inline disable comment (inferior).** `.claude/knowledge-base/references/composio/ts/packages/core/src/utils/fileUtils.node.ts:1` — `/* eslint-disable-next-line no-restricted-imports */` with **no justification comment**. Also `.claude/knowledge-base/references/superglue/packages/shared/json-schema.ts:176` — `// eslint-disable-line no-restricted-globals`. Both demonstrate the failure mode: the exemption becomes invisible, scattered, and unexplained.

Maintenance cost, from what is actually on disk: the scoped-override form costs one `files:` block and survives refactors, because the exemption is keyed to a path. The inline-comment form costs nothing to add and everything to audit — you cannot enumerate the exemptions without grepping the whole tree, and neither in-corpus instance carries a reason.

**And the sharpest negative in the whole investigation:** `nango` and `superglue` — the only two JS peers that actually parse YAML — **have no ESLint configuration at all** (`find` for `eslint*`/`.eslintrc*` returns empty in both). The two repos carrying the YAML attack surface are the two with zero JS lint guardrails. The corpus contains **no example** of a JS project banning a YAML import. theo-rag would be first. That is not a reason to avoid it — it is a reason to state honestly that the ESLint form of this ban is a translation of a Python idiom (ruff `S506`, langgraph's `banned-api`), not a JS precedent.

**Q7 — Suppress-with-sunset, or always bump?**

**Always bump. No peer ships a suppression file.** A glob across all 18 reference roots for `.nsprc`, `audit-ci.json`, `.snyk`, `.trivyignore` returned **zero** results. What does exist is auto-bump policy — 8 dependabot/renovate configs:

- `.claude/knowledge-base/references/graphrag/.github/dependabot.yml` — `version: 2`, weekly `pip` + `github-actions` updates. Plain scheduled bumping, no suppression surface.
- `.claude/knowledge-base/references/bullmq/renovate.json` — `extends: ["config:recommended", ":semanticCommits", ":maintainLockFilesWeekly", ":enableVulnerabilityAlerts"]`, `"rangeStrategy": "pin"`, plus a `packageRules` entry described `"🚨 Security vulnerabilities (OSV/GitHub alerts)"` matching major/minor/patch across `dependencies` and `devDependencies`.
- Additional dependabot configs in `mcp-typescript-sdk`, `composio`, `llama-index`, `lightrag`, `cocoindex` (and `langgraph`, which is out of scope per the plan's Out-of-Scope table and excluded from the denominator per checkpoint EC-5).

bullmq is doubly instructive: it pins ranges (`"rangeStrategy": "pin"` — same posture as theo-rag's exact pin) **and** enables vulnerability alerts to drive the bumps. Pin tightly, then automate the movement. That is the coherent answer to the tension issue #128 identifies, and it is the only one the corpus demonstrates.

Applied to #128: `.claude/rules/deps-audit-allowlist.txt` exists and is **empty of entries by design** ("Empty allowlist is the default. Add entries only when the underlying CVE cannot be fixed within the iteration"). A patch bump inside the same major is fixable within the iteration by definition. Using the allowlist here would spend a sunset-tracked exemption to avoid a one-token version change — strictly more expensive, in both effort and audit debt, than the bump.

## Coverage Corner 4 — Techniques

**Q8 — Is there a safe-facade that makes the unsafe mode unreachable by construction?**

**No. Three partial wrappers exist; none is unreachable-by-construction, and two are demonstrably routed around.** Per checkpoint EC-4, each verdict quotes the facade and distinguishes `defaulted` from `unreachable`.

| Project | Facade | Verdict |
|---|---|---|
| graphrag | `.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:63-65` defines `_parse_yaml(data) -> dict` returning `yaml.safe_load(data)`, dispatched by `_get_parser_for_file` at `:68-80`, re-exported at `graphrag_common/config/__init__.py:6`. **1 raw importer → 7 wrapper importers** (`packages/graphrag/graphrag/config/load_config.py:9`, `graphrag/cli/query.py:16`, `graphrag/cli/prompt_tune.py:10`, `graphrag/cli/index.py:17`, `unified-search-app/app/knowledge_loader/data_sources/local_source.py:11`, `tests/unit/config/test_config.py:8`, `tests/unit/load_config/test_load_config.py:10`). | **`defaulted`, strongest in corpus.** Not unreachable: `tests/unit/indexing/test_init_content.py:7` still does a bare `import yaml` and calls the FullLoader form. Convention, not boundary. |
| superglue | `.claude/knowledge-base/references/superglue/packages/core/files/parsers/yaml.ts:47-50` exports `parseYAML(buffer)`. | **`defaulted` and routed around.** Five other files import `js-yaml` directly: `systems-documentation.ts:3`, `documentation-utils.ts:7`, `openapi-direct.ts:2`, `openapi-swaggerhub.ts:2`, `openapi-link-extractor.ts:2`. |
| nango | `.claude/knowledge-base/references/nango/packages/nango-yaml/lib/load.ts:18-31` `loadNangoYaml({ fullPath })`; consumers import only from `@nangohq/nango-yaml` (`packages/shared/lib/services/file/remote.service.ts:7`, `.../file/local.service.ts:6`, `.../sync/config/deploy.service.ts:2`). | **`defaulted`, not a chokepoint.** `js-yaml` is a direct dependency in **6** package.json files and imported raw in 12+ modules. |

The pattern to extract is negative and precise: **a wrapper alone does not hold.** All three peers built one; in all three, the raw library remained importable and — in two of three — was actually re-imported. graphrag's wrapper is the best in the corpus and is still bypassed inside its own test suite. **The wrapper is necessary but not sufficient; what makes it a boundary is the ban that prevents the second import.** That is the single most important design conclusion available from this corpus, and it is the reason § Recommendations couples the two rather than choosing between them.

**Q9 — Does the OKF grammar justify a YAML dependency at all?**

The frontmatter is genuinely small. `OkfFrontmatter` declares `type` (required, default `concept`), `title`, `description`, `tags: string[]`, `timestamp`, `path`, `categories: string[]` — strings and string arrays only, with every field individually type-guarded and the whole parse fail-closed to `{ type: 'concept' }`. The write path does not use YAML at all: `packages/core/src/domain/wiki/okf-producer.ts` emits its `---` fences by hand (lines 83 and 87). That combination invites the question honestly.

The corpus does contain hand-rolled frontmatter parsing — four independent instances, all in composio:

- `.claude/knowledge-base/references/composio/ts/scripts/validate-agent-skills.mjs:67-98` — the strictest in the corpus. Fence regex at `:68`, per-line `^([A-Za-z0-9_-]+):\s*(.*)$` at `:76`, de-quote at `:82`, **hard-fails on any unparseable line** at `:78`, and enforces a **closed key allow-list** at `:86` (`const allowed = ['description', 'name'];`) failing on both extra (`:88-90`) and missing (`:92-96`) keys.
- `.claude/knowledge-base/references/composio/docs/agent/lib/docs.ts:196-214` — fence regex at `:202`, per-key `new RegExp('^' + key + ':\\s*(.+)$', 'm')` at `:205-207`.
- `.claude/knowledge-base/references/composio/docs/scripts/build-agent-index.ts:121-140` — a byte-identical duplicate of the above.
- `.claude/knowledge-base/references/composio/docs/lib/search-index.ts:72-92` — adds hand-parsing of inline arrays by `slice(1,-1).split(',')` at `:82-92`.

**But the precedent does not transfer, and the reason is the whole answer.** Every composio instance parses **first-party authored documentation** — its own MDX files, in its own repo, validated in its own CI. OKF frontmatter arrives through **tenant document ingest**; it is attacker-influenceable, which the issue states and the threat model confirms. A regex-per-line parser is adequate for content you wrote and catastrophic for content someone else wrote: it silently mis-parses quoting, escapes, block scalars, multi-line values, anchors and comments rather than rejecting them. That composio's strictest instance survives *because* it hard-fails on anything unexpected over a two-key closed set is the exception that proves it — that design is viable only when you control the producer.

Meanwhile `.claude/knowledge-base/references/langgraph/libs/cli/langgraph_cli/config.py:611` shows the genuinely parsimonious move where it applies: langgraph **has no YAML deserialization surface at all** — it parses config with `json.load(f)` and only *emits* YAML, hand-rolled, via `dict_to_yaml` at `.claude/knowledge-base/references/langgraph/libs/cli/langgraph_cli/docker.py:169`. Zero parse surface is the best guardrail there is. It is unavailable to theo-rag: OKF frontmatter is YAML by specification, authored by users, not a format theo-rag gets to choose.

**Ladder verdict** (`.claude/rules/parsimony-ladder.md`, rungs walked top-down):

| Rung | Question | Verdict |
|---|---|---|
| 1 | Does this need to exist? | **Yes.** OKF frontmatter is part of the ingest contract and is already consumed in production. |
| 2 | Does the standard library do it? | **No.** Node ships no YAML parser. |
| 3 | Is there a native platform feature? | **No.** |
| 4 | Is a dependency already installed? | **Technically yes, materially no.** `yaml@2.9.0` (eemeli) is present in the tree — but only as a *devDependency-transitive* of vite and typescript-eslint (`node_modules/.pnpm/yaml@2.9.0`). It is not a runtime dependency of any published package. Adopting it would **promote a devDep-transitive into a new direct runtime dependency** of `@usetheo/rag` — adding a dependency, not reusing one. `zod` is a genuine runtime dep (`packages/core/package.json → dependencies["zod"]`) but validates; it does not parse. |
| 5-6 | Minimum that works | Keep `js-yaml`, restricted-schema, one call site. |

**The ladder says keep js-yaml.** Rung 1 fails to eliminate the need; rungs 2-4 offer nothing that is both present and sufficient; and hand-rolling a parser for a spec'd format on attacker-authored input is the named anti-pattern in `.claude/rules/parsimony-ladder.md § Anti-patterns` and Unbreakable Rule 9. Per ADR D6, no replacement parser is designed here.

## Cross-cutting Comparison

| Project | Parses YAML? | Schema restricted? | Mechanical ban | Safe wrapper | Safety-invariant test | Version posture |
|---|---|---|---|---|---|---|
| **theo-rag** | yes (1 site) | **`JSON_SCHEMA` — only one in corpus** | none | none | vacuous (`!!js/function`) | exact pin `4.2.0` |
| nango | yes (12+ sites) | no (default) | **no ESLint config at all** | `loadNangoYaml`, routed around | none | exact pin `4.1.1` ×6 |
| superglue | yes (6 sites) | no (default) | **no ESLint config at all** | `parseYAML`, routed around (5 direct importers) | none | exact pin `4.2.0` |
| graphrag | yes (2 safe + 2 unsafe-in-tests) | `safe_load` | **ruff `select=["S"]` → S506**, holed by `"tests/*"` per-file-ignore | `_parse_yaml`, 1→7, bypassed in tests | none | `pyyaml~=6.0` + dependabot |
| llama-index | yes (6 sites, all `safe_load`) | `safe_load` | no (`S` not selected) | none | none | `PyYAML>=6.0.1` + dependabot |
| r2r | yes (1 site, `safe_load`) | `safe_load` | no ruff `S`; hand-rolled pre-commit grep bans (other targets), same tests hole | none | none | dependabot |
| lightrag | yes (1 site, `safe_load`) | `safe_load` | no (`[tool.ruff]` has no `select`) | none | validity test only | dependabot |
| langgraph *(out of scope)* | **no — `json.load` only** | n/a | `TID251` + `banned-api` (aimed at `typing.TypedDict`) | n/a | n/a | dependabot |
| composio | frontmatter, hand-rolled ×4 | n/a (no YAML lib) | `no-restricted-imports` (node builtins) | n/a | n/a | dependabot |
| openai-node / anthropic-sdk | no | n/a | `no-restricted-imports` + **scoped `files:` override escape hatch** | n/a | n/a | — |
| stripe-node | no | n/a | all 5 `no-restricted-*` enabled with **empty deny-lists** | n/a | n/a | — |
| bullmq | no (resolutions pin only) | n/a | `no-restricted-imports` (`src/*`) | n/a | n/a | renovate `rangeStrategy: pin` + vulnerability alerts |
| anythingllm, mcp-typescript-sdk, inngest-js, pg-boss, hipporag, cocoindex | no | n/a | — | n/a | n/a | — |

Three base rates, stated with their denominators:

- **1 / 16** in-scope peers has any mechanical YAML-safety ban (graphrag), and it is bypassed in its own repository.
- **0 / 18** peers have a test that pins the parser's safety configuration.
- **0 / 18** peers ship a CVE suppression file; **8** ship auto-bump policy.

## ADRs

### D1 — Bump 4.2.0 → 4.3.0 rather than allowlist the advisory

**Decision:** Take the version bump. Do not add an entry to `.claude/rules/deps-audit-allowlist.txt`.

**Rationale:** Zero of 18 peers ship any CVE suppression file (`.nsprc`, `audit-ci.json`, `.snyk`, `.trivyignore` — all absent corpus-wide), while 8 ship auto-bump policy; `.claude/knowledge-base/references/bullmq/renovate.json` explicitly pairs `"rangeStrategy": "pin"` with `:enableVulnerabilityAlerts`, which is exactly theo-rag's situation (exact pin + advisory). The allowlist's own header states it is for CVEs that "cannot be fixed within the iteration"; a patch bump inside the same major is fixable by definition. Suppression would spend a sunset-tracked exemption plus a CHANGELOG entry to avoid a one-token change. **Alternatives considered:** (i) allowlist with sunset — rejected as strictly more expensive in effort and audit debt; (ii) loosen the pin to `^4.2.0` so refreshes carry the fix — rejected, exact pinning is what 2/2 YAML-using JS peers do (`nango` `4.1.1`, `superglue` `4.2.0`) and reproducibility is worth more than automatic drift; (iii) do nothing since it is unexploitable — rejected, it leaves an undefended lead.

**Consequences:** The bump must be verified against the Q4 baseline oracle rather than assumed safe (per D5). `@types/js-yaml` (`^4.0.9`) is a caret range and needs no change.

### D2 — Couple the wrapper with the ban; neither alone is sufficient

**Decision:** Introduce a single safe-parse module AND an ESLint `no-restricted-imports` rule on `js-yaml`, scoped so only that module may import it. Not one or the other.

**Rationale:** This is the corpus's clearest empirical lesson. All three peers with a wrapper — graphrag (`_parse_yaml`, 1 raw importer → 7 wrapper importers), superglue (`parseYAML`), nango (`loadNangoYaml`) — built the wrapper and left the raw library importable; **two of the three were then re-imported directly** (superglue from 5 files; nango declares `js-yaml` in 6 package.json files), and even graphrag's — the strongest — is bypassed at `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:7`. A wrapper is a convention; the ban is what turns it into a boundary. Conversely a ban without a wrapper has nowhere to route the legitimate call. **Alternatives considered:** (i) wrapper only — rejected on the 2-of-3-routed-around evidence; (ii) ban only — rejected, no legitimate call site would remain; (iii) a facade that hides the schema parameter entirely (`unreachable-by-construction`) — **adopted as the wrapper's shape**: the module exports a function taking only the text, never a schema, so the unsafe mode is not expressible by callers. No peer achieves this, so it is an improvement on the corpus rather than a copy of it.

**Consequences:** theo-rag would ship the first YAML import ban in the corpus. The ESLint form is a translation of a Python idiom (ruff `S506`; langgraph's `[tool.ruff.lint.flake8-tidy-imports.banned-api]` at `.claude/knowledge-base/references/langgraph/libs/langgraph/pyproject.toml:99-100`), not a JS precedent — stated plainly rather than dressed up as one.

### D3 — The exemption is a scoped `files:` override, never an inline disable comment

**Decision:** Exempt the wrapper module via a `files:`-scoped override block in `eslint.config.ts`. Forbid `/* eslint-disable no-restricted-imports */` for this rule.

**Rationale:** Both mechanisms are in evidence. `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` and `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36` both turn the rule `'off'` for scoped `files:` globs — the exemption is central, enumerable, and reviewable in a diff. The inline form appears at `.claude/knowledge-base/references/composio/ts/packages/core/src/utils/fileUtils.node.ts:1` and `.claude/knowledge-base/references/superglue/packages/shared/json-schema.ts:176`, and **neither carries a justification comment** — demonstrating the failure mode directly: exemptions become invisible and unexplained, and cannot be enumerated without grepping the tree. **Alternatives considered:** inline disable with a mandatory justification comment — rejected; nothing enforces the comment, as both in-corpus instances prove.

**Consequences:** Adding a second legitimate YAML call site requires editing the central config — deliberate friction, which is the point.

### D4 — Do NOT exempt the test directory from the ban

**Decision:** The restriction applies to test files as well as source. No blanket `tests/**` carve-out for this rule.

**Rationale:** Both hand-rolled bans in the corpus exempt tests, and the exemption is where the corpus's only unsafe call survives. graphrag's `.claude/knowledge-base/references/graphrag/pyproject.toml:227` exempts `"tests/*" = ["S", …]`, and `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:13` then calls `yaml.load(..., Loader=yaml.FullLoader)` — the single unsafe call in 18 repositories, sitting exactly in the exempted path. `.claude/knowledge-base/references/r2r/.pre-commit-config.yaml:16-33` repeats the same exclusion pattern independently. Two of two hand-rolled bans share the hole. This directly contradicts the surrounding convention — `eslint.config.ts` and `packages/api/eslint.config.ts` both relax rules for `*.test.ts` — so it is called out explicitly rather than left to be "tidied" later by someone restoring consistency. **Alternatives considered:** follow the house convention and exempt tests — rejected on the measured evidence that this is precisely how the guardrail fails.

**Consequences:** A test needing to demonstrate unsafe-schema behavior must route through the wrapper or take a single, individually-reviewed inline exemption. The regression test in D5 needs neither — it asserts through the public API.

### D5 — The regression-test oracle is the merge key AND the date coercion, asserted through the public API

**Decision:** Pin the invariant with two behavioral assertions through `parseOkfFrontmatter`: (a) a merge-key chain parses with `<<` as a literal key, (b) a `timestamp: 2024-01-01` frontmatter yields the string `"2024-01-01"` on `okf.timestamp`. Retain the existing `!!js/function` test, relabelled as an unknown-tag-rejection test, not a schema guard.

**Rationale:** The existing test at `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36` is vacuous as a schema oracle — measured, `!!js/function` throws under all four schemas in js-yaml v4, so it passes unchanged if `schema:` is deleted. The merge key is one of only two constructs measured to differ (`{"b":{"<<":{"k":1}}}` vs `{"b":{"k":1}}`). The date is the other, and it is the better assertion: under `DEFAULT_SCHEMA` a date-like scalar becomes a `Date`, whose `typeof` is `'object'`, so the parser's `if (typeof m['timestamp'] === 'string')` guard **silently drops the field** — user-visible data loss, assertable through the public API with no reference to js-yaml internals. **Alternatives considered:** (i) asserting the schema constant's identity — rejected, it tests implementation rather than behavior, the anti-pattern named in `.claude/rules/testing.md § 6`; (ii) merge key only — rejected, the date assertion is stronger because it fails as a *product* bug a reviewer cares about; (iii) keeping the `!!js/function` test as the guard — rejected, measured vacuous.

**Consequences:** The two assertions fail loudly if anyone switches to `DEFAULT_SCHEMA` or drops the argument, and they keep passing under `FAILSAFE`/`JSON`/`CORE` (all three leave `<<` literal), so they pin the *safety property* rather than one specific constant. Zero peers have such a test; there is no prior art to copy, only the corpus-wide absence to improve on.

### D6 — No 4.3.0 drop-in claim from this discovery

**Decision:** Carried forward from plan v1.1. This blueprint asserts nothing about 4.3.0's behavior. It supplies the Q4 baseline table; `/to-plan` inherits a named verification task.

**Rationale:** Unverifiable offline — the package ships no `CHANGELOG.md`, 4.3.0 is not in the pnpm store, and installing it would rewrite `pnpm-lock.yaml` and `packages/core/package.json`, both owned by the concurrent v9-M0 `/implement` run. Asserting "patch bump, should be fine" from the advisory's wording is precisely the unsourced claim Unbreakable Rule 3 forbids.

**Consequences:** The word "safe" is never applied to 4.3.0 unqualified anywhere in this document.

## Recommendations

Ordered by the sequence `/to-plan` should schedule them. Every item names the peer evidence behind it.

**R1 — Bump `js-yaml` 4.2.0 → 4.3.0 (exact pin retained), verified against the Q4 baseline.**
*Evidence:* 0/18 peers suppress CVEs; 8 ship auto-bump policy; `.claude/knowledge-base/references/bullmq/renovate.json` pairs `"rangeStrategy": "pin"` with `:enableVulnerabilityAlerts`. Exact pinning is idiomatic (`.claude/knowledge-base/references/nango/packages/nango-yaml/package.json:16`, `.claude/knowledge-base/references/superglue/packages/core/package.json:70`) — keep the pin, move it deliberately. Per D6, the RED test diffs OKF parse output across versions using the Q4 table; do not assume compatibility.

**R2 — Add the two behavioral regression assertions (merge key + date coercion) through `parseOkfFrontmatter`, and relabel the existing `!!js/function` test.**
*Evidence:* measured — `!!js/function` throws under all four schemas, so the current test is vacuous; merge key and date-like scalars are the only two constructs that differ. 0/18 peers have such a test, so this is corpus-leading rather than borrowed. Highest value per line of code in the whole slice: it is the assertion that actually fails when the invariant breaks.

**R3 — Extract a safe-parse facade in `packages/core` that does not expose a schema parameter.**
*Evidence:* graphrag's `_parse_yaml` (`.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:63-65`, 1 raw importer → 7 wrapper importers) is the corpus's best wrapper and the shape to copy; superglue's `parseYAML` and nango's `loadNangoYaml` show what happens when the facade is optional. Going further than all three — omitting the schema parameter so the unsafe mode is *not expressible* — is the D2 improvement on the corpus.

**R4 — Add `no-restricted-imports` on `js-yaml` in `eslint.config.ts`, exempting only the facade via a scoped `files:` override, with tests NOT exempted.**
*Evidence:* the rule's shape from `.claude/knowledge-base/references/composio/eslint.config.mjs:25-42` (named paths + human-readable `message`); the exemption mechanism from `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` and `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36`; the anti-pattern to avoid from `.claude/knowledge-base/references/stripe-node/.eslintrc.js:133-137` (rules enabled with empty deny-lists — on, but restricting nothing). The no-test-exemption stance is D4, and rests on graphrag's `pyproject.toml:227` + `test_init_content.py:13` being the corpus's only surviving unsafe call.

**R5 — Add a repository-shape contract test asserting the facade is the sole importer.**
*Evidence:* the ban is a lint rule, and lint can be skipped locally or have its config edited; the facade property deserves an assertion that runs with the test suite. theo-rag's own `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` is the template — it already asserts package topology this way and explicitly guards against vacuous passes (`expect(block).not.toBeNull(); // an absent job must never satisfy this guard vacuously`). `.claude/knowledge-base/references/r2r/.pre-commit-config.yaml:16-23` shows the same grep-based ban idea as a hook. R5 is defense-in-depth over R4 and is the item to drop if the slice must shrink.

### The central fork — explicit recommendation

**Adopt bump + wrapper + lint ban (R1-R4), with R5 as defense in depth. Reject bump + test only. Reject dropping the dependency.**

- **Against test-only:** a test pins behavior at the call sites that exist; it cannot stop a *second* call site from being added without the schema argument, which is the failure mode issue #128 actually describes. Nothing in the corpus suggests tests alone hold — 0/18 peers even have such a test, and the one repo with a real mechanical guardrail (graphrag) still got bypassed where the guardrail was relaxed.
- **Against dropping the dependency:** the parsimony ladder says keep it (rung 1 fails to eliminate the need; rung 2 has no Node stdlib YAML; rung 4 offers `yaml@2.9.0` only as a devDep-transitive, so adopting it *adds* a runtime dependency rather than reusing one). composio's four hand-rolled frontmatter parsers all operate on first-party authored docs, not attacker-supplied ingest; the precedent does not transfer. langgraph's zero-parse-surface posture (`json.load` at `.claude/knowledge-base/references/langgraph/libs/cli/langgraph_cli/config.py:611`) is the ideal and is unavailable — OKF frontmatter is YAML by specification.
- **For wrapper + ban together:** D2's evidence — 3/3 peers built a wrapper, 2/3 were routed around, and the best one is bypassed in its own tests. The wrapper localizes the decision; the ban is what makes it a boundary.

Scope note: this is a small slice — one version bump, one new module, one lint rule, one override block, and roughly three tests. It is deliberately narrow, consistent with the issue's own framing ("fatia própria, pequena").

### What could NOT be verified

Stated plainly rather than papered over:

1. **Whether `js-yaml@4.3.0` is behavior-compatible.** Unverifiable offline (no changelog shipped, 4.3.0 absent from the pnpm store, and installing it would collide with the concurrent v9-M0 run). Deferred to implement-time per D6, with the Q4 baseline table as the oracle.
2. **Whether semgrep already flags this call site.** `.github/workflows/security-sast.yml` runs `p/typescript`, `p/javascript` and `p/owasp-top-ten` with `--error`. Whether any of those rulesets contains a js-yaml schema rule was not determined — confirming it requires pulling the semgrep container, outside this discovery's budget. If such a rule exists and is silent today, that is itself worth knowing, and it is a cheap check at implement-time.
3. **Rules inherited from non-vendored presets** (checkpoint EC-3). theo-rag's `eslint.config.ts` spreads `tseslint.configs.recommendedTypeChecked` and `.stylistic`; peers extend presets not vendored in their repos. Claims of "no ban" mean "none visible in-repo", not "provably absent from the effective config".
4. **Dynamic or generated call sites.** All import/call claims come from literal pattern matching over source. A YAML parse reached via `require()` on a computed string, or in generated code, would not appear. For theo-rag specifically the surface is small enough that this is a negligible risk (one import, one call); for the peer base rates it is a real limitation on the denominators.
