import type { Citation, RetrievalResponse, ScoredChunk } from 'looprag';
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

describe('the other places of a text (#546)', () => {
  const places = (count: number) => Array.from({ length: count }, (_, n) => ({ document_id: `d${n}`, name: `copy-${n}.md` }));

  it('names them in a citation and in a result', () => {
    const line = '\n    Same text in: copy-0.md (document d0), copy-1.md (document d1)';
    const answer = { answer: 'Paris.', citations: [{ ...citation('doc-1', 'c1'), also_in: places(2) }], retrieved_chunks: [chunk()] };
    expect(formatAnswer(answer)).toContain(`the capital of France is Paris${line}`);
    expect(formatRetrieval({ trace_id: 't', results: [chunk({ also_in: places(2) })] })).toContain(line);
  });

  it('counts the ones that it does not name', () => {
    const text = formatRetrieval({ trace_id: 't', results: [chunk({ also_in: places(7) })] });
    expect(text).toContain('copy-4.md (document d4) and 2 more');
    expect(text).not.toContain('copy-5.md');
  });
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

  it('shows the name of the document and the cited text of each source (#384)', () => {
    const answer = {
      answer: 'Paris.',
      citations: [citation('doc-1', 'c1'), citation('doc-2', 'c7')],
      retrieved_chunks: [chunk(), chunk({ id: 'c9', text: 'not cited' })],
    };
    const text = formatAnswer(answer);
    expect(text).toContain('[1] geo.md (document doc-1, chunk c1)\n    the capital of France is Paris');
    expect(text).toContain('[2] document doc-2 (chunk c7)');
    expect(text).not.toContain('not cited');
  });

  it('shows the pages of a source that is a PDF (#363)', () => {
    const answer = { answer: 'Paris.', retrieved_chunks: [chunk()] };
    expect(formatAnswer({ ...answer, citations: [{ ...citation('doc-1', 'c1'), page: 3 }] })).toContain('[1] geo.md, page 3 (document doc-1');
    expect(formatAnswer({ ...answer, citations: [{ ...citation('doc-1', 'c1'), page: 3, last_page: 4 }] })).toContain('geo.md, pages 3-4 (');
  });

  it('says when the documents have no answer, and shows the closest passages (#364)', () => {
    const none = { answer: 'Não consigo responder com base nos documentos.', outcome: 'no_evidence' as const, citations: [] };

    const text = formatAnswer({ ...none, retrieved_chunks: [chunk()] });
    expect(text).toContain('Outcome: no_evidence');
    expect(text).toContain('Closest passages, which do not answer it:\n[1] geo.md (document doc-1, chunk c1)\n    the capital of France');
    expect(formatAnswer({ ...none, retrieved_chunks: [] })).not.toContain('Closest passages');
    expect(formatAnswer({ ...none, outcome: 'answered', retrieved_chunks: [chunk()] })).not.toContain('Closest passages');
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
