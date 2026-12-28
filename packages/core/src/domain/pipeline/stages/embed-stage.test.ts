/**
 * T1.3 RED tests for `embedStage` extracted closure.
 *
 * Plan: `r4-api-worker-pipeline-wiring` v1.1 T1.3
 * EC-6 (negative parity): explicit tests for embedder returning short or
 * long vector arrays — must THROW (not silently corrupt downstream
 * dim-mismatch + ON CONFLICT semantics).
 */
import { describe, expect, it, vi } from 'vitest';

import type { ChunkedFragment } from '../../chunkers/types.js';
import type { Embedder } from '../../embedders/types.js';

import { embedStage } from './embed-stage.js';
import type { ChunkedDoc, TokenBucket } from './types.js';

function makeFragments(n: number): ChunkedFragment[] {
  return Array.from({ length: n }, (_, i) => ({
    text: `t${i}`,
    meta: { sourceUri: 's', chunkIndex: i },
    tokenCount: 1,
  }));
}

function makeStubEmbedder(opts: {
  vectors?: number[][];
  provider?: 'stub' | 'openai';
  model?: string;
}): Embedder {
  return {
    provider: opts.provider ?? 'stub',
    model: opts.model ?? 'stub',
    embed: vi.fn(),
    embedBatch: vi.fn(async (texts: string[]) =>
      opts.vectors ?? texts.map(() => [0]),
    ),
  };
}

function chunked(fragments: ChunkedFragment[]): ChunkedDoc {
  return { fragments, sourceUri: 's' };
}

describe('embedStage', () => {
  it('calls tokenBucket.consume(embedKey, 1) BEFORE embedder.embedBatch (Q3)', async () => {
    const order: string[] = [];
    const tokenBucket: TokenBucket = {
      consume: vi.fn(async () => {
        order.push('consume');
      }),
    };
    const embedder = makeStubEmbedder({
      vectors: [[1], [2]],
    });
    vi.mocked(embedder.embedBatch).mockImplementation(async () => {
      order.push('embedBatch');
      return [[1], [2]];
    });

    await embedStage(
      { embedder, tokenBucket, embedKey: 'openai:text-embedding-3-small' },
      chunked(makeFragments(2)),
    );

    expect(order).toEqual(['consume', 'embedBatch']);
    expect(tokenBucket.consume).toHaveBeenCalledWith(
      'openai:text-embedding-3-small',
      1,
    );
  });

  it('propagates {signal} to embedder.embedBatch', async () => {
    const embedder = makeStubEmbedder({ vectors: [[1]] });
    const ctrl = new AbortController();

    await embedStage({ embedder }, chunked(makeFragments(1)), {
      signal: ctrl.signal,
    });

    expect(embedder.embedBatch).toHaveBeenCalledWith(['t0'], {
      signal: ctrl.signal,
    });
  });

  it('skips tokenBucket call when deps.tokenBucket is undefined (back-compat)', async () => {
    const embedder = makeStubEmbedder({ vectors: [[1]] });

    // Just ensure it does not throw and returns the envelope.
    const result = await embedStage({ embedder }, chunked(makeFragments(1)));

    expect(result.vectors).toHaveLength(1);
  });

  it('returns provider+model from deps.embedder readonly fields', async () => {
    const embedder = makeStubEmbedder({
      vectors: [[1], [2]],
      provider: 'openai',
      model: 'text-embedding-3-small',
    });

    const result = await embedStage(
      { embedder },
      chunked(makeFragments(2)),
    );

    expect(result.provider).toBe('openai');
    expect(result.model).toBe('text-embedding-3-small');
  });

  it('gives the embedder the section of a passage, and asks for the stored vectors by its text', async () => {
    const embedder = makeStubEmbedder({});
    const [first, second] = makeFragments(2);
    const inSection = { ...second!, meta: { ...second!.meta, headingPath: ['Guide', 'Parking'] } };
    const storedVectors = vi.fn(async () => new Map([['t0', [7]], ['t1', [8]]]));

    const result = await embedStage({ embedder, storedVectors }, chunked([first!, inSection]));

    expect(storedVectors).toHaveBeenCalledWith(['t0', 't1']);
    // The vector stored for `t1` was made without the section, so it is not used.
    expect(embedder.embedBatch).toHaveBeenCalledWith(['Guide > Parking\n\nt1']);
    expect(result.vectors).toEqual([[7], [0]]);
    expect(result.fragments[1]!.text).toBe('t1');
  });

  it('positive parity — one vector per fragment (happy path)', async () => {
    const embedder = makeStubEmbedder({ vectors: [[1], [2], [3]] });
    const result = await embedStage({ embedder }, chunked(makeFragments(3)));
    expect(result.vectors).toEqual([[1], [2], [3]]);
    expect(result.fragments).toHaveLength(3);
  });

  it('EC-6 — THROWS when embedder returns vectors.length < fragments.length (truncated)', async () => {
    const embedder = makeStubEmbedder({ vectors: [[1], [2]] });
    await expect(
      embedStage({ embedder }, chunked(makeFragments(5))),
    ).rejects.toThrow(/parity|length|fragment/i);
  });

  it('EC-6 — THROWS when embedder returns vectors.length > fragments.length (corrupted)', async () => {
    const embedder = makeStubEmbedder({
      vectors: [[1], [2], [3], [4]],
    });
    await expect(
      embedStage({ embedder }, chunked(makeFragments(2))),
    ).rejects.toThrow(/parity|length|fragment/i);
  });
});
