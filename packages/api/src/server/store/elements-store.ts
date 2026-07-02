/**
 * r4-api-elements T3.2 — ElementsRepository (interface + in-memory impl) + the
 * Element↔ElementRecord mappers. Mirrors chunks-store: read-only API surface
 * (listByDocumentId cursor pagination, getById, deleteByDocumentId) plus an
 * ingest-only `insertMany` (the element-ingest orchestrator is the sole writer).
 *
 * Storage row (`ElementRecord`) flattens the discriminated `Element` union into
 * `kind` + nullable `text` + `location` + an `extra` bag for per-kind fields
 * (level/language/rows/has_header/caption). `recordToElement` rebuilds the union.
 */
import type { Element, ElementLocation } from '@usetheo/rag/contract/element';

/** Flattened storage shape for the `elements` table. */
export interface ElementRecord {
  readonly id: string;
  readonly document_id: string;
  /** issue #60 — store-layer workspace backstop (invariant #2). Internal; not exposed in API responses. */
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly index: number;
  readonly kind: Element['kind'];
  readonly text: string | null;
  readonly location: ElementLocation;
  readonly extra: Readonly<Record<string, unknown>>;
  readonly created_at: string;
}

export interface PaginatedElementList {
  readonly items: readonly Element[];
  readonly next_cursor: number | null;
}

export interface ListElementsOptions {
  readonly limit?: number | undefined;
  readonly cursor?: number | null | undefined;
}

export interface ElementsRepository {
  listByDocumentId(
    workspaceId: string,
    documentId: string,
    opts?: ListElementsOptions,
  ): Promise<PaginatedElementList>;
  getById(workspaceId: string, elementId: string): Promise<Element | null>;
  deleteByDocumentId(workspaceId: string, documentId: string): Promise<number>;
  /** Ingest-only: persist extracted elements for a document (sole writer). */
  insertMany(
    workspaceId: string,
    collectionId: string,
    elements: readonly Element[],
  ): Promise<number>;
}

/** Flatten a contract Element into a storage record. */
export function elementToRecord(
  el: Element,
  collectionId: string,
  workspaceId: string,
): ElementRecord {
  const base = {
    id: el.id,
    document_id: el.document_id,
    workspace_id: workspaceId,
    collection_id: collectionId,
    index: el.index,
    kind: el.kind,
    location: el.location,
    created_at: el.created_at,
  };
  switch (el.kind) {
    case 'text':
    case 'caption':
      return { ...base, text: el.text, extra: {} };
    case 'title':
      return { ...base, text: el.text, extra: { level: el.level } };
    case 'code':
      return { ...base, text: el.text, extra: { language: el.language } };
    case 'figure':
      return { ...base, text: null, extra: { caption: el.caption } };
    case 'table':
      return { ...base, text: null, extra: { rows: el.rows, has_header: el.has_header } };
  }
}

/** Rebuild a contract Element from a storage record. */
export function recordToElement(rec: ElementRecord): Element {
  const base = {
    id: rec.id,
    document_id: rec.document_id,
    index: rec.index,
    location: rec.location,
    created_at: rec.created_at,
  };
  const x = rec.extra;
  switch (rec.kind) {
    case 'text':
      return { ...base, kind: 'text', text: rec.text ?? '' };
    case 'caption':
      return { ...base, kind: 'caption', text: rec.text ?? '' };
    case 'title':
      return { ...base, kind: 'title', text: rec.text ?? '', level: Number(x['level'] ?? 1) };
    case 'code':
      return { ...base, kind: 'code', text: rec.text ?? '', language: (x['language'] as string | null) ?? null };
    case 'figure':
      return { ...base, kind: 'figure', caption: (x['caption'] as string | null) ?? null };
    case 'table':
      return {
        ...base,
        kind: 'table',
        rows: (x['rows'] as string[][] | undefined) ?? [],
        has_header: Boolean(x['has_header']),
      };
  }
}

/** In-memory impl + seed for test fixtures. */
export function createInMemoryElementsRepository(): ElementsRepository & {
  seed(record: ElementRecord): ElementRecord;
} {
  const store = new Map<string, ElementRecord>();

  return {
    seed(record: ElementRecord): ElementRecord {
      store.set(record.id, record);
      return record;
    },

    insertMany(
      workspaceId: string,
      collectionId: string,
      elements: readonly Element[],
    ): Promise<number> {
      if (elements.length === 0) return Promise.resolve(0); // EC-2
      let count = 0;
      for (const el of elements) {
        const rec = elementToRecord(el, collectionId, workspaceId);
        // EC-4: idempotent on (document_id, index) — skip if a row already there.
        const dup = Array.from(store.values()).some(
          (r) => r.document_id === rec.document_id && r.index === rec.index,
        );
        if (dup) continue;
        store.set(rec.id, rec);
        count++;
      }
      return Promise.resolve(count);
    },

    listByDocumentId(
      workspaceId: string,
      documentId: string,
      opts?: ListElementsOptions,
    ): Promise<PaginatedElementList> {
      const limit = opts?.limit ?? 50;
      const cursorIndex = opts?.cursor ?? null;
      const forDoc = Array.from(store.values())
        .filter((r) => r.workspace_id === workspaceId && r.document_id === documentId)
        .sort((a, b) => a.index - b.index);
      const startIdx = cursorIndex === null ? 0 : forDoc.findIndex((r) => r.index > cursorIndex);
      if (startIdx < 0) return Promise.resolve({ items: [], next_cursor: null });
      const page = forDoc.slice(startIdx, startIdx + limit);
      const next_cursor = page.length === limit ? (page[page.length - 1]?.index ?? null) : null;
      return Promise.resolve({ items: page.map(recordToElement), next_cursor });
    },

    getById(workspaceId: string, elementId: string): Promise<Element | null> {
      const rec = store.get(elementId);
      return Promise.resolve(
        rec === undefined || rec.workspace_id !== workspaceId ? null : recordToElement(rec),
      );
    },

    deleteByDocumentId(workspaceId: string, documentId: string): Promise<number> {
      let count = 0;
      for (const [id, rec] of store) {
        if (rec.workspace_id === workspaceId && rec.document_id === documentId) {
          store.delete(id);
          count++;
        }
      }
      return Promise.resolve(count);
    },
  };
}
