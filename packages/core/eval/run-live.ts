/**
 * Live eval runner for `looprag-core/eval` (eval-harness-live-wiring T3.1).
 *
 * The M2 `run-fixtures.ts` scored RIGGED stub configs; this runner wires the
 * evaluator to the REAL `createVectorRetriever` against pgvector, so the report
 * reflects the actual retrieve pipeline. It also persists a per-run baseline and
 * diffs the next run against it (ADR D4 — the regression guard neither reference
 * fills). Composition root: pool + embedder + retriever are wired here (infra),
 * then a pure `(question) => ScoredChunk[]` fn is injected into the pure
 * evaluator (DIP — `rules/architecture.md § 2`).
 *
 * `runLiveEvaluation` is the injected-retriever CORE (unit/integration testable);
 * `main()` is the thin operator entrypoint (`pnpm --filter looprag-core eval:live`).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { compareToBaseline, parseBaseline, runEvaluation } from '../src/domain/eval/index.js';
import type { EvalConfig, EvalDataset, EvalReport, MetricThresholds, Regression } from '../src/domain/eval/index.js';
import type { Retriever } from '../src/domain/retrievers/index.js';

/** Minimal retriever port the live config needs (structural — Retriever satisfies it). */
type RetrieveFn = Pick<Retriever, 'retrieve'>;

/** Default absolute-delta regression thresholds (R2 — tolerate embedder jitter under this). */
export const DEFAULT_THRESHOLDS: MetricThresholds = {
  recall_at_k: 0.05,
  mrr: 0.05,
  precision_at_k: 0.05,
  hit_rate_at_k: 0.05,
  ndcg_at_k: 0.05,
};

/** Adapt a real `Retriever` to an `EvalConfig` — the (question) => ScoredChunk[] the evaluator needs. */
export function createLiveConfig(
  retriever: RetrieveFn,
  k: number,
  name = 'vector_live',
  /**
   * Escopa a recuperação a um subconjunto do índice. Existe porque datasets no mesmo banco
   * se contaminam: sem escopo, as 24 perguntas do `v1` competem contra os 3633 documentos
   * do nfcorpus e o `recall@k` cai a 0 — medido, não hipotético. E o número resultante
   * parece "recuperador ruim", não "índice poluído", que é o pior tipo de erro.
   */
  filter?: Readonly<Record<string, unknown>>,
): EvalConfig {
  return {
    name,
    retrieve: (question) => retriever.retrieve(RetrieveParamsSchema.parse({ query: question, top_k: k, ...(filter ? { filter } : {}) })),
  };
}

/**
 * Score the real retriever over a gold-labeled dataset. Gold labels are
 * `document_id`s (EC-1 — chunk ids are generated at ingest, unknowable in a
 * committed corpus), so the evaluator matches on `document_id`.
 */
export function runLiveEvaluation(
  retriever: RetrieveFn,
  dataset: EvalDataset,
  filter?: Readonly<Record<string, unknown>>,
): Promise<EvalReport> {
  const k = dataset.k ?? 5;
  return runEvaluation(dataset, [createLiveConfig(retriever, k, 'vector_live', filter)], { matchOn: 'document_id' });
}

/**
 * Read a baseline file: absent → `null` (first run); present-but-corrupt →
 * THROW via `parseBaseline` (EC-2 — never silently disable the regression guard).
 */
export function readBaseline(path: string): EvalReport | null {
  if (!existsSync(path)) return parseBaseline(null);
  return parseBaseline(readFileSync(path, 'utf8'));
}

/** Persist a report as the new baseline (pretty JSON — it is committed reproducibility evidence). */
export function writeBaseline(path: string, report: EvalReport): void {
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

/** What a run did with the baseline. `passed` is what the process exit code reports. */
export interface BaselineOutcome {
  readonly passed: boolean;
  readonly regressions: readonly Regression[];
  readonly written: boolean;
}

/**
 * Compare a run with the baseline and decide if the run passes.
 *
 * The baseline is written only when there is none, or when the caller asks for it. Writing it on
 * every run turned a drop into the next reference, so the same drop was reported once and never
 * again. Scores measured at different `k` are not comparable, and comparing them is refused.
 */
export function settleBaseline(
  path: string,
  report: EvalReport,
  options: { readonly update: boolean },
): BaselineOutcome {
  const prior = readBaseline(path);
  if (prior === null || options.update) {
    writeBaseline(path, report);
    return { passed: true, regressions: [], written: true };
  }
  if (prior.k !== report.k) {
    throw new Error(
      `the baseline was measured at k=${prior.k} and this run at k=${report.k}: set LOOPRAG_EVAL_K=${prior.k}, or accept the new scores with LOOPRAG_EVAL_UPDATE_BASELINE=1`,
    );
  }
  const regressions = compareToBaseline(report, prior, DEFAULT_THRESHOLDS);
  return { passed: regressions.length === 0, regressions, written: false };
}

/**
 * Operator entrypoint. Exige pgvector vivo (`LOOPRAG_PG_URI`) — e **nada mais**.
 *
 * A frase que estava aqui até o M10 dizia "+ a target corpus already ingested", e era
 * justamente essa pré-condição não-registrada que tornava a prova do M0 irreproduzível
 * (#183). O harness agora ingere o próprio corpus.
 */
async function main(): Promise<void> {
  const pgUri = process.env['LOOPRAG_PG_URI'];
  if (!pgUri) {
    // Fail-fast (R4) — never write a zeroed baseline against a missing DB.
    throw new Error('LOOPRAG_PG_URI is not set — start pgvector and export the connection string.');
  }
  // Deferred here to keep the module import side-effect-free (unit/integration import the core only).
  const { Pool } = await import('pg');
  const { createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  
  // M10 T3.1 — o golden set AUTO-CONTIDO substitui o corpus antigo, cujos gold IDs eram
  // todos template `<...>` e por isso nao mediam nada (#183).
  const { loadGoldenSet } = await import('./dataset-loader.js');
  const { ingestCorpus } = await import('./ingest-corpus.js');
  const { createStubEmbedder, createOpenAIEmbedder } = await import(
    '../src/domain/embedders/index.js'
  );

  // `LOOPRAG_EVAL_EMBEDDER=openai` mede com o embedder REAL. O default segue `stub`:
  // deterministico, gratuito e suficiente para provar que o mecanismo mede. Com o real,
  // o numero passa a ser comparavel com a literatura — e passa a custar dinheiro por
  // execucao, o que e exatamente por que ele nao e o default nem entra no gate de PR.
  const useReal = process.env['LOOPRAG_EVAL_EMBEDDER'] === 'openai';
  const embedder = useReal ? createOpenAIEmbedder() : createStubEmbedder();

  // `LOOPRAG_EVAL_DATASET` escolhe o golden set. Default `v1` (o par pequeno versionado);
  // `nfcorpus` e o benchmark publico, buscado sob demanda (ADR D2 do blueprint: mesmo
  // formato, mesmo carregador, duas escalas — um so caminho de codigo, entao o smoke
  // exercita o que a execucao real exercita).
  const datasetName = process.env['LOOPRAG_EVAL_DATASET'] ?? 'v1';
  const goldenDir = fileURLToPath(new URL(`./fixtures/${datasetName}`, import.meta.url));
  // Um baseline POR DATASET. A primeira execucao em nfcorpus sobrescreveu o baseline do
  // golden set `v1` e reportou 3 'regressoes' que eram apenas datasets diferentes sendo
  // comparados entre si — comparar macas com laranjas e pior que nao comparar, porque
  // produz um alarme com cara de sinal.
  // O NAMESPACE inclui o embedder; o diretorio do dataset nao. Sem isso, medir o mesmo
  // golden set com stub e com embedder real exigiria DUPLICAR o diretorio de fixtures — que
  // foi o contorno da primeira versao, e duplicar dado para variar configuracao e como um
  // corpus vira duas verdades que divergem em silencio.
  const DATASET_ID = useReal ? `${datasetName}-openai` : datasetName;
  const baselinePath = fileURLToPath(
    new URL(`./baselines/eval-baseline-${DATASET_ID}.json`, import.meta.url),
  );

  const pool = new Pool({ connectionString: pgUri });
  try {
    const golden = loadGoldenSet(goldenDir);

    // O harness ingere o PROPRIO corpus antes de medir. E isto que torna o resultado
    // reproduzivel numa maquina limpa — e e a diferenca entre este runner e o anterior,
    // que exigia um banco previamente populado por alguem.
    //
      // O embedder e o MESMO na ingestao e na consulta — por construcao, `embedder` e
      // usado nos dois. Indexar com uma funcao e consultar com outra produziria ruido
      // que pareceria qualidade ruim de recuperacao.
      const ingested = await ingestCorpus(pool, golden.corpus, {
        datasetId: DATASET_ID,
        embedBatch: (texts) => embedder.embedBatch([...texts]),
        provider: useReal ? 'openai' : 'stub',
        model: useReal ? 'text-embedding-3-small' : 'stub',
      });
    process.stderr.write(
      `corpus: ${ingested.documents} ingeridos, ${ingested.skipped} ja existentes\n`,
    );

    const retriever = createVectorRetriever({ pool, embedder });
    // #195 — `k` configuravel, default 10 no primeiro baseline. Os numeros publicados de BEIR sao @10; medir
    // @5 e compara-los com a literatura seria comparacao injusta a nosso favor, porque
    // cortar mais cedo favorece o nDCG quando os acertos estao no topo.
    // Without the variable, a run uses the `k` of its baseline, so the two are comparable.
    const K = Number(process.env['LOOPRAG_EVAL_K'] ?? readBaseline(baselinePath)?.k ?? '10');
    const dataset = {
      k: K,
      cases: golden.queries.map((q) => ({
        id: q.id,
        question: q.question,
        gold_chunk_ids: Object.keys(golden.qrels[q.id] ?? {}).map(
          (corpusId) => `eval:${DATASET_ID}:${corpusId}`,
        ),
        // #195 — os graus vinham do arquivo e eram DESCARTADOS aqui. Num dataset graduado
        // como o nfcorpus (graus 1 e 2), descarta-los faz o nDCG medir uma definicao
        // diferente da oficial, e o numero deixa de ser comparavel com a literatura.
        gold_grades: new Map(
          Object.entries(golden.qrels[q.id] ?? {}).map(
            ([corpusId, grau]) => [`eval:${DATASET_ID}:${corpusId}`, grau] as const,
          ),
        ),
      })),
    };
    const report = await runLiveEvaluation(retriever, dataset, { dataset: DATASET_ID });

    const update = process.env['LOOPRAG_EVAL_UPDATE_BASELINE'] === '1';
    const outcome = settleBaseline(baselinePath, report, { update });

    process.stdout.write(`${JSON.stringify({ report, ...outcome, baseline: baselinePath }, null, 2)}\n`);
    if (!outcome.passed) {
      process.stderr.write(`eval regression(s) detected: ${outcome.regressions.length}\n`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

// Guarded: only runs when invoked as a script, never on import.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
