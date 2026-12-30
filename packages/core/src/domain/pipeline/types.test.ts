import { describe, expect, it } from 'vitest';

import { PipelineError } from './types.js';
import type {
  AnswerOptions,
  IngestInput,
  IngestResult,
  Pipeline,
  PipelineDeps,
  QueryOptions,
} from './types.js';

describe('Pipeline types (R1.5 T3.1)', () => {
  it('PipelineDeps_has_6_dep_object_keys', () => {
    const required: (keyof PipelineDeps)[] = [
      'pool',
      'loader',
      'chunker',
      'embedder',
      'retriever',
      'llmProvider',
    ];
    expect(required).toHaveLength(6);
  });

  it('Pipeline_interface_3_methods', () => {
    const stub: Pipeline = {
      ingest: async (_input: IngestInput): Promise<IngestResult> => ({
        doc_id: 'doc_x',
        chunk_count: 1,
        embedding_dim: 1536,
      }),
      query: () => Promise.resolve([]),
      answer: () => {
        throw new Error('not implemented');
      },
      // R3.3: answerStream added to Pipeline interface
      async *answerStream() {
        yield { type: 'done' as const, outcome: 'answered' as const, has_sources: true, id: 'ans_x', trace_id: 'trc_x', created_at: '' };
      },
    };
    expect(typeof stub.ingest).toBe('function');
    expect(typeof stub.query).toBe('function');
    expect(typeof stub.answer).toBe('function');
    expect(typeof stub.answerStream).toBe('function');
  });

  it('IngestResult_required_fields_doc_id_chunk_count_embedding_dim', () => {
    const r: IngestResult = { doc_id: 'doc_x', chunk_count: 1, embedding_dim: 1536 };
    expect(r.doc_id).toBe('doc_x');
    expect(r.chunk_count).toBe(1);
    expect(r.embedding_dim).toBe(1536);
  });

  it('AnswerOptions_extends_QueryOptions', () => {
    const opts: AnswerOptions = {
      top_k: 5,
      model: 'gpt-4o',
      temperature: 0.5,
      maxTokens: 1024,
    };
    const queryOpts: QueryOptions = opts;
    expect(queryOpts.top_k).toBe(5);
  });

  it('PipelineError_mirrors_RetrieverError_shape', () => {
    const cause = new Error('lower');
    const err = new PipelineError('top', cause, { layer: 'ingest' });
    expect(err.name).toBe('PipelineError');
    expect(err.message).toBe('top');
    expect(err.cause).toBe(cause);
    expect(err.context).toEqual({ layer: 'ingest' });
    expect(err).toBeInstanceOf(Error);
  });
});
