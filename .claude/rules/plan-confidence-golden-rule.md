# Plan-Confidence Golden Rule (INQUEBRÁVEL) — TEMPLATE

> **INQUEBRÁVEL — 95% Confidence Gate**
>
> NÃO FAÇA NADA SE NÃO TIVER 95% DE CONFIANÇA.
> SEMPRE QUE PRECISAR DE UMA DECISÃO DO USUÁRIO, APRESENTE
> OPÇÕES PARA ELE ESCOLHER.
>
> Ver `/home/paulo/.claude/CLAUDE.md` § 1 (Confiança de 95%).

> Copy this file to `.claude/rules/plan-confidence-golden-rule.md` in your project.

**Source of truth for the `/plan-confidence` skill's most important contract.**

## The Rule

**A plan is INVALID and CANNOT produce a SHIPPABLE verdict when:**

1. Coverage Matrix < 100% (gaps not mapped to tasks)
2. At least one fabricated citation (file/symbol pointed to in `Evidence:` does not exist in the repo) — *M3, future*

This is NOT a guideline. It is a constraint enforced by the skill itself.
The skill SHALL fail-closed when an unbreakable rule is violated.

## What it requires

1. **Score capping.** Final score is capped at 49 when any unbreakable rule is violated — regardless of how high the weighted_avg would be.
2. **Mandatory verdict.** The returned verdict is `INVALID`, not `SHIPPABLE_WITH_CAVEATS` or any other band.
3. **Vocabulary lock.** The word "shippable" SHALL NOT appear in the report (unqualified) when the score is capped.
4. **Hard cap audit.** JSON output MUST list all triggered caps in `hard_caps_triggered` with stable identifiers (e.g., `"coverage_lt_100"`, `"adr_without_alternatives"`).
5. **Visual rendering.** When capped, the INVALID band appears in red (terminal with color; plain `[INVALID]` when no color).

## Why this rule exists

The SOTA literature documents that ~57% of citations in LLM systems are post-rationalizations (Wallat et al. 2024, `arXiv:2412.18004`). The model decides first and cites later. Without unbreakable hard caps, a plan with incomplete Coverage Matrix or fabricated citations can score high via composition (other dimensions perfect mask structural failure).

The lesson: **tests passing ≠ system works.** Applied to planning: **average scores ≠ implementable plan.** A plan with coverage gaps or fabricated claims will produce production bugs even if 90% of other checks are green.

The rule closes this gap by forcing minimum structural state PRESENT before the aggregate matters.

## Rules that cannot be bent

| Rule | Enforcement |
|---|---|
| Coverage Matrix present and 100% | M2 — `run_structural.py` via `check_coverage_matrix.py` |
| Fabricated citation → score ≤ 49 | M3 (future) — SAFE adapted to `ripgrep + tree-sitter + read_file` |
| ADR without alternatives in Rationale → score ≤ 70 | M2 — `check_adr_completeness.py` |
| Bug-fix task without TDD RED-GREEN-REFACTOR → score ≤ 70 | M2 — `check_tdd_in_bugfix.py` |
| `--skip-checks` flag does not exist and SHALL NOT be added | Constructor invariant in `run_structural.py` |
| Score capped MUST appear marked in the report | Rendering rule |
| `hard_caps_triggered` list MUST be non-empty when verdict==INVALID | JSON schema invariant |
| Renormalization (D8) does NOT bypass hard caps | `final_score_after_caps = min(weighted_avg, smallest_active_cap)` |
| `/deps-audit` returns FAIL_INSECURE → score ≤ 49 (CVE in declared dep) | v1.1 (2026-05-22) — wired via `run_structural.py` `--invoke-deps-audit` (planned downstream — see `cycle-plan.md` v1.1 § Downstream changes) |
| `/code-quality` returns FAIL_HARD → score ≤ 49 (unallowlisted dead code OR fabricated symbol) | v1.2 (2026-05-22) — wired via `run_structural.py::_invoke_code_quality()` extension. Stable identifiers: `dead_code_unallowlisted_{python\|typescript\|rust\|go}`, `symbol_fabrication_{python\|typescript\|rust\|go}`, `allowlist_malformed_entry`. |
| Plan missing `## Integration Tests` section → score ≤ 49 | v1.3 (2026-06-02) — wired via `run_structural.py` → `check_integration_tests.py`. Stable identifier: `plan_integration_tests_section_missing`. Grandfather marker `<!-- INTEGRATION-TESTS-GRANDFATHER: <reason> -->` suppresses for pre-2026-06-03 plans only. See [`contracts-and-integration-tests-golden-rule.md`](./contracts-and-integration-tests-golden-rule.md). |
| Plan extends `package.json#exports` without declaring it → score ≤ 49 | v1.3 (2026-06-02) — same wiring. Stable identifier: `plan_contract_extension_undeclared`. |
| Plan declares NEW integration test path outside vitest glob → score ≤ 49 | v1.3 (2026-06-02). Stable identifier: `plan_integration_test_path_unreachable`. |
| Plan touches existing integration tests without listing them → score ≤ 70 | v1.3 (2026-06-02). Stable identifier: `plan_existing_test_touch_undeclared`. |
| Plan consumes existing `@usetheo/rag/*` contracts without listing them → score ≤ 70 | v1.3 (2026-06-02). Stable identifier: `plan_contract_consumption_undeclared`. |

## Soft caps (added Phase 2.8)

These caps DO NOT INVALIDATE the plan; they cap at SHIPPABLE_WITH_CAVEATS (≤ 89). Plans can still be implemented, but downstream cycles surface the warning.

| Soft cap | Cap | Trigger | How to clear |
|---|---|---|---|
| `missing_dogfood_evolution` | 89 | Plan has no `## Dogfood Evolution` section (or it is missing required fields: `metric_name`, `target_value`, `validation_command`, `evidence_path`, `severity`). | Add the section using the canonical structure in `core/skills/to-plan/templates/plan-template.md § Dogfood Evolution`. Bootstrap slices may declare `opt_out: <rationale>`. |
| `soft_floor_integration_tests_section_empty` | 89 | Plan has `## Integration Tests` section but ALL four sub-tables are empty / placeholder-only. Likely a copy-paste skeleton with no real content. | Populate at least one of the four sub-tables (`Existing contracts consumed`, `Existing integration tests TOUCHED`, `NEW integration tests ADDED`, `NEW public contracts EXTENDED`) with real rows; use literal `(none)` row only when honestly empty. |

The `missing_compaction_boundary` soft cap was REMOVED on 2026-06-01 — Compaction Boundary is now purely optional. See [`discover-blueprint-golden-rule.md`](./discover-blueprint-golden-rule.md) § "Compaction Boundary — OPTIONAL".

The detector for `missing_dogfood_evolution` lives in `plan-confidence/scripts/check_dogfood_evolution.py` and is wired into `run_structural.py` (Phase 2.8.1 — DONE). It emits the stable cap identifier `soft_floor_missing_dogfood_evolution` in `hard_caps_triggered` when triggered. `/dogfood-validate` (invoked between `/implement` and `/review`) is the runtime gate that exercises the contract.

## When this rule may change

Only via explicit ADR signed by the project owner. Any PR that softens enforcement MUST:

1. Cite the ADR that justifies the change.
2. Document what changes in the `## Rules that cannot be bent` section of this file.
3. Bump `plan-confidence-thresholds.txt` reference to the new ADR.
4. Add log entry with date and reason.

PRs that **add** new hard caps (e.g., M3 activates "fabricated citation") follow the same process, but with lower burden (extending, not softening).

## Related

- Skill: `.claude/skills/plan-confidence/SKILL.md`
- Thresholds: `.claude/rules/plan-confidence-thresholds.txt`
- Allowlist: `.claude/rules/plan-confidence-allowlist.txt`
- Defaults (fallback): `.claude/skills/plan-confidence/defaults/`
- Sibling golden rules consumed at runtime: [`deps-audit-golden-rule.md`](./deps-audit-golden-rule.md), [`code-quality-golden-rule.md`](./code-quality-golden-rule.md)

## Log of changes

| Date | Change | Authorized by |
|---|---|---|
| 2026-05-22 | Extension: added `/deps-audit` (v1.1) + `/code-quality` (v1.2) verdict consumption rows to `## Rules that cannot be bent`. Extension (not softening) per the policy in `## When this rule may change`. Sibling golden rules added to `## Related`. | Project owner via explicit approval. |
| 2026-06-02 | Extension v1.3: added 5 stable identifiers from the new `contracts-and-integration-tests-golden-rule.md`. Hard caps: `plan_integration_tests_section_missing`, `plan_contract_extension_undeclared`, `plan_integration_test_path_unreachable` (cap 49); `plan_existing_test_touch_undeclared`, `plan_contract_consumption_undeclared` (cap 70). Soft cap: `soft_floor_integration_tests_section_empty` (cap 89). Grandfather marker `<!-- INTEGRATION-TESTS-GRANDFATHER: <reason> -->` recognised for pre-2026-06-03 plans. Wired via `check_integration_tests.py` in `run_structural.py`. R1.1 plan grandfathered as part of this rule's deployment. | Project owner via 95% confidence gate (post-R1.1 retrospective; HARD CAP + deterministic checker chosen via AskUserQuestion). |
