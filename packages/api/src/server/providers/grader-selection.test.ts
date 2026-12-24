import { describe, expect, it } from 'vitest';

import type { Grader } from 'looprag-core/graders';
import type { LlmProvider, LlmResponse } from 'looprag-core/llm-providers';

import { selectGrader } from './grader-selection.js';

const fakeLlm: LlmProvider = {
  generate: (): Promise<LlmResponse> => Promise.resolve({ text: 'yes', finishReason: 'stop' }),
};

describe('selectGrader (M0)', () => {
  it('test_select_grader_explicit_wins', () => {
    const explicit: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => Promise.resolve(true),
    };
    expect(selectGrader({ explicit, llmProvider: fakeLlm })).toBe(explicit);
  });

  it('test_select_grader_default_builds_llm_grader', () => {
    const g = selectGrader({ llmProvider: fakeLlm });
    expect(g).toBeDefined();
    expect(typeof g!.gradeGroundedness).toBe('function');
  });

  it.each([
    ['gpt-4.1-mini on OpenAI', {}, 'gpt-4.1-mini'],
    ['the default of the provider on Anthropic', { LOOPRAG_LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }, undefined],
    ['gpt-4.1-mini when the key of Anthropic is missing', { LOOPRAG_LLM_PROVIDER: 'anthropic' }, 'gpt-4.1-mini'],
    ['the model of the deployment', { LOOPRAG_GRADER_MODEL: 'gpt-4o' }, 'gpt-4o'],
    ['gpt-4.1-mini when the variable is empty', { LOOPRAG_GRADER_MODEL: '' }, 'gpt-4.1-mini'],
  ])('checks the answer with %s (#400)', async (_name, env, model) => {
    const models: unknown[] = [];
    const llmProvider: LlmProvider = {
      generate: (_messages, opts) => {
        models.push(opts?.model);
        return Promise.resolve({ text: 'Verdict: yes', finishReason: 'stop' });
      },
    };
    const passage = { text: 'fact' } as Parameters<Grader['gradeGroundedness']>[1][number];
    await selectGrader({ llmProvider, env })!.gradeGroundedness('a', [passage]);
    await selectGrader({ llmProvider, env })!.gradeRelevance('q', [passage]);
    // Only the check of the answer changes model.
    expect(models).toEqual([model, undefined]);
  });

  it('returns undefined when no explicit grader and no llmProvider', () => {
    expect(selectGrader({})).toBeUndefined();
  });
});
