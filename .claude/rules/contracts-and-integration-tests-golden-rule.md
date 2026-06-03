# Contracts + Integration Tests Golden Rule (INQUEBRÁVEL)

> **INQUEBRÁVEL — 95% Confidence Gate**
>
> NÃO FAÇA NADA SE NÃO TIVER 95% DE CONFIANÇA.
> SEMPRE QUE PRECISAR DE UMA DECISÃO DO USUÁRIO, APRESENTE
> OPÇÕES PARA ELE ESCOLHER.
>
> Ver `/home/paulo/.claude/CLAUDE.md` § 1 (Confiança de 95%).

**Source of truth for the cycle-plan requirement that every plan declare its interaction with existing public contracts and existing integration tests EXPLICITLY.**

Sibling of [`plan-confidence-golden-rule.md`](./plan-confidence-golden-rule.md), [`deps-audit-golden-rule.md`](./deps-audit-golden-rule.md), and [`dogfood-golden-rule.md`](./dogfood-golden-rule.md) — same shape, applied to **contract surface awareness + integration test coverage hygiene**.

## Why this rule exists

R1.1 (Multi-format Loaders) shipped on 2026-06-02 with 25 integration tests and a `loaded_chunks_count >= 4` dogfood gate that depended entirely on `npm run test:integration`. The plan made that explicit only inside individual tasks; no top-level section declared which public contracts the plan consumed or extended, which integration test files it touched, or which scenarios it covered. Post-mortem revealed two latent risks:

1. **Silent contract drift.** A plan can extend a public subpath (e.g., add `./loaders` to `package.json#exports`) without ever stating "here is the new public surface". Consumers find out at install time. The locked subpath becomes a thing-the-plan-changed by accident.
2. **Coverage blind spots.** 48 of 78 integration tests in the Final Phase SKIPPED because `THEORAG_PG_URI` was not set in the local dev env. The Dogfood gate reported success because the 25 loader tests passed — but nobody declared upfront "this plan covers loaders, NOT pgvector — the 48 skipped tests are out of scope for this gate". The skip became invisible.

Both gaps share a root cause: **integration tests and public contracts are first-class artifacts that deserve a first-class declaration in the plan, the same way `## Dependencies` declares deps.**

## The Rule

**An implementation plan is INVALID and CANNOT proceed to `/plan-confidence` ≥ SHIPPABLE_WITH_CAVEATS when any of these fire:**

1. **Plan missing `## Integration Tests` section.** Every plan that introduces, uses, or extends any code under `src/` or any integration test under `tests/integration/**` MUST declare it explicitly. Stable identifier: `plan_integration_tests_section_missing`.
2. **Plan extends `package.json#exports` without declaring it under "NEW public contracts EXTENDED".** Any subpath added in the plan's `Files to edit` MUST appear in the section. Stable identifier: `plan_contract_extension_undeclared`.
3. **Plan declares a NEW integration test file with a path that violates the active Vitest glob.** `tests/integration/**/*.test.ts` is the project's canonical pattern. Other paths are silent skip-traps. Stable identifier: `plan_integration_test_path_unreachable`.

## Additional inquebráveis that cap at 70 (SHIPPABLE_WITH_CAVEATS at most):

4. **Plan touches existing integration test files without listing them under "Existing integration tests this plan TOUCHES".** Hidden edits to existing suites are how regressions slip in. Stable identifier: `plan_existing_test_touch_undeclared`.
5. **Plan consumes existing `package.json#exports` subpaths without listing them under "Existing contracts consumed".** Cross-cycle visibility is lost. Stable identifier: `plan_contract_consumption_undeclared`.

## Soft cap (does not block; surfaces in the report)

6. **Plan declares the section but with EMPTY tables across all four sub-tables** (`Existing contracts consumed`, `Existing integration tests TOUCHED`, `NEW integration tests ADDED`, `NEW public contracts EXTENDED`). Likely a copy-paste skeleton with no real content. Stable identifier: `soft_floor_integration_tests_section_empty`. Cap 89.

## What the `## Integration Tests` section MUST contain

The canonical template lives in [`.claude/skills/to-plan/templates/plan-template.md § Integration Tests`](../skills/to-plan/templates/plan-template.md). Required structure:

```markdown
## Integration Tests

### Existing contracts consumed
| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/contract/chunk` | Chunk schema for output validation | R0.1 ADR D2 |
| `@usetheo/rag/loaders` | Consume LoadedChunk as input | R1.1 |

### Existing integration tests this plan TOUCHES
| Test file | What changes | Why |
|---|---|---|
| (none) | — | — |

### NEW integration tests this plan ADDS
| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| `tests/integration/chunkers/recursive-chunker.test.ts` | basic chunk, max_token guard, heading-aware boundary | `tests/integration/chunkers/fixtures/*.md` | (none — pure I/O) |

### NEW public contracts EXTENDED
| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/chunkers` | `src/chunkers/index.ts` | Public factory exports |

### Integration scenarios coverage matrix
| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | basic 1kB doc chunks within token budget | recursive-chunker.test.ts | `chunks_within_token_budget == 100%` |
```

The four sub-tables are each REQUIRED (use `(none)` row when honestly empty — empty all four triggers the soft cap).

## What the rule enforces (deterministic checker)

`.claude/skills/plan-confidence/scripts/check_integration_tests.py` validates:

1. Section `## Integration Tests` is present at H2 level.
2. All four required sub-table headers are present at H3 level.
3. Each sub-table has at least 2 lines (header + at least one data row OR `(none)`).
4. For sub-tables NEW integration tests / NEW public contracts: any path declared MUST match `tests/integration/**/*.test.ts` (vitest.integration.config.ts include glob) OR `src/**` (source root).
5. If the plan has `Files to edit` referencing files under `tests/integration/` NOT listed in "Existing integration tests TOUCHED" or "NEW integration tests ADDED" → cap 70 (`plan_existing_test_touch_undeclared`).
6. If the plan has `Files to edit` adding a NEW subpath to `package.json#exports` and that subpath isn't declared under "NEW public contracts EXTENDED" → cap 49 (`plan_contract_extension_undeclared`).

## Severity rubric (locked)

| Finding | Cap | Stable identifier |
|---|---|---|
| Plan `## Integration Tests` section missing | 49 (INVALID) | `plan_integration_tests_section_missing` |
| Plan extends `package.json#exports` without declaring it | 49 | `plan_contract_extension_undeclared` |
| Plan adds NEW test path violating vitest integration glob | 49 | `plan_integration_test_path_unreachable` |
| Plan touches existing integration tests without listing them | 70 | `plan_existing_test_touch_undeclared` |
| Plan consumes existing contracts without listing them | 70 | `plan_contract_consumption_undeclared` |
| Section present with all four sub-tables empty | 89 | `soft_floor_integration_tests_section_empty` |

## Grandfather clause

Plans created BEFORE this rule's effective date (2026-06-03) are grandfathered. The checker recognizes the marker:

```
<!-- INTEGRATION-TESTS-GRANDFATHER: <reason> -->
```

placed inside the plan body (typically right after the header). When present, ALL stable identifiers in this rule are suppressed for that plan. Use SPARINGLY — every new plan after 2026-06-03 MUST comply normally.

R1.1 (Multi-format Loaders) v1.1 is grandfathered as part of this rule's deployment because it shipped on 2026-06-02, before the rule existed.

## What it requires

1. **Score capping in `/plan-confidence`.** When the deterministic checker triggers an identifier, `/plan-confidence` caps the final score per the rubric above. Wired in `run_structural.py` alongside `check_dogfood_evolution.py`.
2. **Vocabulary lock.** The phrases "no integration tests" or "no contract impact" SHALL NOT appear in a plan without a corresponding `(none)` row in the relevant sub-table (so a human reviewer can read the table and confirm). Implicit absence is fabrication of clean state.
3. **Hard cap audit.** Every report MUST list all triggered identifiers in `hard_caps_triggered` with the stable identifiers above.
4. **No bypass flag.** `--force` / `--skip-integration-check` / `--accept-undeclared` SHALL NOT exist. The grandfather marker is the ONLY mechanism to suppress findings, and it requires explicit rationale.

## Why this rule cannot be bent

Three reasons:

1. **Cross-cycle visibility.** `/review` cannot audit "does the diff actually cover the public surface" without knowing what surface the plan claimed to touch. Implicit changes = silent breakage.
2. **CI honesty.** A test that SKIPS without anyone declaring "this test is out of scope for THIS plan" creates false-positive Dogfood gates. The R1.1 retrospective surfaced exactly this: 48 skipped pgvector tests in the Final Phase reported as "all green" when in fact they had not run.
3. **Forward planning.** R1.2 (Chunkers) consumes `@usetheo/rag/loaders` — a contract that ONLY exists because R1.1 shipped. Without an explicit declaration mechanism, every downstream plan would have to re-discover the contract surface by `grep`-ing `package.json` and reading source. That's manual and error-prone.

## When this rule may change

Only via explicit ADR signed by the project owner. Any PR that softens enforcement MUST:

1. Cite the ADR that justifies the change.
2. Document changes in the `## Severity rubric (locked)` section of this file.
3. Bump the corresponding script's tests + thresholds.
4. Surface the change in CHANGELOG.md under `Changed`.

PRs that **add** new inquebráveis (e.g., M2 future "every NEW public subpath must have a type test under `.test-d.ts`") follow the same process, but with lower burden — extending the contract is less load-bearing than weakening it.

## Related

- Skill: [`.claude/skills/plan-confidence/scripts/check_integration_tests.py`](../skills/plan-confidence/scripts/check_integration_tests.py)
- Template: [`.claude/skills/to-plan/templates/plan-template.md § Integration Tests`](../skills/to-plan/templates/plan-template.md)
- Upstream skill: [`.claude/skills/to-plan/SKILL.md § Step 0c`](../skills/to-plan/SKILL.md)
- Sibling rule consumer: [`.claude/skills/edge-case-plan/SKILL.md § Contracts + Integration checklist`](../skills/edge-case-plan/SKILL.md)
- Sibling golden rules: [`plan-confidence-golden-rule.md`](./plan-confidence-golden-rule.md), [`deps-audit-golden-rule.md`](./deps-audit-golden-rule.md)
- Inquebrável principles: [`/home/paulo/.claude/CLAUDE.md § 7`](file:///home/paulo/.claude/CLAUDE.md) (testes só funcionam se exercitarem comportamento real), § 13.5 (DIP — fronteira clara)
- R1.1 retrospective evidence: `.claude/knowledge-base/plans/r1-1-loaders-plan.md` (grandfathered)

## Log of changes to this file

| Date | Change | Rationale |
|---|---|---|
| 2026-06-02 | Rule created post R1.1 retrospective. Anchor: every plan MUST declare its contract surface + integration test coverage; the rule applies to plans whose first version lands on or after 2026-06-03. R1.1 grandfathered. | User-directed (95% confidence-gated) post-R1.1 implementation review. Two failure modes identified: silent contract drift + invisible test skip in Final Phase. |
