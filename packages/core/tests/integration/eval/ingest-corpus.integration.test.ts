/**
 * M10 T1.2 — teste de integração da ingestão do corpus, contra pgvector REAL.
 *
 * Este é o teste que prova a afirmação central do milestone: **o harness ingere o próprio
 * corpus**, e por isso o eval roda numa máquina sem banco pré-populado. Sem ele, "auto-contido"
 * seria desenho, não código.
 *
 * O caso que mais importa é `test_ingestao_e_idempotente`: ele prova a idempotência por
 * OBSERVAÇÃO, não por leitura do código. Se ela falhar, o corpus duplica e o `recall@k` sobe
 * — um número errado com cara de certo.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { stubEmbed } from '../../../src/domain/embedders/index.js';
import { loadGoldenSet } from '../../../eval/dataset-loader.js';
import {
  evalCollectionId,
  ingestCorpus,
  purgeEvalCorpus,
} from '../../../eval/ingest-corpus.js';
import { getPool } from '../_helpers/db.js';

const DATASET = 'itest';
const GOLDEN_DIR = new URL('../../../eval/fixtures/v1', import.meta.url).pathname;

describe('ingestão do corpus do golden set (M10 T1.2)', () => {
  beforeAll(async () => {
    await purgeEvalCorpus(await getPool(), DATASET);
  });

  afterAll(async () => {
    // Limpa o que este teste criou, sem TRUNCATE — truncar é o que quebrou as lanes no
    // `db4adcd3`, e o eval é um terceiro escritor nas mesmas tabelas.
    await purgeEvalCorpus(await getPool(), DATASET);
  });

  it('test_ingere_o_corpus_versionado_e_o_gold_resolve_no_banco', async () => {
    const pool = await getPool();
    const set = loadGoldenSet(GOLDEN_DIR);

    const r = await ingestCorpus(pool, set.corpus, { datasetId: DATASET, embedBatch: (t) => Promise.resolve(t.map(stubEmbed)) });

    expect(r.documents).toBe(Object.keys(set.corpus).length);
    expect(r.chunks).toBe(r.documents);

    // A propriedade que torna o benchmark reproduzível: todo gold ID dos qrels tem um
    // documento correspondente NO BANCO, derivado do arquivo — não de um estado prévio.
    const goldIds = new Set(Object.values(set.qrels).flatMap((j) => Object.keys(j)));
    for (const goldId of goldIds) {
      const { rowCount } = await pool.query(
        `SELECT 1 FROM documents WHERE id = $1 AND collection_id = $2`,
        [`eval:${DATASET}:${goldId}`, evalCollectionId(DATASET)],
      );
      expect(rowCount, `gold '${goldId}' não resolveu no banco`).toBe(1);
    }
  });

  it('test_ingestao_e_idempotente', async () => {
    const pool = await getPool();
    const set = loadGoldenSet(GOLDEN_DIR);

    const antes = await pool.query(`SELECT count(*)::int AS n FROM documents WHERE id LIKE $1`, [
      `eval:${DATASET}:%`,
    ]);

    // Segunda execução sobre o mesmo corpus.
    const r = await ingestCorpus(pool, set.corpus, { datasetId: DATASET, embedBatch: (t) => Promise.resolve(t.map(stubEmbed)) });

    const depois = await pool.query(`SELECT count(*)::int AS n FROM documents WHERE id LIKE $1`, [
      `eval:${DATASET}:%`,
    ]);

    // Idempotência OBSERVADA: nada novo entrou, e a função reporta honestamente que pulou.
    expect(depois.rows[0].n).toBe(antes.rows[0].n);
    expect(r.documents).toBe(0);
    expect(r.skipped).toBe(Object.keys(set.corpus).length);
  });

  it('test_corpus_fica_isolado_na_colecao_propria_do_eval', async () => {
    const pool = await getPool();

    const { rows } = await pool.query(
      `SELECT DISTINCT collection_id FROM documents WHERE id LIKE $1`,
      [`eval:${DATASET}:%`],
    );

    // Sem namespace próprio, ou o eval atropela as outras lanes ou elas atropelam o baseline.
    expect(rows).toHaveLength(1);
    expect(rows[0].collection_id).toBe(evalCollectionId(DATASET));
  });
});
