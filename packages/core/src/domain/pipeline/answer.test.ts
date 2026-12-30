import { describe, expect, it, vi } from 'vitest';

import { BreakerOpenError } from '../resilience/index.js';

import { EVIDENCE_PROMPT } from './_internal/evidence.js';
import { answerImpl } from './answer.js';
import { PipelineError } from './types.js';
import { LlmProviderError } from '../llm-providers/types.js';
import type { GenerateOptions, LlmProvider, LlmResponse, Message } from '../llm-providers/types.js';
import type { Retriever } from '../retrievers/types.js';
import type { ScoredChunk } from 'looprag-contract/chunk';
import type { Chunker } from '../chunkers/types.js';
import type { Embedder } from '../embedders/types.js';
import type { Loader } from '../loaders/types.js';
import type { Pool } from 'pg';

function makeChunk(idSuffix: string, text: string): ScoredChunk {
  return {
    id: `chk_${idSuffix.padStart(24, 'a')}`,
    text,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id: 'doc_xxxxxxxxxxxxxxxxxxxxxxxx',
    document_name: 'sample.txt',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

function makeRetriever(chunks: ScoredChunk[]): Retriever {
  return { retrieve: () => Promise.resolve(chunks) };
}

function makeLlm(text: string): LlmProvider {
  return {
    generate: (): Promise<LlmResponse> =>
      Promise.resolve({ text, finishReason: 'stop' as const }),
  };
}

/** The reply to the step that chooses the passages, so that a fake can plan only the answers. */
const choiceOf = (messages: Message[]): LlmResponse | undefined =>
  messages[0]?.content === EVIDENCE_PROMPT ? { text: 'USE: 1234567', finishReason: 'stop' } : undefined;

function makeDeps(retriever: Retriever, llm: LlmProvider) {
  return {
    pool: { query: () => Promise.resolve({ rows: [] }) } as unknown as Pool,
    loader: { load: async function* (): AsyncGenerator<never, void, void> {} } as unknown as Loader<unknown>,
    chunker: { chunk: async function* (): AsyncGenerator<never, void, void> {} } as unknown as Chunker<unknown>,
    embedder: {
      provider: 'stub',
      model: 'stub',
      embed: () => Promise.resolve([]),
      embedBatch: () => Promise.resolve([]),
    } as Embedder,
    retriever,
    llmProvider: llm,
  };
}

describe('answerImpl (R1.5 T3.4)', () => {
  it('answer_returns_R0_1_Answer_schema_compliant', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const r = await answerImpl(
      makeDeps(makeRetriever([chunk]), makeLlm('See [1234567].')),
      'q',
    );
    expect(r.id).toMatch(/^ans_/);
    expect(r.status).toBe('completed');
    expect(r.trace_id).toMatch(/^trc_/);
    expect(typeof r.created_at).toBe('string');
    expect(typeof r.updated_at).toBe('string');
  });

  it('answer_includes_retrieved_chunks_in_response', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const r = await answerImpl(
      makeDeps(makeRetriever([chunk]), makeLlm('[1234567]')),
      'q',
    );
    expect(r.retrieved_chunks).toHaveLength(1);
    expect(r.retrieved_chunks?.[0]?.id).toBe(chunk.id);
  });

  it('answer_extracts_citations_from_LLM_emission', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const r = await answerImpl(
      makeDeps(makeRetriever([chunk]), makeLlm('See [1234567].')),
      'q',
    );
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]?.chunk_id).toBe(chunk.id);
  });

  it('answer_citations_0_chunk_id_matches_top_1_chunk_Goal_SMART_c', async () => {
    const chunks = [makeChunk('abc1234', 'top1'), makeChunk('def5678', 'top2')];
    const r = await answerImpl(
      makeDeps(makeRetriever(chunks), makeLlm('Per [abc1234] and [def5678].')),
      'q',
    );
    expect(r.citations[0]?.chunk_id).toBe(chunks[0]!.id);
  });

  it('answer_handles_zero_chunks_returns_empty_citations_no_throw', async () => {
    const r = await answerImpl(makeDeps(makeRetriever([]), makeLlm('answer')), 'q');
    expect(r.citations).toEqual([]);
    expect(r.retrieved_chunks).toEqual([]);
  });

  it('answer_propagates_LlmProviderError_unwrapped', async () => {
    const llmErr = new LlmProviderError('upstream');
    const llm: LlmProvider = { generate: () => Promise.reject(llmErr) };
    await expect(
      answerImpl(makeDeps(makeRetriever([makeChunk('1234567', 'fact')]), llm), 'q'),
    ).rejects.toBe(llmErr);
  });

  it('answer_propagates_PipelineError_from_query_unwrapped', async () => {
    await expect(
      answerImpl(makeDeps(makeRetriever([makeChunk('1234567', 'fact')]), makeLlm('x')), ''),
    ).rejects.toBeInstanceOf(PipelineError);
  });

  it('answer_uses_AbortSignal_through_llmProvider', async () => {
    let capturedOpts: unknown;
    const llm: LlmProvider = {
      generate: (_msgs: Message[], opts?: unknown) => {
        capturedOpts = opts;
        return Promise.resolve({ text: '', finishReason: 'stop' as const });
      },
    };
    const controller = new AbortController();
    await answerImpl(makeDeps(makeRetriever([makeChunk('1234567', 'fact')]), llm), 'q', { signal: controller.signal });
    expect((capturedOpts as { signal?: AbortSignal } | undefined)?.signal).toBe(controller.signal);
  });

  it('answer_validates_against_AnswerSchema_eager_Unbreakable_Rule_1', async () => {
    // Pass an LLM that returns a value that would still produce a schema-
    // compliant Answer; the test ensures the parse() boundary is exercised
    // (covered transitively by the success path).
    const r = await answerImpl(makeDeps(makeRetriever([makeChunk('1234567', 'fact')]), makeLlm('ok')), 'q');
    expect(r.status).toBe('completed');
    expect(r.answer).toBe('ok');
  });

  it('says whether the answer cites a passage (#362)', async () => {
    const ask = (text: string) => answerImpl(makeDeps(makeRetriever([makeChunk('1234567', 'fact')]), makeLlm(text)), 'q');
    expect((await ask('It is so [1234567].')).has_sources).toBe(true);
    expect((await ask('It is so.')).has_sources).toBe(false);
  });

  it('answer_deterministic_with_stub_llm_provider_3_consecutive_runs', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const deps = makeDeps(makeRetriever([chunk]), makeLlm('[1234567] fact'));
    const r1 = await answerImpl(deps, 'q');
    const r2 = await answerImpl(deps, 'q');
    const r3 = await answerImpl(deps, 'q');
    // ID + timestamps differ, but answer text + citation chunk_id are
    // deterministic across runs
    expect(r1.answer).toBe(r2.answer);
    expect(r2.answer).toBe(r3.answer);
    expect(r1.citations[0]?.chunk_id).toBe(r2.citations[0]?.chunk_id);
    expect(r2.citations[0]?.chunk_id).toBe(r3.citations[0]?.chunk_id);
  });

  it('EC-4: answer_returns_empty_citations_when_llm_ignores_markers_in_non_empty_corpus', async () => {
    const chunks = [makeChunk('1234567', 'fact1'), makeChunk('abcdefg', 'fact2')];
    // LLM ignores marker instruction — emits prose with NO [shortId] markers
    const noMarkerLlm = makeLlm('plain answer without any markers at all.');
    const r = await answerImpl(makeDeps(makeRetriever(chunks), noMarkerLlm), 'q');
    expect(r.answer).toBe('plain answer without any markers at all.');
    expect(r.citations).toEqual([]);
    expect(r.retrieved_chunks).toHaveLength(2);
  });

  it('EC-9: answer_trace_id_matches_IdSchema_trc_prefix', async () => {
    const r = await answerImpl(makeDeps(makeRetriever([]), makeLlm('x')), 'q');
    expect(r.trace_id).toMatch(/^trc_[a-z0-9]{20,}$/);
  });
});

describe('answerImpl self-check (M0 self-rag-self-check)', () => {
  function makeSeqLlm(texts: string[]): { llm: LlmProvider; calls: () => Message[][] } {
    const calls: Message[][] = [];
    let i = 0;
    const llm: LlmProvider = {
      generate: (messages: Message[]): Promise<LlmResponse> => {
        const choice = choiceOf(messages);
        if (choice !== undefined) return Promise.resolve(choice);
        calls.push(messages);
        const text = texts[Math.min(i, texts.length - 1)]!;
        i += 1;
        return Promise.resolve({ text, finishReason: 'stop' as const });
      },
    };
    return { llm, calls: () => calls };
  }
  function depsWithGrader(
    retriever: Retriever,
    llm: LlmProvider,
    grader: { gradeGroundedness: (...a: never[]) => Promise<boolean> },
  ) {
    return { ...makeDeps(retriever, llm), grader } as Parameters<typeof answerImpl>[0];
  }

  it('test_self_check_grounded_sets_confidence_high', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const { llm, calls } = makeSeqLlm(['See [1234567].']);
    const grader = { gradeGroundedness: () => Promise.resolve(true) };
    const r = await answerImpl(depsWithGrader(makeRetriever([chunk]), llm, grader), 'q', {
      self_check: true,
    });
    expect(r.confidence).toBe('high');
    expect(calls().length).toBe(1); // no regen
  });

  it('gives the question to the grader, for the first answer and the second (#400)', async () => {
    const { llm } = makeSeqLlm(['first', 'second']);
    const questions: unknown[] = [];
    const grader = {
      gradeGroundedness: (_answer: string, _chunks: unknown, opts: { question?: string }) => {
        questions.push(opts.question);
        return Promise.resolve(false);
      },
    };
    await answerImpl(depsWithGrader(makeRetriever([makeChunk('1234567', 'fact')]), llm, grader), 'When am I paid?', {
      self_check: true,
    });
    expect(questions).toEqual(['When am I paid?', 'When am I paid?']);
  });

  it('test_self_check_ungrounded_then_grounded_sets_medium', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const { llm, calls } = makeSeqLlm(['first ungrounded', 'regen grounded [1234567]']);
    let n = 0;
    const grader = { gradeGroundedness: () => Promise.resolve(n++ === 1) }; // no, then yes
    const r = await answerImpl(depsWithGrader(makeRetriever([chunk]), llm, grader), 'q', {
      self_check: true,
    });
    expect(r.confidence).toBe('medium');
    expect(r.answer).toBe('regen grounded [1234567]'); // regenerated text used
    expect(calls().length).toBe(2); // exactly one regen
  });

  it('test_self_check_regen_uses_corrective_instruction', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const { llm, calls } = makeSeqLlm(['ungrounded', 'regen']);
    let n = 0;
    const grader = { gradeGroundedness: () => Promise.resolve(n++ === 1) };
    await answerImpl(depsWithGrader(makeRetriever([chunk]), llm, grader), 'q', { self_check: true });
    const regenMessages = calls()[1]!;
    expect(regenMessages.some((m) => m.content.includes('omit anything unsupported'))).toBe(true);
  });

  it('test_self_check_regen_reextracts_citations', async () => {
    const chunk = makeChunk('1234567', 'fact');
    // first gen cites nothing; regen cites the chunk → citations must reflect regen
    const { llm } = makeSeqLlm(['no markers here', 'now grounded [1234567]']);
    let n = 0;
    const grader = { gradeGroundedness: () => Promise.resolve(n++ === 1) };
    const r = await answerImpl(depsWithGrader(makeRetriever([chunk]), llm, grader), 'q', {
      self_check: true,
    });
    expect(r.answer).toBe('now grounded [1234567]');
    expect(r.citations.length).toBe(1); // re-extracted from regen text
  });

  it('test_self_check_ungrounded_at_limit_sets_low', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const { llm, calls } = makeSeqLlm(['bad', 'still bad']);
    const grader = { gradeGroundedness: () => Promise.resolve(false) }; // always no
    const r = await answerImpl(depsWithGrader(makeRetriever([chunk]), llm, grader), 'q', {
      self_check: true,
    });
    expect(r.confidence).toBe('low');
    expect(calls().length).toBe(2); // exactly one regen, then give up
  });

  it('test_self_check_grader_throws_is_failsoft', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const grader = { gradeGroundedness: () => Promise.reject(new Error('grader down')) };
    const r = await answerImpl(
      depsWithGrader(makeRetriever([chunk]), makeLlm('See [1234567].'), grader),
      'q',
      { self_check: true },
    );
    expect(r.confidence).toBeUndefined(); // fail-soft: no confidence, no throw
    expect(r.status).toBe('completed');
  });

  it('test_self_check_off_is_unchanged', async () => {
    const chunk = makeChunk('1234567', 'fact');
    let graderCalled = false;
    const grader = {
      gradeGroundedness: () => {
        graderCalled = true;
        return Promise.resolve(true);
      },
    };
    const r = await answerImpl(
      depsWithGrader(makeRetriever([chunk]), makeLlm('See [1234567].'), grader),
      'q',
    );
    expect(r.confidence).toBeUndefined();
    expect(graderCalled).toBe(false); // grader never called when self_check off
  });
});

describe('answerImpl self-check failure scenarios (M0)', () => {
  function depsG(
    retriever: Retriever,
    llm: LlmProvider,
    grader: { gradeGroundedness: (...a: never[]) => Promise<boolean> },
  ) {
    return { ...makeDeps(retriever, llm), grader } as Parameters<typeof answerImpl>[0];
  }

  it('test_self_check_regen_generate_throws_is_failsoft', async () => {
    const chunk = makeChunk('1234567', 'fact');
    let n = 0;
    const llm: LlmProvider = {
      generate: (messages) => {
        const choice = choiceOf(messages);
        if (choice !== undefined) return Promise.resolve(choice);
        return n++ === 0
          ? Promise.resolve({ text: 'first ungrounded', finishReason: 'stop' as const })
          : Promise.reject(new Error('regen LLM down'));
      },
    };
    const grader = { gradeGroundedness: () => Promise.resolve(false) }; // ungrounded → triggers regen
    const r = await answerImpl(depsG(makeRetriever([chunk]), llm, grader), 'q', { self_check: true });
    expect(r.status).toBe('completed'); // no crash
    expect(r.answer).toBe('first ungrounded'); // first answer kept
    expect(r.confidence).toBeUndefined(); // fail-soft
  });

  it('test_self_check_abort_rejects_not_swallowed', async () => {
    const chunk = makeChunk('1234567', 'fact');
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const grader = { gradeGroundedness: () => Promise.reject(abortErr) };
    // Abort during the grader call must REJECT (not return a confidence-less answer).
    await expect(
      answerImpl(depsG(makeRetriever([chunk]), makeLlm('[1234567]'), grader), 'q', {
        self_check: true,
      }),
    ).rejects.toBeDefined();
  });
});

describe('answerImpl corrective (M1 crag-corrective)', () => {
  function queryAwareRetriever(map: Record<string, ScoredChunk[]>): Retriever {
    return { retrieve: (p: { query: string }) => Promise.resolve(map[p.query] ?? []) };
  }
  function depsCorrective(
    retriever: Retriever,
    grader: { gradeGroundedness: (...a: never[]) => Promise<boolean>; gradeRelevance: (...a: never[]) => Promise<boolean> },
    rewriter: { rewrite: (...a: never[]) => Promise<string> },
  ) {
    return { ...makeDeps(retriever, makeLlm('answer [1234567]')), grader, rewriter } as Parameters<typeof answerImpl>[0];
  }

  it('test_answer_corrective_rewrites_when_irrelevant', async () => {
    const better = makeChunk('7654321', 'better fact');
    const retriever = queryAwareRetriever({ q: [makeChunk('1234567', 'irrelevant')], 'better q': [better] });
    const grader = { gradeGroundedness: () => Promise.resolve(true), gradeRelevance: () => Promise.resolve(false) };
    const rewriter = { rewrite: () => Promise.resolve('better q') };
    const r = await answerImpl(depsCorrective(retriever, grader, rewriter), 'q', { corrective: true });
    expect(r.retrieved_chunks).toEqual([better]); // answer built from re-retrieved chunks
  });

  it('test_answer_corrective_off_unchanged', async () => {
    const orig = makeChunk('1234567', 'fact');
    const retriever = queryAwareRetriever({ q: [orig] });
    let graded = false;
    const grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => { graded = true; return Promise.resolve(false); },
    };
    const r = await answerImpl(depsCorrective(retriever, grader, { rewrite: () => Promise.resolve('x') }), 'q');
    expect(r.retrieved_chunks).toEqual([orig]);
    expect(graded).toBe(false); // corrective off → no grading
  });

  it('test_answer_corrective_composes_with_self_check', async () => {
    const better = makeChunk('7654321', 'better');
    const retriever = queryAwareRetriever({ q: [makeChunk('1234567', 'bad')], 'better q': [better] });
    const grader = { gradeGroundedness: () => Promise.resolve(true), gradeRelevance: () => Promise.resolve(false) };
    const rewriter = { rewrite: () => Promise.resolve('better q') };
    const r = await answerImpl(depsCorrective(retriever, grader, rewriter), 'q', {
      corrective: true,
      self_check: true,
    });
    expect(r.retrieved_chunks).toEqual([better]); // corrective fixed retrieval
    expect(r.confidence).toBe('high'); // self_check graded the corrected answer
  });
});

describe('answerImpl M5 — token usage ledger', () => {
  it('test_answer_carries_usage_when_provider_returns_it', async () => {
    const llm: LlmProvider = {
      generate: (): Promise<LlmResponse> =>
        Promise.resolve({
          text: 'grounded answer',
          finishReason: 'stop' as const,
          usage: { promptTokens: 12, completionTokens: 7, totalTokens: 19 },
        }),
    };
    const deps = makeDeps(makeRetriever([makeChunk('1', 'fact')]), llm);
    const answer = await answerImpl(deps, 'q');
    // One call chose the passages and one wrote the answer.
    expect(answer.usage).toEqual({ prompt_tokens: 24, completion_tokens: 14, total_tokens: 38 });
  });

  it('test_answer_usage_absent_with_stub_provider', async () => {
    const deps = makeDeps(makeRetriever([makeChunk('1', 'fact')]), makeLlm('answer'));
    const answer = await answerImpl(deps, 'q');
    expect(answer.usage).toBeUndefined();
  });
});

/**
 * v9-M3 T2.2 (EC-1) — the tenant must reach the provider, or the per-workspace circuit
 * is unreachable and ADR D2 silently degrades to the global breaker it rejected.
 */
describe('answerImpl — workspace threading for the circuit-breaker key (v9-M3 T2.2)', () => {
  it('test_answer_pipeline_threads_workspace_id_into_generate_options', async () => {
    const seen: (GenerateOptions | undefined)[] = [];
    const llm: LlmProvider = {
      generate: (_m: Message[], opts?: GenerateOptions): Promise<LlmResponse> => {
        seen.push(opts);
        return Promise.resolve({ text: 'answer', finishReason: 'stop' as const });
      },
    };
    const deps = makeDeps(makeRetriever([makeChunk('1', 'fact')]), llm);

    await answerImpl(deps, 'q', { workspaceId: 'ws_1' });

    expect(seen[0]?.workspaceId).toBe('ws_1');
  });

  it('test_answer_pipeline_threads_workspace_id_into_grade_options', async () => {
    // review F-wire-3: the main completion was keyed per tenant but the grader was not,
    // so grading resolved the shared `openai:__unknown__` circuit. One noisy tenant could
    // open it and deny grading to every other — the counter-example ADR D2 rejects.
    const seen: (string | undefined)[] = [];
    const grader = {
      gradeGroundedness: (
        _a: string,
        _c: readonly unknown[],
        opts?: { workspaceId?: string },
      ): Promise<boolean> => {
        seen.push(opts?.workspaceId);
        return Promise.resolve(true);
      },
    };
    const deps = {
      ...makeDeps(makeRetriever([makeChunk('1', 'fact')]), makeLlm('answer')),
      grader,
    } as Parameters<typeof answerImpl>[0];

    await answerImpl(deps, 'q', { self_check: true, workspaceId: 'ws_1' });

    expect(seen).toEqual(['ws_1']);
  });

  it('omits workspaceId when the caller has no tenant in scope', async () => {
    // Negative case: an UNDEFINED tenant must stay undefined rather than becoming the
    // string "undefined", which would create a real circuit under a fake key.
    const seen: (GenerateOptions | undefined)[] = [];
    const llm: LlmProvider = {
      generate: (_m: Message[], opts?: GenerateOptions): Promise<LlmResponse> => {
        seen.push(opts);
        return Promise.resolve({ text: 'answer', finishReason: 'stop' as const });
      },
    };
    const deps = makeDeps(makeRetriever([makeChunk('1', 'fact')]), llm);

    await answerImpl(deps, 'q');

    expect(seen[0]).not.toHaveProperty('workspaceId');
  });

  it('a BreakerOpenError propagates UNWRAPPED so the boundary can type it', async () => {
    // Without this the pipeline wraps it in `PipelineError`, the API maps that to a 422
    // `answer_failed`, and "we shed your call, back off" becomes "your request was
    // invalid" — a lie the caller cannot act on (`error-handling.md § 2`).
    const shed = new BreakerOpenError('openai', 'open');
    const llm: LlmProvider = { generate: (): Promise<LlmResponse> => Promise.reject(shed) };
    const deps = makeDeps(makeRetriever([makeChunk('1', 'fact')]), llm);

    await expect(answerImpl(deps, 'q')).rejects.toBe(shed);
  });
});
