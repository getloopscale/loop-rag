/**
 * Single source of truth for the 8 EXACT test titles tracked by the R1.4.x
 * dogfood gate (`retrievers_hardening_gates_passed`).
 *
 * EC-2 absorbed: declaring titles ONCE here and importing into:
 *  (a) each of the 7 source test files (used in their `it(scenarioTitles.X, ...)`
 *      invocations)
 *  (b) the `zzz-hardening-aggregator.test.ts` (which intersects
 *      `passed_titles[]` against `Object.values(SCENARIO_TITLES)`)
 *
 * makes naming-drift a TypeScript compile error rather than a runtime
 * regex mismatch (R1.3 dogfood gate had silent drift; R1.4.x prevents it
 * structurally per plan T4.1 EC-2 absorption).
 *
 * Plan v1.1 § Phase 4 T4.1 Deep Dive table is the only place these strings
 * may be edited. Bump the locked table + this constant + the bash script
 * regex set in lockstep.
 */

export const SCENARIO_TITLES = {
  T0_1_default_tokenizer_dispose_chains: 'T0.1 default_tokenizer_dispose_chains',
  T0_1_injected_tokenizer_lifecycle_not_disposed:
    'T0.1 injected_tokenizer_lifecycle_not_disposed',
  T0_2_wraps_raw_tokenizer_error_in_embedder_error:
    'T0.2 wraps_raw_tokenizer_error_in_embedder_error',
  T0_3_oversized_txt_exists_and_exceeds_safety_margin:
    'T0.3 oversized_txt_exists_and_exceeds_safety_margin',
  T1_1_filter_composer_resolves_at_public_path:
    'T1.1 filter_composer_resolves_at_public_path',
  T2_1_ParamBuilder_bind_returns_placeholder_and_pushes_value:
    'T2.1 ParamBuilder_bind_returns_placeholder_and_pushes_value',
  T2_2_rerank_undefined_does_not_throw: 'T2.2 rerank_undefined_does_not_throw',
  T3_1_integration_filter_gt_real_pgvector:
    'T3.1 integration_filter_gt_real_pgvector',
} as const;

export const LOCKED_TITLES = Object.values(SCENARIO_TITLES);

export type ScenarioTitleKey = keyof typeof SCENARIO_TITLES;
export type ScenarioTitle = (typeof SCENARIO_TITLES)[ScenarioTitleKey];
