import type { Element } from '@usetheo/rag/contract/element';
import { describe, expect, it, vi } from 'vitest';

import { createInMemoryElementsRepository } from '../store/elements-store.js';

import { elementMetrics, formatFromMime, ingestElements } from './element-ingest.js';

function el(index: number): Element {
  return {
    id: `elt_${'a'.repeat(20)}${String(index).padStart(4, '0')}`,
    document_id: 'doc_1',
    index,
    location: { kind: 'char_index', start: index, end: index + 1 },
    created_at: '2026-06-21T00:00:00.000Z',
    kind: 'text',
    text: `p${index}`,
  };
}

describe('formatFromMime (D6)', () => {
  it('maps mime types to extractor formats', () => {
    expect(formatFromMime('text/markdown')).toBe('markdown');
    expect(formatFromMime('text/html')).toBe('html');
    expect(formatFromMime('application/pdf')).toBe('pdf');
    expect(formatFromMime('text/plain')).toBe('text');
    expect(formatFromMime(undefined)).toBe('text');
  });
});

describe('ingestElements (T4.1)', () => {
  it('test_element_ingest_dispatches_and_persists', async () => {
    const repository = createInMemoryElementsRepository();
    const extract = vi.fn(async () => [el(0), el(1)]);
    const before = elementMetrics.extracted_total;
    const n = await ingestElements({ repository, extract }, {
      documentId: 'doc_1',
      workspaceId: 'default',
      collectionId: 'col_1',
      content: '# hi',
      format: 'markdown',
    });
    expect(n).toBe(2);
    expect(extract).toHaveBeenCalledOnce();
    expect((await repository.listByDocumentId('default', 'doc_1')).items).toHaveLength(2);
    expect(elementMetrics.extracted_total).toBe(before + 2);
  });

  it('test_element_ingest_swallows_extractor_error', async () => {
    const repository = createInMemoryElementsRepository();
    const extract = vi.fn(async () => {
      throw new Error('boom');
    });
    const before = elementMetrics.extract_failed_total;
    const n = await ingestElements({ repository, extract }, {
      documentId: 'doc_1',
      workspaceId: 'default',
      collectionId: 'col_1',
      content: 'x',
      format: 'pdf',
    });
    expect(n).toBe(0); // never throws (D4)
    expect(elementMetrics.extract_failed_total).toBe(before + 1);
  });

  it('test_element_ingest_empty_document_no_failure', async () => {
    const repository = createInMemoryElementsRepository();
    const extract = vi.fn(async () => []);
    const beforeFail = elementMetrics.extract_failed_total;
    const n = await ingestElements({ repository, extract }, {
      documentId: 'doc_1',
      workspaceId: 'default',
      collectionId: 'col_1',
      content: '',
      format: 'text',
    });
    expect(n).toBe(0); // EC-2 — no elements, NOT a failure
    expect(elementMetrics.extract_failed_total).toBe(beforeFail);
  });
});
