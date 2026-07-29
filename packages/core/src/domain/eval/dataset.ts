/**
 * M10 T1.1 — o contrato `(corpus, queries, qrels)`.
 *
 * ── O defeito que este módulo existe para matar (#183) ───────────────────────────────
 * Hoje o golden set aponta para IDs de documento que só existem num banco que alguém
 * precisa ter populado à mão: `fixtures/labeled-corpus.json` traz 2 casos e **2 de 2**
 * gold IDs são o literal `<replace-with-doc-id>`. O `_note` do arquivo é explícito
 * sobre isso ser o desenho: "replace the placeholder gold_chunk_ids with your corpus".
 *
 * A consequência não é o eval falhar — é ele nunca rodar, e ninguém notar. O M0 do
 * `ROADMAP-v3.md` está `[x]` afirmando "proven against real pgvector" sobre uma prova
 * que não é reprodutível por terceiro, não está registrada e não roda em CI.
 *
 * ── A correção, e de onde ela vem ───────────────────────────────────────────────────
 * O `BeirEvaluator` do llama-index carrega `(corpus, queries, qrels)` JUNTOS e constrói
 * os documentos a partir do corpus, carimbando `metadata.doc_id` com a chave do próprio
 * corpus. O gold ID nasce **no arquivo** e viaja com o documento até o resultado; nunca
 * é gerado pela ingestão. É por isso que aquele benchmark roda em qualquer máquina.
 *
 * ── Por que o tipo mora aqui, e o carregador não ─────────────────────────────────────
 * Isto é domínio puro: três estruturas e as regras que as tornam válidas. O carregador
 * lê disco e escreve no banco, então é infraestrutura e vive em `eval/` (ADR D1 do
 * plano, `rules/architecture.md § 2`). O evaluator não ganha um único import de `fs`.
 */
import type { EvalStratum } from './types.js';

/** Um documento do corpus. O `id` é o gold ID — ele nasce aqui. */
export interface EvalCorpusDoc {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

/** Corpus indexado por id, espelhando o `Dict[str, ...]` que o `GenericDataLoader` devolve. */
export type EvalCorpus = Readonly<Record<string, EvalCorpusDoc>>;

/** Uma pergunta do golden set. */
export interface EvalQuery {
  readonly id: string;
  readonly question: string;
  readonly stratum?: EvalStratum;
}

export type EvalQueries = readonly EvalQuery[];

/**
 * *Query relevance judgments*: `queryId → { docId: grau }`.
 *
 * O grau é `1` para relevante. A estrutura admite graus > 1 (o BEIR usa) mas as nossas
 * métricas tratam qualquer grau > 0 como relevante — declarado aqui para que a diferença
 * seja escolha registrada, e não descoberta na primeira divergência do M11.
 */
export type EvalQrels = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** O golden set inteiro, do jeito que sai do disco. */
export interface EvalGoldenSet {
  readonly corpus: EvalCorpus;
  readonly queries: EvalQueries;
  readonly qrels: EvalQrels;
}

/** Erro tipado do contrato — `rules/error-handling.md § 2`: nunca `null`, nunca genérico. */
export class EvalDatasetError extends Error {
  override readonly name = 'EvalDatasetError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * Um gold ID em forma de template (`<qualquer-coisa>`) é o defeito da #183 em estado puro.
 *
 * A guarda é deliberadamente estreita — só o par de sinais de menor/maior envolvendo a
 * string inteira. Um ID legítimo não começa com `<` e termina com `>`; qualquer coisa mais
 * esperta aqui produziria falso positivo em corpus de terceiro (o BEIR usa ids como
 * `MED-10`, e um dia alguém usará um que contenha `<`).
 */
const TEMPLATE_ID_RE = /^<.*>$/u;

/**
 * Valida o golden set e devolve-o, ou lança `EvalDatasetError` nomeando o defeito.
 *
 * As três checagens NÃO são zelo — cada uma corresponde a um modo de falha medido:
 *
 *  1. **gold em template** é a #183 literal: o dataset parece existir e não mede nada.
 *  2. **qrel apontando doc fora do corpus** silenciosamente derruba `recall@k`, e a queda
 *     é indistinguível de uma regressão de qualidade do recuperador — o pior tipo de
 *     número errado, porque tem cara de certo.
 *  3. **query sem entrada em qrels** é ambíguo entre "esqueci de rotular" e "esta
 *     pergunta não tem resposta no corpus". O segundo é um caso de teste legítimo e
 *     valioso (`rules/testing.md § 4.1`), então ele é declarado com um objeto vazio, não
 *     com a ausência da chave. A ausência vira erro.
 */
export function validateGoldenSet(set: EvalGoldenSet): EvalGoldenSet {
  for (const [queryId, judgments] of Object.entries(set.qrels)) {
    for (const docId of Object.keys(judgments)) {
      if (TEMPLATE_ID_RE.test(docId)) {
        throw new EvalDatasetError(
          `qrels['${queryId}'] tem gold ID em template: '${docId}'. ` +
            `Um gold em template faz o eval rodar e não medir nada — é o defeito da #183. ` +
            `O ID deve ser a chave de um documento em corpus.json.`,
        );
      }
      if (set.corpus[docId] === undefined) {
        throw new EvalDatasetError(
          `qrels['${queryId}'] aponta para o documento '${docId}', que não existe no corpus. ` +
            `Um gold órfão derruba recall@k de forma indistinguível de uma regressão real.`,
        );
      }
    }
  }

  for (const query of set.queries) {
    if (set.qrels[query.id] === undefined) {
      throw new EvalDatasetError(
        `a query '${query.id}' não tem entrada em qrels. ` +
          `Se ela deliberadamente não tem documento relevante (caso negativo), declare ` +
          `'${query.id}': {} — a ausência da chave é indistinguível de rótulo esquecido.`,
      );
    }
  }

  return set;
}

/** Quantas queries deste golden set são caso negativo (nenhum documento relevante). */
export function countNoHitQueries(set: EvalGoldenSet): number {
  return set.queries.filter((q) => Object.keys(set.qrels[q.id] ?? {}).length === 0).length;
}
