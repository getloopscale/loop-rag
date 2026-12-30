/** A conversation, with a real model and PostgreSQL (#375). It runs only where there is a key. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { makeId } from 'looprag-contract/_shared';

import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/openai-llm-provider.js';
import { answerImpl } from '../../../src/domain/pipeline/answer.js';
import type { PipelineDeps } from '../../../src/domain/pipeline/types.js';
import { createKeywordRetriever } from '../../../src/domain/retrievers/keyword-retriever.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const COLLECTION = makeId('col');
const PAGES = {
  vacation: 'Every employee has 30 days of vacation a year. The manager approves the dates.',
  sick: 'An employee who is sick stays home with full pay for up to 15 days a year. A doctor signs a note after the third day.',
  parking: 'The parking garage of the Lisbon office opens at 7 and has 40 places.',
};
const TURNS = [{ question: 'How many days of vacation do I have?', answer: 'You have 30 days of vacation a year. [abc1234]' }];

describe.skipIf(!process.env['OPENAI_API_KEY'])('a follow-up question', () => {
  describeIntegration('with a real model', () => {
    setupCleanDb({ beforeEach, afterAll });
    beforeEach(async () => {
      const pool = await getPool();
      await pool.query("INSERT INTO collections (id, name) VALUES ($1, 'rules')", [COLLECTION]);
      for (const [name, text] of Object.entries(PAGES)) {
        const document = makeId('doc');
        await pool.query("INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1, $2, 'ready', $3, 'raw')", [document, COLLECTION, name]);
        await pool.query('INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1, $2, $3, 0, $4)', [makeId('chk'), document, COLLECTION, text]);
      }
    });

    const ask = async (question: string) => {
      const pool = await getPool();
      const deps = { pool, retriever: createKeywordRetriever({ pool }), llmProvider: createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! }) } as unknown as PipelineDeps;
      const answer = await answerImpl(deps, question, { collection: COLLECTION, previous_turns: TURNS, top_k: 3, strategy: 'keyword' });
      const names = new Map(answer.retrieved_chunks?.map((chunk) => [chunk.document_id, chunk.document_name]));
      return { ...answer, cited: answer.citations.map((citation) => names.get(citation.document_id)) };
    };

    it('finds the page that the short question is about', async () => {
      const answer = await ask('and when I am sick?');
      expect(answer.searched_question).toMatch(/sick/i);
      expect(answer).toMatchObject({ outcome: 'answered', cited: expect.arrayContaining(['sick']) as unknown });
      expect(answer.answer).toContain('15');
    }, 60_000);

    it('is refused when no page covers it, after an answer that was not', async () => {
      // Not a case of the vacation, such as "when I adopt a dog": the rule for every employee answers that.
      const answer = await ask('and who pays for my training courses?');
      expect(answer, `${answer.searched_question} -> ${answer.answer}`).toMatchObject({ outcome: 'no_evidence', cited: [] });
    }, 60_000);

    it('leaves a new subject alone', async () => {
      const answer = await ask('When does the parking garage of the Lisbon office open?');
      expect(answer.searched_question).not.toMatch(/vacation/i);
      expect(answer.cited).toEqual(['parking']);
    }, 60_000);
  });
});
