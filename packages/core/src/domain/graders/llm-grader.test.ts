import { describe, expect, it } from 'vitest';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { LlmProvider, LlmResponse, Message } from '../llm-providers/types.js';

import { GraderError } from './types.js';
import { createLlmGrader, GROUNDEDNESS_SYSTEM_PROMPT } from './llm-grader.js';
import { createStubGrader } from './stub-grader.js';

function chunk(text: string): ScoredChunk {
  return {
    id: 'chk_test001',
    text,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id: 'doc1',
    document_name: 'doc.md',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

/** Fake LlmProvider returning a fixed text; records the last messages + signal. */
function fakeLlm(text: string): { provider: LlmProvider; last: () => { messages: Message[]; signal?: AbortSignal } } {
  let last: { messages: Message[]; signal?: AbortSignal } = { messages: [] };
  const provider: LlmProvider = {
    generate(messages, opts): Promise<LlmResponse> {
      last = { messages, ...(opts?.signal ? { signal: opts.signal } : {}) };
      return Promise.resolve({ text, finishReason: 'stop' });
    },
  };
  return { provider, last: () => last };
}

describe('createLlmGrader (M0, ADR D1)', () => {
  it('test_llm_grader_returns_true_on_yes', async () => {
    const { provider } = fakeLlm('yes');
    const g = createLlmGrader(provider);
    expect(await g.gradeGroundedness('Paris is the capital', [chunk('France capital is Paris')])).toBe(true);
  });

  it('test_llm_grader_returns_false_on_no', async () => {
    const { provider } = fakeLlm('no');
    const g = createLlmGrader(provider);
    expect(await g.gradeGroundedness('The moon is cheese', [chunk('France capital is Paris')])).toBe(false);
  });

  it('test_llm_grader_parses_verbose_reply', async () => {
    const { provider } = fakeLlm('No, the answer is not supported by the facts.');
    const g = createLlmGrader(provider);
    expect(await g.gradeGroundedness('x', [chunk('y')])).toBe(false);
  });

  it('test_llm_grader_empty_chunks_is_not_grounded', async () => {
    let called = false;
    const provider: LlmProvider = {
      generate(): Promise<LlmResponse> {
        called = true;
        return Promise.resolve({ text: 'yes', finishReason: 'stop' });
      },
    };
    const g = createLlmGrader(provider);
    expect(await g.gradeGroundedness('anything', [])).toBe(false);
    expect(called).toBe(false); // no LLM call on empty chunks
  });

  it('test_llm_grader_throws_on_ungradeable_reply', async () => {
    const { provider } = fakeLlm('I cannot determine that.');
    const g = createLlmGrader(provider);
    await expect(g.gradeGroundedness('x', [chunk('y')])).rejects.toBeInstanceOf(GraderError);
  });

  it('test_llm_grader_anchors_verdict_avoids_buried_mismatch', async () => {
    // First-match-win would wrongly read the leading "yes"; the real verdict is the
    // anchored leading token. Anchored parse → "no, ..." → false.
    const { provider } = fakeLlm('no, the answer says yes but it is not grounded');
    const g = createLlmGrader(provider);
    expect(await g.gradeGroundedness('x', [chunk('y')])).toBe(false);
  });

  it('uses the verbatim groundedness system prompt + threads the signal', async () => {
    const { provider, last } = fakeLlm('yes');
    const g = createLlmGrader(provider);
    const ac = new AbortController();
    await g.gradeGroundedness('a', [chunk('b')], { signal: ac.signal });
    expect(last().messages[0]?.content).toBe(GROUNDEDNESS_SYSTEM_PROMPT);
    expect(last().signal).toBe(ac.signal);
  });

  it('threads the tenant on BOTH grader calls (review F-wire-3)', async () => {
    // The grader shares the LLM provider with the main completion, but resolved the
    // circuit key WITHOUT a tenant — so grading ran on the shared `openai:__unknown__`
    // circuit that any single noisy tenant can open, denying grading to everyone. Both
    // entry points are asserted: `gradeGroundedness` and `gradeRelevance` are separate
    // call sites and one was fixed independently of the other.
    const seen: (string | undefined)[] = [];
    const provider: LlmProvider = {
      generate: (_m, opts): Promise<LlmResponse> => {
        seen.push(opts?.workspaceId);
        return Promise.resolve({ text: 'yes', finishReason: 'stop' });
      },
    };
    const g = createLlmGrader(provider);

    await g.gradeGroundedness('a', [chunk('b')], { workspaceId: 'ws_tenant_a' });
    await g.gradeRelevance('q', [chunk('b')], { workspaceId: 'ws_tenant_a' });

    expect(seen).toEqual(['ws_tenant_a', 'ws_tenant_a']);
  });
});

describe('createStubGrader (M0)', () => {
  it('test_stub_grader_returns_configured_verdict', async () => {
    expect(await createStubGrader({ grounded: true }).gradeGroundedness('a', [chunk('b')])).toBe(true);
    expect(await createStubGrader({ grounded: false }).gradeGroundedness('a', [chunk('b')])).toBe(false);
  });

  it('follows a verdict sequence (ungrounded then grounded)', async () => {
    const g = createStubGrader({ sequence: [false, true] });
    expect(await g.gradeGroundedness('a', [chunk('b')])).toBe(false);
    expect(await g.gradeGroundedness('a', [chunk('b')])).toBe(true);
  });
});

describe('createLlmGrader.gradeRelevance (M1, ADR D1)', () => {
  it('test_grade_relevance_true_on_yes', async () => {
    const { provider } = fakeLlm('yes');
    const g = createLlmGrader(provider);
    expect(await g.gradeRelevance('capital of France', [chunk("France's capital is Paris")])).toBe(true);
  });

  it('test_grade_relevance_false_on_no', async () => {
    const { provider } = fakeLlm('no');
    const g = createLlmGrader(provider);
    expect(await g.gradeRelevance('capital of France', [chunk('the moon is made of cheese')])).toBe(false);
  });

  it('test_grade_relevance_empty_chunks_false', async () => {
    let called = false;
    const provider = {
      generate: () => {
        called = true;
        return Promise.resolve({ text: 'yes', finishReason: 'stop' as const });
      },
    };
    const g = createLlmGrader(provider);
    expect(await g.gradeRelevance('q', [])).toBe(false);
    expect(called).toBe(false);
  });

  it('test_grade_relevance_anchored_parse', async () => {
    const { provider } = fakeLlm('no, although one doc mentions yes in passing');
    const g = createLlmGrader(provider);
    expect(await g.gradeRelevance('q', [chunk('y')])).toBe(false);
  });

  it('test_grade_relevance_throws_on_ungradeable', async () => {
    const { provider } = fakeLlm('hard to say');
    const g = createLlmGrader(provider);
    await expect(g.gradeRelevance('q', [chunk('y')])).rejects.toBeInstanceOf(GraderError);
  });
});

describe('createStubGrader.gradeRelevance (M1)', () => {
  it('test_stub_grade_relevance_configurable', async () => {
    expect(await createStubGrader({ relevant: false }).gradeRelevance('q', [chunk('y')])).toBe(false);
    expect(await createStubGrader({ relevant: true }).gradeRelevance('q', [chunk('y')])).toBe(true);
  });
  it('empty chunks → false', async () => {
    expect(await createStubGrader({ relevant: true }).gradeRelevance('q', [])).toBe(false);
  });
});
