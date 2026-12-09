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

  it('returns undefined when no explicit grader and no llmProvider', () => {
    expect(selectGrader({})).toBeUndefined();
  });
});
