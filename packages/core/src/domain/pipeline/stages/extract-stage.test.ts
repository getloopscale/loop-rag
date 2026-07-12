import { describe, expect, it } from 'vitest';

import type { GraphEntityInput, GraphScope, GraphStore } from '../../graph-store/index.js';
import type { Extraction, GraphExtractor } from '../../extraction/index.js';

import { extractStage } from './extract-stage.js';

// ROADMAP-v6 M0 (T0.1) — the extract-stage must AWAIT the extractor so an async
// (LLM) GraphExtractor plugs in behind the same port. These tests use stubs only
// (no DB, no LLM): a stub pool returns one chunk, a stub store records upserts.

function stubPool(chunkText: string) {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query: async (_sql: string, _params?: unknown[]): Promise<any> => ({
      rows: [
        { id: 'chk_1', text: chunkText, workspace_id: 'ws_1', collection_id: 'col_1' },
      ],
    }),
  };
}

function recordingStore(): { store: GraphStore; upserted: GraphEntityInput[] } {
  const upserted: GraphEntityInput[] = [];
  const store: GraphStore = {
    async upsertEntities(_scope: GraphScope, entities): Promise<Map<string, string>> {
      const map = new Map<string, string>();
      for (const e of entities) {
        upserted.push(e);
        map.set(e.normalizedName, `id_${e.normalizedName}`);
      }
      return map;
    },
    async upsertEdges(): Promise<number> {
      return 0;
    },
    async countByWorkspace(): Promise<{ entities: number; edges: number }> {
      return { entities: 0, edges: 0 };
    },
    async getCachedExtraction() {
      return null;
    },
    async putCachedExtraction() {
      /* no-op stub */
    },
  };
  return { store, upserted };
}

describe('extractStage — async extractor support (ROADMAP-v6 M0 T0.1)', () => {
  it('test_extract_stage_awaits_async_extractor', async () => {
    // An ASYNC extractor returning a Promise<Extraction>. If the stage did not
    // await, destructuring the promise would yield undefined and throw.
    const asyncExtractor: GraphExtractor = {
      extract(_text: string): Promise<Extraction> {
        return Promise.resolve({
          entities: [{ name: 'Ada', normalizedName: 'ada', mentionCount: 1 }],
          edges: [],
        });
      },
    };
    const { store, upserted } = recordingStore();
    const result = await extractStage(
      { extractor: asyncExtractor, graphStore: store, pool: stubPool('Ada Lovelace') as never },
      { doc_id: 'doc_1', collection_id: 'col_1' },
    );
    expect(result.entity_count).toBe(1);
    expect(upserted.map((e) => e.normalizedName)).toContain('ada');
  });

  it('test_extract_stage_threads_entity_type', async () => {
    // An entity carrying a `type` must reach the graph store as GraphEntityInput.type.
    const typedExtractor: GraphExtractor = {
      extract(_text: string): Promise<Extraction> {
        return Promise.resolve({
          entities: [{ name: 'Ada', normalizedName: 'ada', mentionCount: 1, type: 'person' }],
          edges: [],
        });
      },
    };
    const { store, upserted } = recordingStore();
    await extractStage(
      { extractor: typedExtractor, graphStore: store, pool: stubPool('Ada') as never },
      { doc_id: 'doc_1', collection_id: 'col_1' },
    );
    expect(upserted[0]?.type).toBe('person');
  });
});
