import { describe, expect, it } from 'vitest';

import { capChunksPerDocument } from '../../../src/domain/retrievers/_internal/cap-per-document.js';
import type { ScoredChunk } from '../../../src/contract/chunk/scored-chunk.js';

/** Minimal ScoredChunk factory for the pure-cap unit (M10 T1.1). */
function chunk(id: string, documentId: string, score: number): ScoredChunk {
  return {
    id,
    // `content_type` e obrigatorio em `ScoredChunk` e este fixture o omitia — o typecheck
    // nunca viu porque `tests/**` estava fora do programa (#139). `'text'` e o unico valor
    // que a producao emite hoje (16 ocorrencias em src/), entao e o default fiel.
    content_type: 'text',
    text: `text-${id}`,
    score,
    index: 0,
    metadata: {},
    document_id: documentId,
    document_name: `doc-${documentId}`,
    document_metadata: {},
    links: {},
  };
}

describe('capChunksPerDocument (M10 T1.1 — per-document result cap)', () => {
  it('test_caps_each_document_to_one_when_max_is_1', () => {
    // Arrange: d1 contributes 2 chunks, d2 contributes 1.
    const input = [
      chunk('a', 'd1', 0.9),
      chunk('b', 'd1', 0.8),
      chunk('c', 'd2', 0.7),
    ];
    // Act
    const out = capChunksPerDocument(input, 1);
    // Assert: each document appears at most once, highest-score kept, order preserved.
    expect(out.map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('test_is_noop_when_max_exceeds_available', () => {
    const input = [chunk('a', 'd1', 0.9), chunk('b', 'd1', 0.8)];
    const out = capChunksPerDocument(input, 5);
    expect(out).toEqual(input);
  });

  it('test_returns_empty_for_empty_input', () => {
    expect(capChunksPerDocument([], 3)).toEqual([]);
  });

  it('test_preserves_score_order_across_documents', () => {
    const input = [
      chunk('a', 'd1', 0.95),
      chunk('b', 'd2', 0.90),
      chunk('c', 'd1', 0.85),
      chunk('d', 'd2', 0.80),
      chunk('e', 'd1', 0.75),
    ];
    // maxPerDoc=2 → d1 keeps a,c ; d2 keeps b,d ; e dropped. Order preserved.
    const out = capChunksPerDocument(input, 2);
    expect(out.map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('test_does_not_mutate_input', () => {
    const input = [chunk('a', 'd1', 0.9), chunk('b', 'd1', 0.8)];
    const snapshot = input.map((c) => c.id);
    capChunksPerDocument(input, 1);
    expect(input.map((c) => c.id)).toEqual(snapshot);
  });
});
