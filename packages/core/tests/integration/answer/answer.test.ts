import { describe, expect, it } from 'vitest';
import { AnswerSchema } from '../../../src/contract/answer/answer.js';
import { CreateAnswerParamsSchema } from '../../../src/contract/answer/create-answer-params.js';
import { makeId } from '../../../src/contract/_shared/id.js';

/**
 * Answer integration tests are SHAPE-focused — the actual LLM call is out of
 * scope for this slice (PRD §RF-013). These tests verify the request/response
 * contract round-trips through Zod.
 */
describe('answer (renamed from /responses per D6) — shapes (T2.7)', () => {
  it('POST /answers — request contract requires query + model', () => {
    expect(
      CreateAnswerParamsSchema.safeParse({
        query: 'Posso pedir reembolso depois de 10 dias?',
        model: 'gpt-4.1-mini',
        include_citations: true,
        retrieve: { top_k: 8, rerank: true, strategy: 'hybrid' },
      }).success,
    ).toBe(true);
  });

  it('GET /answers/{id} — in_progress response has answer=null', () => {
    const inProgress = {
      id: makeId('ans'),
      status: 'in_progress' as const,
      answer: null,
      citations: [],
      trace_id: 'trace_xxx',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(AnswerSchema.safeParse(inProgress).success).toBe(true);
  });

  it('GET /answers/{id} — completed response with citations', () => {
    const completed = {
      id: makeId('ans'),
      status: 'completed' as const,
      answer: 'O reembolso pode ser solicitado em até 7 dias.',
      citations: [
        { document_id: makeId('doc'), chunk_id: makeId('chk'), source: 'https://x.y/z', page: 2 },
      ],
      confidence: 'high' as const,
      trace_id: 'trace_yyy',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(AnswerSchema.safeParse(completed).success).toBe(true);
  });
});
