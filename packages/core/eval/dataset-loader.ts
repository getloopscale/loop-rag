/**
 * M10 T1.2 — carregador do golden set.
 *
 * ── Por que ele mora aqui, e não em `src/domain/eval/` ──────────────────────────────
 * Ele lê disco. `rules/architecture.md § 2` mantém o domínio sem conhecimento de I/O, e
 * o contrato + a validação (`src/domain/eval/dataset.ts`) são puros justamente para
 * poderem ser testados sem um único arquivo. Esta é a metade suja, e ela fica na camada
 * de runner — a mesma separação que o `BeirEvaluator` faz: ele carrega e ingere, e injeta
 * o retriever pronto no avaliador.
 *
 * ── O que este módulo resolve (#183) ────────────────────────────────────────────────
 * Enquanto o gold ID vinha de um banco, o eval só rodava numa máquina onde alguém já
 * tinha ingerido os documentos certos — e essa condição nunca esteve registrada em lugar
 * nenhum. Carregando corpus e gold do MESMO diretório versionado, a execução deixa de
 * depender de estado prévio.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  EvalDatasetError,
  validateGoldenSet,
  type EvalCorpus,
  type EvalGoldenSet,
  type EvalQrels,
  type EvalQueries,
} from '../src/domain/eval/dataset.js';

/** Os três arquivos que compõem um golden set em disco. */
const FILES = ['corpus.json', 'queries.json', 'qrels.json'] as const;

function readJson(dir: string, file: string): unknown {
  const full = join(dir, file);
  let raw: string;
  try {
    raw = readFileSync(full, 'utf8');
  } catch (cause) {
    // Erro tipado NOMEANDO o arquivo esperado. Um `ENOENT` cru obriga quem o recebe a
    // adivinhar qual dos três faltou (`rules/error-handling.md § 2`).
    throw new EvalDatasetError(
      `golden set incompleto: '${full}' não pôde ser lido. ` +
        `Um golden set precisa dos três arquivos: ${FILES.join(', ')}.`,
    );
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new EvalDatasetError(`'${full}' não é JSON válido.`);
  }
}

/**
 * Carrega e **valida** o golden set de um diretório.
 *
 * A validação não é opcional nem separável: um carregador que devolvesse um set inválido
 * empurraria o defeito para o meio da execução, onde ele vira `recall@k` errado em vez de
 * erro. Falhar aqui é o ponto mais barato possível (`rules/error-handling.md § 1`).
 */
export function loadGoldenSet(dir: string): EvalGoldenSet {
  const set: EvalGoldenSet = {
    corpus: readJson(dir, 'corpus.json') as EvalCorpus,
    queries: readJson(dir, 'queries.json') as EvalQueries,
    qrels: readJson(dir, 'qrels.json') as EvalQrels,
  };
  return validateGoldenSet(set);
}

/**
 * O id de documento com que o corpus é ingerido.
 *
 * ── Por que determinístico, e por que com prefixo (EC-3) ────────────────────────────
 * **Determinístico** porque é o que torna `ingestCorpus` idempotente por construção, e
 * não por promessa: rodar duas vezes produz as mesmas chaves, e o `ON CONFLICT DO NOTHING`
 * do INSERT resolve o resto. Se o id fosse gerado na ingestão, a segunda execução
 * duplicaria o corpus e o `recall@k` subiria — um número errado com cara de certo, que é
 * o pior resultado possível para um harness.
 *
 * **Com prefixo `eval:`** porque o commit `db4adcd3` desta semana corrigiu lanes de
 * integração que se destruíam por compartilhar o mesmo Postgres. O eval passa a ser um
 * terceiro escritor nas mesmas tabelas; sem um namespace próprio, ou ele atropela as
 * lanes, ou elas atropelam o baseline.
 */
export function evalDocumentId(datasetId: string, corpusId: string): string {
  return `eval:${datasetId}:${corpusId}`;
}

/** O caminho inverso — de volta ao id do corpus, que é o que os qrels usam. */
export function corpusIdFromDocumentId(documentId: string): string | undefined {
  const parts = documentId.split(':');
  return parts.length === 3 && parts[0] === 'eval' ? parts[2] : undefined;
}
