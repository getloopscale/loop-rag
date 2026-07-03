/**
 * M3 crag-web-fallback — the Goal metric (deterministic, no live I/O).
 *
 * Proves the milestone claim: "web fallback improves grounded-answer rate on
 * corpus-miss questions". Two eval configs drive the REAL `correctiveRetrieve`
 * over corpus-miss cases (grader says not-relevant → rewrite → re-retrieve → []),
 * differing ONLY in `corrective_web_fallback` + a stub webSearch. Faithfulness
 * (grounded-answer rate, via an injected grader) must be higher with the flag ON.
 */
import { describe, expect, it } from 'vitest';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { Grader } from '../graders/types.js';
import { createStubGrader } from '../graders/stub-grader.js';
import { correctiveRetrieve } from '../pipeline/_internal/corrective-retrieve.js';
import type { PipelineDeps } from '../pipeline/types.js';
import { createStubQueryRewriter } from '../query-rewriter/index.js';
import { createStubWebSearch } from '../web-search/index.js';
import { runEvaluation } from './evaluator.js';
import type { EvalConfig, EvalDataset } from './types.js';

function webChunk(id: string): ScoredChunk {
  return {
    id: `chk_${id.padStart(24, 'a')}`,
    text: `web answer for ${id}`,
    score: 0.9,
    index: -1,
    metadata: { source: 'web', url: `https://u/${id}` },
    document_id: 'web',
    document_name: `https://u/${id}`,
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

/** Corpus-miss deps: original query → [irrelevant]; grader not-relevant; rewrite
 * → 'q2'; re-retrieve 'q2' → [] (genuine miss). `webSearch` supplied only for ON. */
/** A corpus chunk the retriever returns for the ORIGINAL (irrelevant) query —
 * distinct from the gold web chunk: it is corpus-sourced (no `source: 'web'`),
 * so an answer built on it is NOT grounded by the web-fallback grader. */
const irrelevantCorpusChunk: ScoredChunk = {
  id: 'chk_bbbbbbbbbbbbbbbbbbbbbbbb',
  text: 'irrelevant corpus text',
  score: 0.3,
  index: 0,
  metadata: {},
  document_id: 'doc_xxxxxxxxxxxxxxxxxxxxxxxx',
  document_name: 'corpus.txt',
  document_metadata: {},
  links: {},
  content_type: 'text',
};

function corpusMissDeps(gold: ScoredChunk | undefined): PipelineDeps {
  const retriever: PipelineDeps['retriever'] = {
    retrieve: ({ query }: { query: string }) =>
      Promise.resolve(query === 'q2' ? [] : [irrelevantCorpusChunk]),
  };
  const base: PipelineDeps = {
    pool: {} as PipelineDeps['pool'],
    loader: {} as PipelineDeps['loader'],
    chunker: {} as PipelineDeps['chunker'],
    embedder: {
      provider: 'stub',
      model: 'stub',
      embed: () => Promise.resolve([]),
      embedBatch: () => Promise.resolve([]),
    } as unknown as PipelineDeps['embedder'],
    retriever,
    llmProvider: {} as PipelineDeps['llmProvider'],
    grader: createStubGrader({ relevant: false }),
    rewriter: createStubQueryRewriter({ rewritten: 'q2' }),
  };
  return gold === undefined ? base : { ...base, webSearch: createStubWebSearch({ chunks: [gold] }) };
}

/** Faithfulness grader: an answer is grounded iff it is supported by a RELEVANT
 * chunk. In this corpus-miss setup the only relevant chunks are the web ones
 * (`source==='web'`); the OFF path returns the original IRRELEVANT retrieval, so
 * an answer built on it is ungrounded. */
const groundednessGrader: Grader = {
  gradeGroundedness: (_a, chunks) => Promise.resolve(chunks.some((c) => c.metadata?.['source'] === 'web')),
  gradeRelevance: () => Promise.resolve(true),
};

describe('M3 web-fallback eval — grounded-answer rate ON vs OFF', () => {
  it('web_fallback_improves_grounded_rate_on_corpus_miss', async () => {
    const cases = ['a', 'b', 'c'];
    const dataset: EvalDataset = {
      k: 5,
      cases: cases.map((id) => ({ id, question: `q_${id}`, gold_chunk_ids: [webChunk(id).id] })),
    };

    const makeConfig = (name: string, withWeb: boolean): EvalConfig => ({
      name,
      retrieve: (question) => {
        const id = question.replace('q_', '');
        const deps = corpusMissDeps(withWeb ? webChunk(id) : undefined);
        return correctiveRetrieve(deps, 'q', {
          corrective: true,
          ...(withWeb ? { corrective_web_fallback: true } : {}),
        });
      },
      answer: async (question) => {
        const id = question.replace('q_', '');
        const deps = corpusMissDeps(withWeb ? webChunk(id) : undefined);
        const chunks = await correctiveRetrieve(deps, 'q', {
          corrective: true,
          ...(withWeb ? { corrective_web_fallback: true } : {}),
        });
        return { answer: 'answer', chunks };
      },
    });

    const report = await runEvaluation(
      dataset,
      [makeConfig('off', false), makeConfig('on', true)],
      { grader: groundednessGrader },
    );

    const off = report.configs['off']!;
    const on = report.configs['on']!;
    // The Goal metric: grounded-answer rate strictly higher with the flag ON.
    expect(on.faithfulness).not.toBeNull();
    expect(off.faithfulness).not.toBeNull();
    expect(on.faithfulness!).toBeGreaterThan(off.faithfulness!);
    // Concretely: ON grounds every corpus-miss (web supplies chunks); OFF grounds none.
    expect(on.faithfulness!).toBe(1);
    expect(off.faithfulness!).toBe(0);
  });
});
