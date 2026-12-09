/**
 * R4.1.7 T1.2 — Postgres-backed ChunksRepository (Drizzle).
 *
 * Read-only. No INSERT/UPDATE/DELETE — chunks are written by the ingest
 * pipeline (R4.1.3). EC-1 absorbed: pagination cursor = `index` (not `id`)
 * because the unique index `chunks_document_id_index(document_id, index)`
 * guarantees ordering + uniqueness per document.
 */
import { and, asc, eq, gt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { chunks, embeddings } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import type {
  ChunkRecord,
  ChunksRepository,
  ListChunksOptions,
  PaginatedChunkList,
} from './chunks-store.js';

const DEFAULT_LIMIT = 50;

type ChunkRow = typeof chunks.$inferSelect;

function mapRow(row: ChunkRow): ChunkRecord {
  return {
    id: row.id,
    document_id: row.document_id,
    workspace_id: row.workspace_id,
    collection_id: row.collection_id,
    index: row.index,
    text: row.text,
    metadata: row.metadata as Record<string, unknown>,
    token_count: row.token_count,
    page_number: row.page_number,
    section_title: row.section_title,
    created_at: row.created_at.toISOString(),
  };
}

export function createPostgresChunksRepository(pool: Pool): ChunksRepository {
  const db = drizzle(pool);

  return {
    async listByDocumentId(
      workspaceId: string,
      documentId: string,
      opts?: ListChunksOptions,
    ): Promise<PaginatedChunkList> {
      const limit = opts?.limit ?? DEFAULT_LIMIT;
      const cursorIndex = opts?.cursor ?? null;
      const conditions = [
        eq(chunks.workspace_id, workspaceId),
        eq(chunks.document_id, documentId),
        ...(cursorIndex !== null ? [gt(chunks.index, cursorIndex)] : []),
      ];
      const rows = await db
        .select()
        .from(chunks)
        .where(and(...conditions))
        .orderBy(asc(chunks.index))
        .limit(limit);
      const items = rows.map(mapRow);
      const next_cursor =
        items.length === limit ? (items[items.length - 1]?.index ?? null) : null;
      return { items, next_cursor };
    },

    async getById(workspaceId: string, chunkId: string): Promise<ChunkRecord | null> {
      const rows = await db
        .select()
        .from(chunks)
        .where(and(eq(chunks.workspace_id, workspaceId), eq(chunks.id, chunkId)))
        .limit(1);
      return rows[0] === undefined ? null : mapRow(rows[0]);
    },

    async deleteByDocumentId(workspaceId: string, documentId: string): Promise<number> {
      const result = await db
        .delete(chunks)
        .where(and(eq(chunks.workspace_id, workspaceId), eq(chunks.document_id, documentId)))
        .returning({ id: chunks.id });
      return result.length;
    },

    async updateText(workspaceId: string, chunkId: string, text: string, embedding: number[]): Promise<ChunkRecord | null> {
      // chunk-edit: text lives on `chunks`; the vector lives on the separate
      // `embeddings` table (chunk_id FK). Update both atomically so retrieval
      // (which vector-searches `embeddings`) reflects the edited text.
      return await db.transaction(async (tx) => {
        const rows = await tx
          .update(chunks)
          .set({ text })
          .where(and(eq(chunks.workspace_id, workspaceId), eq(chunks.id, chunkId)))
          .returning();
        if (rows[0] === undefined) return null;
        await tx.update(embeddings).set({ vector: embedding }).where(eq(embeddings.chunk_id, chunkId));
        return mapRow(rows[0]);
      });
    },
  };
}
