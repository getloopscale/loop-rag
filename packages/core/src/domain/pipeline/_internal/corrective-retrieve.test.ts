import { describe, expect, it, vi } from 'vitest';

import type { ScoredChunk } from '../../../contract/chunk/scored-chunk.js';
import { createStubGrader } from '../../graders/stub-grader.js';
import { createStubQueryRewriter } from '../../query-rewriter/index.js';
import type { Grader } from '../../graders/types.js';
import type { QueryRewriter } from '../../query-rewriter/types.js';
import type { Retriever } from '../../retrievers/types.js';
import type { PipelineDeps } from '../types.js';

import { correctiveRetrieve } from './corrective-retrieve.js';

function chunk(id: string, text: string): ScoredChunk {
  return {
    id: `chk_${id.padStart(24, 'a')}`,
    text,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id: 'doc_xxxxxxxxxxxxxxxxxxxxxxxx',
    document_name: 's.txt',
    document_metadata: {},
    links: {},
  };
}

/** Retriever that returns a map of query→chunks (records calls). */
function mapRetriever(map: Record<string, ScoredChunk[]>): { retriever: Retriever; queries: () => string[] } {
  const queries: string[] = [];
  const retriever: Retriever = {
    retrieve: (params: { query: string }) => {
      queries.push(params.query);
      return Promise.resolve(map[params.query] ?? []);
    },
  };
  return { retriever, queries: () => queries };
}

function deps(
  retriever: Retriever,
  grader?: Grader,
  rewriter?: QueryRewriter,
): PipelineDeps {
  return {
    pool: {} as PipelineDeps['pool'],
    loader: {} as PipelineDeps['loader'],
    chunker: {} as PipelineDeps['chunker'],
    embedder: { provider: 'stub', model: 'stub', embed: vi.fn(), embedBatch: vi.fn() },
    retriever,
    llmProvider: { generate: vi.fn() },
    ...(grader ? { grader } : {}),
    ...(rewriter ? { rewriter } : {}),
  };
}

describe('correctiveRetrieve (M1)', () => {
  it('test_corrective_relevant_no_rewrite', async () => {
    const orig = [chunk('1', 'relevant')];
    const { retriever, queries } = mapRetriever({ q: orig });
    const rewriter = createStubQueryRewriter({ rewritten: 'q2' });
    const out = await correctiveRetrieve(deps(retriever, createStubGrader({ relevant: true }), rewriter), 'q', {
      corrective: true,
    });
    expect(out).toEqual(orig);
    expect(queries()).toEqual(['q']); // no re-retrieve
  });

  it('test_corrective_irrelevant_rewrites_and_requeries', async () => {
    const orig = [chunk('1', 'irrelevant')];
    const better = [chunk('2', 'better')];
    const { retriever, queries } = mapRetriever({ q: orig, 'better q': better });
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'better q' });
    const out = await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', { corrective: true });
    expect(out).toEqual(better);
    expect(queries()).toEqual(['q', 'better q']); // exactly one re-retrieve
  });

  it('test_corrective_bounded_once', async () => {
    const { retriever, queries } = mapRetriever({ q: [chunk('1', 'a')], 'r q': [chunk('2', 'b')] });
    // grader always says not-relevant; must still re-retrieve only ONCE.
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'r q' });
    await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', { corrective: true });
    expect(queries()).toEqual(['q', 'r q']); // no second rewrite/re-retrieve
  });

  it('test_corrective_empty_reretrieve_keeps_original', async () => {
    const orig = [chunk('1', 'something')];
    const { retriever } = mapRetriever({ q: orig, 'empty q': [] });
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'empty q' });
    const out = await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', { corrective: true });
    expect(out).toEqual(orig); // EC-1: empty re-retrieve → keep original
  });

  it('test_corrective_no_rewriter_skips_grading', async () => {
    const orig = [chunk('1', 'x')];
    const { retriever, queries } = mapRetriever({ q: orig });
    let graded = false;
    const grader: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => {
        graded = true;
        return Promise.resolve(false);
      },
    };
    const out = await correctiveRetrieve(deps(retriever, grader, undefined), 'q', { corrective: true });
    expect(out).toEqual(orig);
    expect(graded).toBe(false); // EC-2: no rewriter → never grades
    expect(queries()).toEqual(['q']);
  });

  it('test_corrective_off_is_passthrough', async () => {
    const orig = [chunk('1', 'x')];
    const { retriever, queries } = mapRetriever({ q: orig });
    let graded = false;
    const grader: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => {
        graded = true;
        return Promise.resolve(false);
      },
    };
    const out = await correctiveRetrieve(deps(retriever, grader, createStubQueryRewriter()), 'q'); // corrective off
    expect(out).toEqual(orig);
    expect(graded).toBe(false);
    expect(queries()).toEqual(['q']);
  });

  it('test_corrective_grader_throws_failsoft', async () => {
    const orig = [chunk('1', 'x')];
    const { retriever } = mapRetriever({ q: orig });
    const grader: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => Promise.reject(new Error('grader down')),
    };
    const out = await correctiveRetrieve(deps(retriever, grader, createStubQueryRewriter()), 'q', {
      corrective: true,
    });
    expect(out).toEqual(orig); // fail-soft
  });

  it('test_corrective_rewriter_throws_failsoft', async () => {
    const orig = [chunk('1', 'x')];
    const { retriever } = mapRetriever({ q: orig });
    const grader = createStubGrader({ relevant: false });
    const rewriter: QueryRewriter = { rewrite: () => Promise.reject(new Error('rewriter down')) };
    const out = await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', { corrective: true });
    expect(out).toEqual(orig); // fail-soft
  });

  it('test_corrective_abort_rejects', async () => {
    const orig = [chunk('1', 'x')];
    const { retriever } = mapRetriever({ q: orig });
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const grader: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: () => Promise.reject(abortErr),
    };
    await expect(
      correctiveRetrieve(deps(retriever, grader, createStubQueryRewriter()), 'q', { corrective: true }),
    ).rejects.toBe(abortErr); // unwrapped abort
  });

  it('test_corrective_reretrieve_retriever_error_propagates', async () => {
    const retrieverErr = Object.assign(new Error('db down'), { name: 'RetrieverError' });
    let n = 0;
    const retriever: Retriever = {
      retrieve: (p: { query: string }) => {
        n += 1;
        if (n === 1) return Promise.resolve([chunk('1', 'x')]); // first retrieve OK
        return Promise.reject(retrieverErr); // re-retrieve outage
      },
    };
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'better q' });
    // A genuine retrieval outage on the re-retrieve is an ERROR, not a best-effort
    // miss — it must propagate unwrapped (NOT fail-soft to original chunks).
    await expect(
      correctiveRetrieve(deps(retriever, grader, rewriter), 'q', { corrective: true }),
    ).rejects.toBe(retrieverErr);
  });

  it('test_corrective_reretrieve_preserves_collection_and_filter', async () => {
    // Data-isolation: the rewritten re-retrieve MUST run against the SAME
    // collection + filter as the original (no cross-collection escape).
    const calls: { collection: string | undefined; filter: unknown }[] = [];
    const retriever: Retriever = {
      retrieve: (params) => {
        calls.push({ collection: params.collection, filter: params.filter });
        return Promise.resolve([chunk('1', params.query)]);
      },
    };
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'better q' });
    await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', {
      corrective: true,
      collection: 'col_secret',
      filter: { tenant: 'acme' },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]); // re-retrieve same collection + filter
    expect(calls[1]!.collection).toBe('col_secret');
  });
});
