/**
 * r4-api-elements T3.2 — Postgres-backed ElementsRepository (Drizzle).
 *
 * Read API (listByDocumentId cursor, getById, deleteByDocumentId) mirrors
 * chunks-store-pg. `insertMany` is the ingest writer: a single multi-row insert
 * with ON CONFLICT (document_id, index) DO NOTHING (EC-4 idempotency), guarded
 * against the empty array (EC-2).
 */
import type { Element, ElementLocation } from '@usetheo/rag/contract/element';
import { elements } from '@usetheo/rag/vectorstore';
import { and, asc, eq, gt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import {
  elementToRecord,
  recordToElement,
  type ElementRecord,
  type ElementsRepository,
  type ListElementsOptions,
  type PaginatedElementList,
} from './elements-store.js';


const DEFAULT_LIMIT = 50;

type ElementRow = typeof elements.$inferSelect;

function rowToRecord(row: ElementRow): ElementRecord {
  return {
    id: row.id,
    document_id: row.document_id,
    workspace_id: row.workspace_id,
    collection_id: row.collection_id,
    index: row.index,
    kind: row.kind as Element['kind'],
    text: row.text,
    location: row.location as ElementLocation,
    extra: row.extra as Record<string, unknown>,
    created_at: row.created_at.toISOString(),
  };
}

export function createPostgresElementsRepository(pool: Pool): ElementsRepository {
  const db = drizzle(pool);

  return {
    async insertMany(
      workspaceId: string,
      collectionId: string,
      els: readonly Element[],
    ): Promise<number> {
      if (els.length === 0) return 0; // EC-2
      const rows = els.map((el) => {
        const rec = elementToRecord(el, collectionId, workspaceId);
        return {
          id: rec.id,
          document_id: rec.document_id,
          workspace_id: rec.workspace_id,
          collection_id: rec.collection_id,
          index: rec.index,
          kind: rec.kind,
          text: rec.text,
          location: rec.location,
          extra: rec.extra,
        };
      });
      const result = await db
        .insert(elements)
        .values(rows)
        .onConflictDoNothing({ target: [elements.document_id, elements.index] }) // EC-4
        .returning({ id: elements.id });
      return result.length;
    },

    async listByDocumentId(
      workspaceId: string,
      documentId: string,
      opts?: ListElementsOptions,
    ): Promise<PaginatedElementList> {
      const limit = opts?.limit ?? DEFAULT_LIMIT;
      const cursorIndex = opts?.cursor ?? null;
      const conditions = [
        eq(elements.workspace_id, workspaceId),
        eq(elements.document_id, documentId),
        ...(cursorIndex !== null ? [gt(elements.index, cursorIndex)] : []),
      ];
      const rows = await db
        .select()
        .from(elements)
        .where(and(...conditions))
        .orderBy(asc(elements.index))
        .limit(limit);
      const items = rows.map((r) => recordToElement(rowToRecord(r)));
      const next_cursor = items.length === limit ? (items[items.length - 1]?.index ?? null) : null;
      return { items, next_cursor };
    },

    async getById(workspaceId: string, elementId: string): Promise<Element | null> {
      const rows = await db
        .select()
        .from(elements)
        .where(and(eq(elements.workspace_id, workspaceId), eq(elements.id, elementId)))
        .limit(1);
      return rows[0] === undefined ? null : recordToElement(rowToRecord(rows[0]));
    },

    async deleteByDocumentId(workspaceId: string, documentId: string): Promise<number> {
      const result = await db
        .delete(elements)
        .where(and(eq(elements.workspace_id, workspaceId), eq(elements.document_id, documentId)))
        .returning({ id: elements.id });
      return result.length;
    },
  };
}
