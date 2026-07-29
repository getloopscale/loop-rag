/**
 * M10 T1.2 (segunda metade) — ingestão do corpus do golden set.
 *
 * ── O que esta função troca ─────────────────────────────────────────────────────────
 * Antes: o eval só rodava numa máquina onde alguém já tinha ingerido os documentos certos,
 * e essa condição não estava registrada em lugar nenhum (#183). Depois: o corpus vem do
 * arquivo versionado e o próprio harness o coloca no banco — o padrão do `BeirEvaluator`,
 * que constrói os `Document` a partir de `corpus.items()` antes de recuperar qualquer coisa.
 *
 * ── Idempotência por CONSTRUÇÃO, não por promessa (EC-3) ────────────────────────────
 * Todo id é derivado do id do corpus (`evalDocumentId`) e todo INSERT usa
 * `ON CONFLICT DO NOTHING`. Rodar duas vezes converge; não duplica. Se o id fosse gerado
 * na ingestão, a segunda execução duplicaria o corpus e o `recall@k` subiria — um número
 * errado com cara de certo, que é o pior resultado possível para um harness.
 *
 * ── Isolamento das outras lanes (EC-3) ──────────────────────────────────────────────
 * Tudo vive numa coleção de id fixo. O commit `db4adcd3` desta semana corrigiu lanes de
 * integração que se destruíam por compartilhar o mesmo Postgres; o eval passa a ser um
 * terceiro escritor nas mesmas tabelas, e sem namespace próprio ou ele atropela as lanes,
 * ou elas atropelam o baseline.
 */
import { createHash } from 'node:crypto';

import type { Pool } from 'pg';

import type { EvalCorpus } from '../src/domain/eval/dataset.js';

import { evalDocumentId } from './dataset-loader.js';

/**
 * A coleção de um golden set. **Uma por dataset** — não uma para todos.
 *
 * ── Por que por dataset (defeito MEDIDO, não previsto) ──────────────────────────────
 * A primeira versão usava um id fixo para todo eval. Ao rodar o nfcorpus (3633 documentos)
 * depois do golden set `v1` (45), as 24 perguntas do `v1` passaram a competir contra 3633
 * documentos irrelevantes, e o `recall@k` caiu de **0,146 para 0**.
 *
 * O EC-3 do plano isolou o eval das outras LANES de integração; não previu que os datasets
 * se contaminassem entre si. O defeito só podia aparecer quando um segundo dataset
 * existisse — e é do pior tipo, porque produz um número plausível: `0` parece "recuperador
 * ruim", não "índice poluído".
 */
export function evalCollectionId(datasetId: string): string {
  return `col_eval_${datasetId}`;
}

export interface IngestCorpusOptions {
  /** Identifica o golden set; entra no id do documento. */
  readonly datasetId: string;
  /** Produz o vetor de um texto. Injetado — o domínio não escolhe embedder (DIP). */
  readonly embed: (text: string) => readonly number[];
  readonly provider?: string;
  readonly model?: string;
}

export interface IngestCorpusResult {
  readonly documents: number;
  readonly chunks: number;
  /** Quantos já existiam — a prova observável de que a segunda execução não duplicou. */
  readonly skipped: number;
}

/** Um documento do corpus vira UM chunk: o corpus já vem em unidades recuperáveis. */
export async function ingestCorpus(
  pool: Pool,
  corpus: EvalCorpus,
  opts: IngestCorpusOptions,
): Promise<IngestCorpusResult> {
  const provider = opts.provider ?? 'stub';
  const model = opts.model ?? 'stub';
  const collectionId = evalCollectionId(opts.datasetId);

  await pool.query(
    `INSERT INTO collections (id, name, description, is_default)
     VALUES ($1, $2, $3, false) ON CONFLICT (id) DO NOTHING`,
    [collectionId, `eval-${opts.datasetId}`, `Corpus do golden set '${opts.datasetId}'`],
  );

  let documents = 0;
  let chunks = 0;
  let skipped = 0;

  for (const doc of Object.values(corpus)) {
    const docId = evalDocumentId(opts.datasetId, doc.id);
    // O id do chunk precisa casar `chk_[a-z0-9]{24}` (`IdSchema('chk')`) — o retriever valida
    // a linha contra `ScoredChunkSchema` e descarta o que não casa. Descoberto pela primeira
    // execução real do eval, que errou as 24 consultas com `row failed ScoredChunkSchema
    // validation`: o harness pegou um defeito da própria ingestão, que é o que ele existe
    // para fazer.
    //
    // Hash em vez de contador: mantém o id derivado do corpus, logo determinístico, logo
    // idempotente — a propriedade que o EC-3 exigiu não pode ser sacrificada pelo formato.
    const chunkId = `chk_${createHash('sha256').update(docId).digest('hex').slice(0, 24)}`;

    const inserted = await pool.query(
      `INSERT INTO documents
         (id, collection_id, status, current_step, name, source_type, chunk_count, metadata)
       VALUES ($1, $2, 'ready', 'done', $3, 'text', 1, $4)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [docId, collectionId, doc.title, JSON.stringify({ eval_corpus_id: doc.id })],
    );
    if (inserted.rowCount === 0) {
      // Já existia — é o caminho da segunda execução, e ele é esperado, não erro.
      skipped += 1;
      continue;
    }
    documents += 1;

    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata)
       VALUES ($1, $2, $3, 0, $4, $5) ON CONFLICT (id) DO NOTHING`,
      // `dataset` no metadata do chunk e o que permite escopar a recuperacao a UM golden
      // set. Sem ele, as 24 perguntas do `v1` competem contra os 3633 documentos do
      // nfcorpus e o recall@k cai a 0 -- medido, nao hipotetico. O `RetrieveParams` nao
      // tem campo de colecao, mas tem filtro de metadata: degrau 4 da parcimonia.
      [chunkId, docId, collectionId, doc.text, JSON.stringify({ title: doc.title, dataset: opts.datasetId })],
    );

    const vector = opts.embed(doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ($1, $2, $3, $4, $5, $6::vector) ON CONFLICT (id) DO NOTHING`,
      [`emb_${createHash('sha256').update(chunkId).digest('hex').slice(0, 24)}`, chunkId, provider, model, vector.length, `[${vector.join(',')}]`],
    );
    chunks += 1;
  }

  return { documents, chunks, skipped };
}

/**
 * Remove o corpus de um golden set. Existe para o teste poder recomeçar do zero sem
 * truncar tabelas — truncar é justamente o que quebrou as lanes no `db4adcd3`.
 */
export async function purgeEvalCorpus(pool: Pool, datasetId: string): Promise<void> {
  await pool.query(`DELETE FROM documents WHERE id LIKE $1`, [`eval:${datasetId}:%`]);
}
