import { describe, expect, it, vi } from 'vitest';

import type { ScoredChunk } from 'looprag-contract/chunk';
import { createStubGrader } from '../../graders/stub-grader.js';
import { createStubQueryRewriter } from '../../query-rewriter/index.js';
import { createStubWebSearch } from '../../web-search/index.js';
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
    content_type: 'text',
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
    const calls: { collection: string | readonly string[] | undefined; filter: unknown }[] = [];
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

  // M23 — the corrective rewrite + re-retrieve MUST honor the caller-selected strategy
  // on BOTH the original and the re-retrieve (opts are forwarded whole to queryImpl).
  it('test_corrective_reretrieve_preserves_strategy', async () => {
    const strategies: (string | undefined)[] = [];
    const retriever: Retriever = {
      retrieve: (params) => {
        strategies.push(params.strategy);
        return Promise.resolve([chunk('1', params.query)]);
      },
    };
    const grader = createStubGrader({ relevant: false });
    const rewriter = createStubQueryRewriter({ rewritten: 'better q' });
    await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', {
      corrective: true,
      strategy: 'hybrid',
    });
    expect(strategies).toEqual(['hybrid', 'hybrid']); // original + re-retrieve both hybrid
  });
});

describe('correctiveRetrieve — M3 web fallback', () => {
  const webChunk = chunk('web1', 'from the web');
  // corpus-miss: original query 'q' → [irrelevant]; grader says not relevant;
  // rewriter → 'q2'; re-retrieve 'q2' → [] (genuine miss).
  function corpusMissDeps(webSearch?: PipelineDeps['webSearch']): {
    d: PipelineDeps;
    stubCalledWith: () => string[];
  } {
    const { retriever } = mapRetriever({ q: [chunk('1', 'irrelevant')], q2: [] });
    const base = deps(retriever, createStubGrader({ relevant: false }), createStubQueryRewriter({ rewritten: 'q2' }));
    const seen: string[] = [];
    const wrapped: PipelineDeps['webSearch'] | undefined =
      webSearch === undefined
        ? undefined
        : {
            search: (query, opts) => {
              seen.push(query);
              return webSearch.search(query, opts);
            },
          };
    return {
      d: { ...base, ...(wrapped ? { webSearch: wrapped } : {}) },
      stubCalledWith: () => seen,
    };
  }

  it('web_fallback_fires_on_corpus_miss', async () => {
    const { d, stubCalledWith } = corpusMissDeps(createStubWebSearch({ chunks: [webChunk] }));
    const out = await correctiveRetrieve(d, 'q', { corrective: true, corrective_web_fallback: true });
    expect(out).toEqual([webChunk]);
    expect(stubCalledWith()).toEqual(['q']); // searched with the ORIGINAL question (EC-1)
  });

  it('web_fallback_off_by_default', async () => {
    const { d, stubCalledWith } = corpusMissDeps(createStubWebSearch({ chunks: [webChunk] }));
    const out = await correctiveRetrieve(d, 'q', { corrective: true }); // no flag
    expect(out).toEqual([chunk('1', 'irrelevant')]); // original chunks, no web
    expect(stubCalledWith()).toEqual([]); // web never called
  });

  it('web_fallback_skipped_without_port', async () => {
    const { d } = corpusMissDeps(undefined); // no webSearch injected
    const out = await correctiveRetrieve(d, 'q', { corrective: true, corrective_web_fallback: true });
    expect(out).toEqual([chunk('1', 'irrelevant')]); // falls back to corpus
  });

  it('web_empty_returns_original_chunks', async () => {
    const { d } = corpusMissDeps(createStubWebSearch({ chunks: [] })); // web found nothing
    const out = await correctiveRetrieve(d, 'q', { corrective: true, corrective_web_fallback: true });
    expect(out).toEqual([chunk('1', 'irrelevant')]); // never worse than today
  });

  it('web_fallback_no_op_without_corrective_flag', async () => {
    // EC-4: corrective_web_fallback requires corrective:true — the whole block is
    // skipped when corrective is off, so the flag is inert (returns the raw query).
    const orig = [chunk('1', 'relevant')];
    const { retriever } = mapRetriever({ q: orig });
    const seen: string[] = [];
    const d: PipelineDeps = {
      ...deps(retriever, createStubGrader({ relevant: false }), createStubQueryRewriter({ rewritten: 'q2' })),
      webSearch: {
        search: (q) => {
          seen.push(q);
          return Promise.resolve([webChunk]);
        },
      },
    };
    // corrective OFF but web-fallback ON → the corrective block never runs.
    const out = await correctiveRetrieve(d, 'q', { corrective_web_fallback: true });
    expect(out).toEqual(orig);
    expect(seen).toEqual([]); // web never called (no corrective)
  });

  it('cancellation_propagation_abort_propagates_into_web_fallback', async () => {
    // T1.4 concurrency: an abort during the corpus-miss web search does not hang;
    // the web adapter fail-softs on abort → corrective returns the original chunks.
    const { retriever } = mapRetriever({ q: [chunk('1', 'irrelevant')], q2: [] });
    const base = deps(retriever, createStubGrader({ relevant: false }), createStubQueryRewriter({ rewritten: 'q2' }));
    const ac = new AbortController();
    const d: PipelineDeps = {
      ...base,
      webSearch: {
        // adapter-style: sees the aborted signal, fail-softs to [] (no hang).
        search: (_q, opts) => {
          expect(opts?.signal).toBe(ac.signal); // the signal IS forwarded
          return Promise.resolve([]);
        },
      },
    };
    ac.abort();
    const out = await correctiveRetrieve(d, 'q', {
      corrective: true,
      corrective_web_fallback: true,
      signal: ac.signal,
    });
    expect(out).toEqual([chunk('1', 'irrelevant')]); // web []→ original chunks, no hang
  });

  it('web_fallback_not_called_when_reretrieve_nonempty', async () => {
    // re-retrieve 'q2' returns a chunk → web is never consulted.
    const { retriever } = mapRetriever({ q: [chunk('1', 'irrelevant')], q2: [chunk('2', 'better')] });
    const base = deps(retriever, createStubGrader({ relevant: false }), createStubQueryRewriter({ rewritten: 'q2' }));
    const seen: string[] = [];
    const d: PipelineDeps = {
      ...base,
      webSearch: {
        search: (q) => {
          seen.push(q);
          return Promise.resolve([webChunk]);
        },
      },
    };
    const out = await correctiveRetrieve(d, 'q', { corrective: true, corrective_web_fallback: true });
    expect(out).toEqual([chunk('2', 'better')]);
    expect(seen).toEqual([]); // web NOT called
  });

  it('threads the tenant into BOTH the grader and the rewriter (review F-wire-3)', async () => {
    // The CRAG corrective loop makes two LLM calls (relevance grade + query rewrite).
    // Both went out without a tenant, so both resolved the shared `openai:__unknown__`
    // circuit while the main completion resolved a per-workspace one — the split ADR D2
    // exists to prevent.
    const { retriever } = mapRetriever({ q: [chunk('1', 'irrelevant')], q2: [chunk('2', 'better')] });
    const graderSaw: (string | undefined)[] = [];
    const rewriterSaw: (string | undefined)[] = [];
    const grader: Grader = {
      gradeGroundedness: () => Promise.resolve(true),
      gradeRelevance: (_q, _c, opts) => {
        graderSaw.push(opts?.workspaceId);
        return Promise.resolve(false);
      },
    };
    const rewriter: QueryRewriter = {
      rewrite: (_q, opts) => {
        rewriterSaw.push(opts?.workspaceId);
        return Promise.resolve('q2');
      },
    };

    await correctiveRetrieve(deps(retriever, grader, rewriter), 'q', {
      corrective: true,
      workspaceId: 'ws_tenant_a',
    });

    expect(graderSaw).toEqual(['ws_tenant_a']);
    expect(rewriterSaw).toEqual(['ws_tenant_a']);
  });
});
