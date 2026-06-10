import { describe, expect, it } from 'vitest';
import { makeId } from '../../_shared/id.js';
import { AnswerSchema, AnswerStatusSchema } from '../answer.js';
import { CitationSchema } from '../citation.js';
import { CreateAnswerParamsSchema } from '../create-answer-params.js';

describe('AnswerStatusSchema (4-state)', () => {
  it.each([['pending'], ['in_progress'], ['completed'], ['failed']])(
    'accepts %s',
    (s) => {
      expect(AnswerStatusSchema.safeParse(s).success).toBe(true);
    },
  );
});

describe('CreateAnswerParamsSchema', () => {
  it('requires query', () => {
    expect(
      CreateAnswerParamsSchema.safeParse({ model: 'gpt-4.1-mini' }).success,
    ).toBe(false);
  });

  it('requires model — NO default (EC-7 MUST FIX)', () => {
    expect(CreateAnswerParamsSchema.safeParse({ query: 'q' }).success).toBe(false);
  });

  it('accepts query + model', () => {
    const parsed = CreateAnswerParamsSchema.safeParse({
      query: 'q',
      model: 'gpt-4.1-mini',
    });
    expect(parsed.success).toBe(true);
  });

  it('defaults stream=false and include_citations=true', () => {
    const parsed = CreateAnswerParamsSchema.parse({ query: 'q', model: 'x' });
    expect(parsed.stream).toBe(false);
    expect(parsed.include_citations).toBe(true);
  });

  it('rejects unknown top-level keys (strict)', () => {
    expect(
      CreateAnswerParamsSchema.safeParse({
        query: 'q',
        model: 'x',
        unknown: true,
      }).success,
    ).toBe(false);
  });
});

describe('CitationSchema', () => {
  it('requires document_id + chunk_id', () => {
    expect(CitationSchema.safeParse({ document_id: 'd', chunk_id: 'c' }).success).toBe(true);
    expect(CitationSchema.safeParse({ document_id: 'd' }).success).toBe(false);
  });
});

describe('AnswerSchema', () => {
  it('round-trips with status=in_progress and answer=null', () => {
    const a = {
      id: makeId('ans'),
      status: 'in_progress',
      answer: null,
      citations: [],
      trace_id: 'trace_x',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(AnswerSchema.safeParse(a).success).toBe(true);
  });
});
