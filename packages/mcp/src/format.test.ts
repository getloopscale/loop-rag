import type { Citation, RetrievalResponse, ScoredChunk } from '@usetheo/rag-sdk';
import { describe, expect, it } from 'vitest';

import { type AnswerLike, formatAnswer, formatRetrieval } from './format.js';

const citation = (document_id: string, chunk_id: string): Citation => ({ document_id, chunk_id });

const chunk = (over: Partial<ScoredChunk> = {}): ScoredChunk => ({
  id: 'c1',
  text: 'the capital of France is Paris',
  score: 0.91,
  index: 0,
  metadata: {},
  document_id: 'doc-1',
  document_name: 'geo.md',
  document_metadata: {},
  links: {},
  content_type: 'text',
  ...over,
});

describe('formatAnswer', () => {
  it('includes the answer text, citations, and confidence (M0/M1)', () => {
    // Arrange
    const answer: AnswerLike = {
      answer: 'Paris is the capital of France.',
      citations: [citation('doc-1', 'c1'), citation('doc-2', 'c7')],
      confidence: 'high',
    };

    // Act
    const text = formatAnswer(answer);

    // Assert
    expect(text).toContain('Paris is the capital of France.');
    expect(text).toContain('doc-1');
    expect(text).toContain('doc-2');
    expect(text.toLowerCase()).toContain('confidence');
    expect(text.toLowerCase()).toContain('high');
  });

  it('handles a null answer and empty citations without printing "undefined"', () => {
    // Arrange
    const answer: AnswerLike = { answer: null, citations: [] };

    // Act
    const text = formatAnswer(answer);

    // Assert
    expect(text).not.toContain('undefined');
    expect(text.length).toBeGreaterThan(0);
  });

  it('omits the confidence line when confidence is absent', () => {
    // Arrange
    const answer: AnswerLike = { answer: 'x', citations: [] };

    // Act
    const text = formatAnswer(answer);

    // Assert
    expect(text.toLowerCase()).not.toContain('confidence:');
  });
});

describe('formatRetrieval', () => {
  it('renders each result with a citation marker and the document name', () => {
    // Arrange
    const resp: RetrievalResponse = {
      trace_id: 'tr-1',
      results: [chunk(), chunk({ id: 'c2', document_id: 'doc-2', document_name: 'hist.md' })],
    };

    // Act
    const text = formatRetrieval(resp);

    // Assert
    expect(text).toContain('[1]');
    expect(text).toContain('[2]');
    expect(text).toContain('geo.md');
    expect(text).toContain('hist.md');
  });

  it('handles an empty result set gracefully', () => {
    // Arrange
    const resp: RetrievalResponse = { trace_id: 'tr-0', results: [] };

    // Act
    const text = formatRetrieval(resp);

    // Assert
    expect(text).not.toContain('undefined');
    expect(text.toLowerCase()).toContain('no result');
  });
});
