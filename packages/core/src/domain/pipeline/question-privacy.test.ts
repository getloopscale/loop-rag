/** The server prints an error that nobody expected, with all it carries. The question cannot be there (#377). */
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { createHybridRetriever } from '../retrievers/hybrid-retriever.js';
import { createKeywordRetriever } from '../retrievers/keyword-retriever.js';

import { answerStreamImpl } from './answer-stream.js';
import { answerImpl } from './answer.js';
import { queryImpl } from './query.js';
import type { PipelineDeps } from './types.js';

const SECRET = 'Can Maria Silva be fired while she is sick?';
const broken = () => Promise.reject(new Error('it broke'));
const pool = { query: broken } as never;
const embedder = { provider: 'stub' as const, model: 'stub', embed: broken, embedBatch: broken };

describe('an error of the pipeline', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['of an answer', () => answerImpl({ pool, retriever: { retrieve: broken }, llmProvider: { generate: broken } } as unknown as PipelineDeps, SECRET)],
    ['of a stream', () => answerStreamImpl({ llmProvider: {} } as unknown as PipelineDeps, SECRET)[Symbol.asyncIterator]().next()],
    ['of a query', () => queryImpl({ retriever: { retrieve: broken } } as unknown as PipelineDeps, SECRET, {})],
    ['of the search by words', () => createKeywordRetriever({ pool }).retrieve({ query: SECRET, top_k: 5, strategy: 'keyword' } as never)],
    ['of the hybrid search', () => createHybridRetriever({ pool, embedder }).retrieve({ query: SECRET, top_k: 5, strategy: 'hybrid' } as never)],
  ])('%s does not carry the question', async (_, run) => {
    const error: unknown = await run().then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: null })).not.toContain('Maria');
  });
});
