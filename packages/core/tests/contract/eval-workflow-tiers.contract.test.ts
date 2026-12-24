/**
 * M10 T4.1: locks the tier split of `eval.yml`.
 *
 * ── Why a test, and not trust in the YAML comment ───────────────────────────────────
 * ADR D5 decided that the deterministic tier gates PRs and the judge tier does not. That decision
 * lives today in two `if:` lines and a comment. A future refactor that "simplified" the
 * workflow would bring token cost and non-determinism back to the PR critical path, and
 * the first spurious failure would make someone turn the whole gate off.
 *
 * This test is what stops that from happening in silence. It asserts the **contract**, not
 * the formatting: which triggers exist, and which job may see them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const WORKFLOW = join(__dirname, '..', '..', '..', '..', '.github', 'workflows', 'eval.yml');

function workflow(): string {
  return readFileSync(WORKFLOW, 'utf8');
}

describe('tier split of eval.yml (M10 T4.1, ADR D5)', () => {
  it('test_workflow_is_active_and_no_longer_reference', () => {
    // The file existing under this name IS the activation: a `.reference` is not parsed.
    expect(() => workflow()).not.toThrow();
  });

  it('test_deterministic_job_references_no_llm_secret', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // If the PR tier starts requiring a key, it stops being cheap and deterministic,
    // and becomes again the kind of gate the references excluded from CI (0/14 and 0/8).
    expect(det).not.toMatch(/OPENAI_API_KEY/u);
    expect(det).not.toMatch(/secrets\./u);
  });

  it('test_deterministic_job_starts_no_database', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // EC-9: "no key" is not the same as "no cost". A Postgres service container on the
    // PR critical path is cost and flake surface this tier must not have.
    expect(det).not.toMatch(/services:/u);
    expect(det).not.toMatch(/pgvector/u);
  });

  it('measures with the real embedder in the scheduled tier', () => {
    const yml = workflow();
    const step = yml.slice(yml.indexOf('measured tier (real LLM)'), yml.indexOf('no key configured'));

    expect(step).toMatch(/LOOPRAG_EVAL_EMBEDDER: openai/u);
  });

  it('test_judge_job_does_not_fire_on_pull_request', () => {
    const yml = workflow();
    const judge = yml.slice(yml.indexOf('  judge:'));

    // The guard lives in the `if:` on `github.event_name`, not only in the absence of the trigger:
    // that way the intent stays IN THE FILE, and adding `pull_request` later is not enough to
    // bring the cost back.
    expect(judge).toMatch(/github\.event_name == 'schedule'/u);
    expect(judge).toMatch(/github\.event_name == 'workflow_dispatch'/u);
  });

  it('test_missing_key_warns_instead_of_passing_silently', () => {
    const yml = workflow();

    // A tier that skips without saying anything is indistinguishable from one that passed: exactly the
    // defect of #183 in a new form.
    expect(yml).toMatch(/::warning::OPENAI_API_KEY is missing/u);
  });

  it('test_PR_gate_runs_the_golden_set_contract', () => {
    const yml = workflow();
    const det = yml.slice(yml.indexOf('  deterministic:'), yml.indexOf('  judge:'));

    // Without this, the versioned golden set could rot with nobody noticing until the next
    // measurement, and the next measurement is exactly when you do not want to find out.
    expect(det).toMatch(/pnpm --filter looprag-core test/u);
  });
});
