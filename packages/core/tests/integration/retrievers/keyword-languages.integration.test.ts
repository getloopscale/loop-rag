/** Keyword search finds passages in English, Portuguese and Spanish, by the words a person types (#359). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from 'looprag-contract/_shared';
import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { createHybridRetriever, createKeywordRetriever } from '../../../src/domain/retrievers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const COLLECTION = makeId('col');
const PASSAGES = [
  'A configuração do servidor fica em config.yaml.',
  'Política de férias',
  'Para cancelar o plano, acesse Configurações',
  'férias dos funcionários',
  'The refund was issued on Monday.',
  'La política de vacaciones cambia en enero.',
  'Las facturas se envían por correo.',
  'The TL-40 sensor stores 20,000 readings.',
  'The billing plan of the server room',
  'The TL-45 sensor and the TL-400 sensor',
  'Ocorrência 9035 em Aroeira',
];

async function search(query: string): Promise<{ text: string; score: number }[]> {
  const retriever = createKeywordRetriever({ pool: await getPool() });
  return retriever.retrieve(RetrieveParamsSchema.parse({ query, top_k: 9, strategy: 'keyword', collection: COLLECTION }));
}
const texts = async (query: string): Promise<string[]> => (await search(query)).map((c) => c.text);

describeIntegration('keyword search in three languages', () => {
  setupCleanDb({ beforeEach, afterAll });
  beforeEach(async () => {
    const pool = await getPool();
    const document = makeId('doc');
    await pool.query("INSERT INTO collections (id, name) VALUES ($1, 'languages')", [COLLECTION]);
    await pool.query(
      "INSERT INTO documents (id, collection_id, status, name, source_type) VALUES ($1, $2, 'ready', 'doc', 'raw')",
      [document, COLLECTION],
    );
    for (const [index, text] of PASSAGES.entries()) {
      await pool.query('INSERT INTO chunks (id, document_id, collection_id, index, text) VALUES ($1, $2, $3, $4, $5)', [
        makeId('chk'), document, COLLECTION, index, text,
      ]);
    }
  });

  it.each([
    ['configurações do servidor', 'A configuração do servidor fica em config.yaml.'],
    ['politica de ferias', 'Política de férias'],
    ['Como faço para cancelar o plano?', 'Para cancelar o plano, acesse Configurações'],
    ['férias do funcionário', 'férias dos funcionários'],
    ['refund issued', 'The refund was issued on Monday.'],
    ['When are refunds issued to customers?', 'The refund was issued on Monday.'],
    ['politica de vacacion en enero', 'La política de vacaciones cambia en enero.'],
    ['¿Cuándo envían la factura?', 'Las facturas se envían por correo.'],
    ['config.yaml', 'A configuração do servidor fica em config.yaml.'],
    ['TL-40', 'The TL-40 sensor stores 20,000 readings.'],
  ])('%s', async (question, passage) => {
    expect((await texts(question))[0]).toBe(passage);
  });

  it('takes a code as one word, and not as its letters or its number', async () => {
    expect(await texts('TL-40')).toEqual(['The TL-40 sensor stores 20,000 readings.']);
    expect(await texts('tl-400?')).toEqual(['The TL-45 sensor and the TL-400 sensor']);
    expect(await texts('TL-4')).toEqual([]);
  });

  it('puts the passage with more words of the question first, with a score up to 1', async () => {
    const found = await search('cancelar plano servidor plano plano');
    expect(found[0]?.text).toBe('Para cancelar o plano, acesse Configurações');
    expect(found.map((c) => c.score)).toEqual([...found.map((c) => c.score)].sort((a, b) => b - a));
    expect(found.every((c) => c.score > 0 && c.score <= 1)).toBe(true);
  });

  it('puts the passage with the rare word of the question above those with more of its common words', async () => {
    const pool = await getPool();
    for (let month = 1; month <= 20; month += 1) {
      await pool.query(
        `INSERT INTO chunks (id, document_id, collection_id, index, text)
         SELECT $1, id, collection_id, $2, $3 FROM documents WHERE collection_id = $4`,
        [makeId('chk'), 100 + month, `The monthly sales report, part ${month}`, COLLECTION],
      );
    }

    expect((await texts('monthly sales report of Aroeira'))[0]).toBe('Ocorrência 9035 em Aroeira');
  });

  it('does not find a passage by a word that is empty in one of the languages', async () => {
    expect(await texts('the of on')).toEqual([]);
    expect(await texts('como para de')).toEqual([]);
  });

  it('keeps quotes for words that go together and - for words to leave out', async () => {
    expect(await texts('"billing plan"')).toEqual(['The billing plan of the server room']);
    expect(await texts('"plan billing"')).toEqual([]);
    expect(await texts('férias -funcionários')).toEqual(['Política de férias']);
  });

  it('gives the hybrid search only the passages with every word, in any of the languages', async () => {
    // The passages have no embedding, so what the hybrid search returns here comes from the words.
    const hybrid = createHybridRetriever({
      pool: await getPool(),
      embedder: {
        provider: 'stub' as const,
        model: 'stub',
        embed: async (text: string) => stubEmbed(text),
        embedBatch: async (all: string[]) => all.map((text) => stubEmbed(text)),
      },
    });
    const found = async (query: string): Promise<string[]> =>
      (await hybrid.retrieve(RetrieveParamsSchema.parse({ query, top_k: 9, strategy: 'hybrid', collection: COLLECTION }))).map(
        (c) => c.text,
      );

    expect(await found('configurações do servidor')).toEqual(['A configuração do servidor fica em config.yaml.']);
    expect(await found('politica vacacion')).toEqual(['La política de vacaciones cambia en enero.']);
    expect(await found('servidor cancelar sensor')).toEqual([]);
    // A code or a number says which passage it is, whatever the other words are.
    expect(await found('manutenção da bomba TL-40')).toEqual(['The TL-40 sensor stores 20,000 readings.']);
    expect(await found('incident 9035')).toEqual(['Ocorrência 9035 em Aroeira']);
    expect(await found('incident 9036')).toEqual([]);
    expect(await found('"billing plan" 9035')).toEqual([]);
  });

  it.each(["it's a \\ test' & ( | !", '"', '-', '<->', ':*', "O'Reilly \\'", '!!!', '"" -"" ()'])(
    'does not fail with %s',
    async (question) => {
      await expect(texts(question)).resolves.toBeInstanceOf(Array);
    },
  );
});
