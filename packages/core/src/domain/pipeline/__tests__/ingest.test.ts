/**
 * Unit tests for the REWRITTEN `ingestImpl` (T2.1 + T2.2 + EC-4 + EC-10 +
 * EC-3 propagation).
 *
 * Plan: r4-api-worker-pipeline-wiring v1.1
 */
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { Chunker } from '../../chunkers/types.js';
import type { Embedder } from '../../embedders/types.js';
import type { LlmProvider } from '../../llm-providers/types.js';
import type { Loader } from '../../loaders/types.js';
import type { Retriever } from '../../retrievers/types.js';
import { ingestImpl } from '../ingest.js';
import { PipelineError } from '../types.js';
import type { IngestInput, PipelineDeps } from '../types.js';

const DIM = 1536;

interface CapturedSql {
  text: string;
}

function makePool(opts: {
  captured: CapturedSql[];
  clientFailOnInsertChunks?: boolean | undefined;
}): Pool {
  const client = {
    query: vi.fn(async (text: string) => {
      opts.captured.push({ text });
      if (
        opts.clientFailOnInsertChunks &&
        text.startsWith('INSERT INTO chunks')
      ) {
        throw Object.assign(new Error('FK fail'), {
          code: '23503',
          constraint: 'chunks_document_id_documents_id_fk',
        });
      }
      if (text.startsWith('INSERT INTO chunks')) {
        return { rows: [{ id: 'chk_mock' }] } as never;
      }
      return { rows: [] } as never;
    }),
    release: vi.fn(),
  } as unknown as PoolClient;
  return {
    query: vi.fn(async (text: string) => {
      opts.captured.push({ text });
      return { rows: [] };
    }),
    connect: vi.fn(async () => client),
  } as unknown as Pool;
}

function makeLoader(texts: string[]): Loader<unknown> {
  return {
    load: async function* () {
      for (let i = 0; i < texts.length; i++) {
        yield {
          text: texts[i]!,
          meta: { sourceUri: 'pipeline:inline', chunkIndex: i },
        };
      }
    },
  };
}

function makeChunker(): Chunker<unknown> {
  return {
    chunk: async function* (loaded: unknown) {
      for await (const chunk of loaded as AsyncIterable<{
        text: string;
        meta: { sourceUri: string; chunkIndex: number };
      }>) {
        yield {
          text: chunk.text,
          meta: chunk.meta,
          tokenCount: 1,
        };
      }
    },
  };
}

function makeEmbedder(opts?: {
  vectorsOverride?: number[][];
  provider?: 'stub' | 'openai';
  model?: string;
}): Embedder {
  return {
    provider: opts?.provider ?? 'stub',
    model: opts?.model ?? 'stub',
    embed: vi.fn(),
    embedBatch: vi.fn(async (texts: string[]) =>
      opts?.vectorsOverride ?? texts.map(() => Array.from({ length: DIM }, () => 0.001)),
    ),
  };
}

function makeDeps(opts: {
  captured: CapturedSql[];
  loader?: Loader<unknown>;
  embedder?: Embedder;
  clientFailOnInsertChunks?: boolean;
}): PipelineDeps {
  return {
    pool: makePool({
      captured: opts.captured,
      clientFailOnInsertChunks: opts.clientFailOnInsertChunks,
    }),
    loader: opts.loader ?? makeLoader(['hello']),
    chunker: makeChunker(),
    embedder: opts.embedder ?? makeEmbedder(),
    retriever: {} as Retriever,
    llmProvider: {} as LlmProvider,
  };
}

function input(overrides?: Partial<IngestInput>): IngestInput {
  return {
    source: 'inline',
    doc_id: 'doc_a',
    collection_id: 'col_a',
    ...overrides,
  };
}

describe('ingestImpl (thin orchestrator)', () => {
  it('requires non-empty input.doc_id (throws PipelineError)', async () => {
    const captured: CapturedSql[] = [];
    const deps = makeDeps({ captured });

    await expect(
      ingestImpl(deps, input({ doc_id: '' })),
    ).rejects.toBeInstanceOf(PipelineError);
  });

  it('EC-4 — rejects whitespace-only doc_id', async () => {
    const captured: CapturedSql[] = [];
    const deps = makeDeps({ captured });

    await expect(
      ingestImpl(deps, input({ doc_id: '   \t\n' })),
    ).rejects.toBeInstanceOf(PipelineError);
  });

  it('does NOT INSERT into documents table', async () => {
    const captured: CapturedSql[] = [];
    const deps = makeDeps({ captured });

    await ingestImpl(deps, input());

    expect(
      captured.find((c) => c.text.includes('INSERT INTO documents')),
    ).toBeUndefined();
  });

  it('does NOT UPDATE documents.status', async () => {
    const captured: CapturedSql[] = [];
    const deps = makeDeps({ captured });

    await ingestImpl(deps, input());

    expect(
      captured.find((c) =>
        /UPDATE\s+documents/i.test(c.text),
      ),
    ).toBeUndefined();
  });

  it('orchestrates parse → chunk → embed → store in order', async () => {
    const captured: CapturedSql[] = [];
    const order: string[] = [];

    const loader: Loader<unknown> = {
      load: async function* () {
        order.push('load');
        yield {
          text: 'hello',
          meta: { sourceUri: 'pipeline:inline', chunkIndex: 0 },
        };
      },
    };
    const embedder = makeEmbedder();
    vi.mocked(embedder.embedBatch).mockImplementation(async () => {
      order.push('embedBatch');
      return [Array.from({ length: DIM }, () => 0.001)];
    });
    const deps = makeDeps({ captured, loader, embedder });

    await ingestImpl(deps, input());

    // load fires (via parseStage); embedBatch fires (via embedStage);
    // BEGIN+INSERTs (via storeStage) appear in captured SQL.
    expect(order).toEqual(['load', 'embedBatch']);
    expect(captured.find((c) => c.text === 'BEGIN')).toBeDefined();
    expect(captured.find((c) => c.text === 'COMMIT')).toBeDefined();
  });

  it('raises PipelineError on zero fragments', async () => {
    const captured: CapturedSql[] = [];
    const loader = makeLoader([]); // no chunks
    const deps = makeDeps({ captured, loader });

    await expect(ingestImpl(deps, input())).rejects.toThrow(
      /zero chunks/,
    );
  });

  it('applies dim-mismatch defensive guard', async () => {
    const captured: CapturedSql[] = [];
    const embedder = makeEmbedder({
      vectorsOverride: [[0.1, 0.2, 0.3]], // wrong dim
    });
    const deps = makeDeps({ captured, embedder });

    await expect(ingestImpl(deps, input())).rejects.toThrow(
      /dimensions do not match/,
    );
  });

  it('EC-10 — raises PipelineError (NOT TypeError) on empty vectors[]', async () => {
    const captured: CapturedSql[] = [];
    const embedder = makeEmbedder();
    // Force embedder to return empty array — would normally fail parity
    // in embedStage, but if fragments.length is also 0 it slips through;
    // here we use a chunker yielding 1 fragment + embedder returning 0
    // vectors via the parity-violation path. embedStage throws first
    // (parity invariant) — its error reaches the catch in ingestImpl
    // which re-throws as PipelineError.
    vi.mocked(embedder.embedBatch).mockResolvedValueOnce([]);
    const deps = makeDeps({ captured, embedder });

    await expect(ingestImpl(deps, input())).rejects.toBeInstanceOf(
      PipelineError,
    );
  });

  it('error-unwrap (LoaderError/ChunkerError/EmbedderError) preserved', async () => {
    const captured: CapturedSql[] = [];
    const loader: Loader<unknown> = {
      load: () => {
        const err = new Error('boom');
        err.name = 'LoaderError';
        throw err;
      },
    };
    const deps = makeDeps({ captured, loader });

    await expect(ingestImpl(deps, input())).rejects.toMatchObject({
      name: 'LoaderError',
    });
  });

  it('EC-3 propagation — skips final transition when storeStage returns aborted', async () => {
    const captured: CapturedSql[] = [];
    const deps = makeDeps({
      captured,
      clientFailOnInsertChunks: true,
    });

    const result = await ingestImpl(deps, input());

    // No throw; chunk_count == 0 indicates aborted path.
    expect(result.chunk_count).toBe(0);
    expect(result.embedding_dim).toBe(0);
    expect(result.doc_id).toBe('doc_a');
  });
});
