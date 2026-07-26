/**
 * R4.1.7 T1.1 — ChunksRepository interface + in-memory impl.
 *
 * Read-only repository for chunks. The ingest pipeline (R4.1.3) is the sole
 * writer; this interface exposes only reads. Per ADR D1, no mutation methods.
 *
 * EC-1 absorbed: cursor pagination uses `index` as cursor key (not `id`)
 * because the unique index `chunks_document_id_index(document_id, index)`
 * guarantees ordering + uniqueness per document.
 */

export interface ChunkRecord {
  readonly id: string;
  readonly document_id: string;
  /** issue #60 — store-layer workspace backstop (invariant #2). Internal; not exposed in API responses. */
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly index: number;
  readonly text: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly token_count: number | null;
  readonly page_number: number | null;
  readonly section_title: string | null;
  readonly created_at: string;
}

export interface PaginatedChunkList {
  readonly items: readonly ChunkRecord[];
  readonly next_cursor: number | null;
}

export interface ListChunksOptions {
  readonly limit?: number | undefined;
  readonly cursor?: number | null | undefined;
}

export interface ChunksRepository {
  listByDocumentId(
    workspaceId: string,
    documentId: string,
    opts?: ListChunksOptions,
  ): Promise<PaginatedChunkList>;
  getById(workspaceId: string, chunkId: string): Promise<ChunkRecord | null>;
  /** EC-2 (r4-api-documents-file-upload): delete all chunks for a document before content replacement re-ingest. */
  deleteByDocumentId(workspaceId: string, documentId: string): Promise<number>;
  /** chunk-edit: update a chunk text + re-embedded vector (workspace-scoped). null = not found/cross-workspace. */
  updateText(workspaceId: string, chunkId: string, text: string, embedding: number[]): Promise<ChunkRecord | null>;
}

/** In-memory impl + seed method for test fixtures. */
export function createInMemoryChunksRepository(): ChunksRepository & {
  seed(chunk: ChunkRecord): ChunkRecord;
} {
  const store = new Map<string, ChunkRecord>();

  return {
    seed(chunk: ChunkRecord): ChunkRecord {
      store.set(chunk.id, chunk);
      return chunk;
    },

    listByDocumentId(
      workspaceId: string,
      documentId: string,
      opts?: ListChunksOptions,
    ): Promise<PaginatedChunkList> {
      const limit = opts?.limit ?? 50;
      const cursorIndex = opts?.cursor ?? null;
      const forDoc = Array.from(store.values())
        .filter((c) => c.workspace_id === workspaceId && c.document_id === documentId)
        .sort((a, b) => a.index - b.index);
      const startIdx =
        cursorIndex === null ? 0 : forDoc.findIndex((c) => c.index > cursorIndex);
      if (startIdx < 0) return Promise.resolve({ items: [], next_cursor: null });
      const page = forDoc.slice(startIdx, startIdx + limit);
      const next_cursor =
        page.length === limit ? (page[page.length - 1]?.index ?? null) : null;
      return Promise.resolve({ items: page, next_cursor });
    },

    getById(workspaceId: string, chunkId: string): Promise<ChunkRecord | null> {
      const chunk = store.get(chunkId);
      return Promise.resolve(chunk?.workspace_id === workspaceId ? chunk : null);
    },

    deleteByDocumentId(workspaceId: string, documentId: string): Promise<number> {
      let count = 0;
      for (const [id, chunk] of store) {
        if (chunk.workspace_id === workspaceId && chunk.document_id === documentId) {
          store.delete(id);
          count++;
        }
      }
      return Promise.resolve(count);
    },

    // `embedding` is intentionally omitted: the in-memory store has no vector column.
    // A function of lower arity structurally satisfies the interface, so dropping the
    // parameter is cleaner than an unused-var suppression.
    updateText(workspaceId: string, chunkId: string, text: string): Promise<ChunkRecord | null> {
      const chunk = store.get(chunkId);
      if (chunk === undefined || chunk.workspace_id !== workspaceId) return Promise.resolve(null);
      const updated: ChunkRecord = { ...chunk, text };
      store.set(chunkId, updated);
      return Promise.resolve(updated);
    },
  };
}
