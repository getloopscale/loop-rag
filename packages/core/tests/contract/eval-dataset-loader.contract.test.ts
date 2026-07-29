/**
 * M10 T1.2 — testes do carregador do golden set.
 *
 * Rodam **sem Postgres e sem chave**: usam `tempfile` para montar golden sets em disco,
 * o mesmo mecanismo do `test_evaluation_offline_retrieval_check.py` do lightrag que o
 * blueprint (Q2) identificou como a forma de cobrir esta fronteira offline.
 *
 * A fronteira coberta aqui é a que nenhum teste de métrica cobre: **ler do disco e
 * recusar o que não presta antes de medir**.
 */
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { EvalDatasetError } from '../../src/domain/eval/dataset.js';
import {
  corpusIdFromDocumentId,
  evalDocumentId,
  loadGoldenSet,
} from '../../eval/dataset-loader.js';

const dirs: string[] = [];

function makeDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'eval-golden-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(body));
  }
  return dir;
}

const CORPUS = { 'doc-1': { id: 'doc-1', title: 'T', text: 'Uma coleção agrupa documentos.' } };
const QUERIES = [{ id: 'q-1', question: 'O que é uma coleção?' }];
const QRELS = { 'q-1': { 'doc-1': 1 } };

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('carregador do golden set (M10 T1.2)', () => {
  it('test_carrega_golden_set_valido_do_disco', () => {
    const dir = makeDir({ 'corpus.json': CORPUS, 'queries.json': QUERIES, 'qrels.json': QRELS });

    const set = loadGoldenSet(dir);

    expect(Object.keys(set.corpus)).toEqual(['doc-1']);
    expect(set.queries).toHaveLength(1);
  });

  it('test_falha_claro_quando_um_dos_tres_arquivos_falta', () => {
    // Só dois dos três — o modo de falha mais provável de todos, e o que um ENOENT cru
    // torna caro de diagnosticar.
    const dir = makeDir({ 'corpus.json': CORPUS, 'queries.json': QUERIES });

    expect(() => loadGoldenSet(dir)).toThrow(EvalDatasetError);
    expect(() => loadGoldenSet(dir)).toThrow(/qrels\.json/u);
  });

  it('test_falha_claro_quando_json_e_invalido', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-golden-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'corpus.json'), '{ isto não é json');

    expect(() => loadGoldenSet(dir)).toThrow(EvalDatasetError);
    expect(() => loadGoldenSet(dir)).toThrow(/não é JSON válido/u);
  });

  it('test_carregador_valida_e_recusa_gold_em_template', () => {
    // A validação não é separável do carregamento: deixar passar aqui empurraria o
    // defeito da #183 para o meio da execução, onde ele vira recall@k errado.
    const dir = makeDir({
      'corpus.json': CORPUS,
      'queries.json': QUERIES,
      'qrels.json': { 'q-1': { '<replace-with-doc-id>': 1 } },
    });

    expect(() => loadGoldenSet(dir)).toThrow(/template/u);
  });

  it('test_carrega_o_golden_set_versionado_do_repositorio', () => {
    // Guarda contra o próprio fixture apodrecer: se alguém editar `eval/fixtures/v1/`
    // e quebrar o contrato, este teste falha no PR e não no dia do eval.
    const set = loadGoldenSet(join(__dirname, '..', '..', 'eval', 'fixtures', 'v1'));

    expect(Object.keys(set.corpus).length).toBeGreaterThanOrEqual(20);
    expect(set.queries.length).toBeGreaterThanOrEqual(20);
  });

  it('test_document_id_e_deterministico_e_reversivel', () => {
    const a = evalDocumentId('v1', 'readme-03');
    const b = evalDocumentId('v1', 'readme-03');

    // Determinístico: é o que faz a ingestão ser idempotente por construção (EC-3),
    // em vez de idempotente por promessa.
    expect(a).toBe(b);
    expect(a).toBe('eval:v1:readme-03');
    // Reversível: o resultado da recuperação precisa voltar ao id do corpus para ser
    // pontuado contra os qrels — é o `metadata.doc_id` do beir.py:72.
    expect(corpusIdFromDocumentId(a)).toBe('readme-03');
  });

  it('test_document_id_de_outro_namespace_nao_e_confundido_com_corpus', () => {
    // Caso negativo: um id que não é do eval não deve ser interpretado como se fosse.
    expect(corpusIdFromDocumentId('doc_abc123')).toBeUndefined();
  });
});
