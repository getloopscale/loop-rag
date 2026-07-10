import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { graph_edges, graph_entities } from './schema.js';

/**
 * ROADMAP.md M19 T1.1 — the GraphRAG Stage 1 store tables are declared with the
 * columns the plan (ADR D1) requires. Pure schema introspection; no DB needed.
 */
describe('graph store schema', () => {
  it('graph_entities_and_edges_tables_are_declared', () => {
    const entityCols = Object.keys(getTableColumns(graph_entities));
    const edgeCols = Object.keys(getTableColumns(graph_edges));

    expect(entityCols).toEqual(
      expect.arrayContaining([
        'id',
        'workspace_id',
        'collection_id',
        'name',
        'normalized_name',
        'type',
        'embedding',
        'mention_count',
        'created_at',
      ]),
    );
    expect(edgeCols).toEqual(
      expect.arrayContaining([
        'id',
        'workspace_id',
        'collection_id',
        'src_entity_id',
        'dst_entity_id',
        'weight',
        'source_chunk_ids',
        'created_at',
      ]),
    );
  });

  it('entity_embedding_column_uses_the_pgvector_type', () => {
    const embedding = getTableColumns(graph_entities).embedding;
    // The custom pgvector type renders as vector(1536) — same as embeddings.vector.
    expect(embedding.getSQLType()).toBe('vector(1536)');
  });
});
