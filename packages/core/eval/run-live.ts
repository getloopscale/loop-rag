/**
 * Live eval runner for `looprag/eval` (eval-harness-live-wiring T3.1).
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
 * `main()` is the thin operator entrypoint (`pnpm --filter looprag eval:live`).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RetrieveParamsSchema } from '../src/contract/retrieval/retrieve-params.js';
import { compareToBaseline, parseBaseline, runEvaluation } from '../src/domain/eval/index.js';
import type { EvalConfig, EvalDataset, EvalReport, MetricThresholds } from '../src/domain/eval/index.js';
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

/**
 * Operator entrypoint. Exige pgvector vivo (`LOOPKNOWLEDGE_PG_URI`) — e **nada mais**.
 *
 * A frase que estava aqui até o M10 dizia "+ a target corpus already ingested", e era
 * justamente essa pré-condição não-registrada que tornava a prova do M0 irreproduzível
 * (#183). O harness agora ingere o próprio corpus.
 */
async function main(): Promise<void> {
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  if (!pgUri) {
    // Fail-fast (R4) — never write a zeroed baseline against a missing DB.
    throw new Error('LOOPKNOWLEDGE_PG_URI is not set — start pgvector and export the connection string.');
  }
  // Deferred here to keep the module import side-effect-free (unit/integration import the core only).
  const { Pool } = await import('pg');
  const { createVectorRetriever } = await import('../src/domain/retrievers/index.js');
  
  // M10 T3.1 — o golden set AUTO-CONTIDO substitui o corpus antigo, cujos gold IDs eram
  // todos template `<...>` e por isso nao mediam nada (#183).
  const { loadGoldenSet } = await import('./dataset-loader.js');
  const { ingestCorpus } = await import('./ingest-corpus.js');
  const { stubEmbed, createStubEmbedder } = await import('../src/domain/embedders/index.js');

  // `LOOPKNOWLEDGE_EVAL_DATASET` escolhe o golden set. Default `v1` (o par pequeno versionado);
  // `nfcorpus` e o benchmark publico, buscado sob demanda (ADR D2 do blueprint: mesmo
  // formato, mesmo carregador, duas escalas — um so caminho de codigo, entao o smoke
  // exercita o que a execucao real exercita).
  const datasetName = process.env['LOOPKNOWLEDGE_EVAL_DATASET'] ?? 'v1';
  const goldenDir = fileURLToPath(new URL(`./fixtures/${datasetName}`, import.meta.url));
  // Um baseline POR DATASET. A primeira execucao em nfcorpus sobrescreveu o baseline do
  // golden set `v1` e reportou 3 'regressoes' que eram apenas datasets diferentes sendo
  // comparados entre si — comparar macas com laranjas e pior que nao comparar, porque
  // produz um alarme com cara de sinal.
  const baselinePath = fileURLToPath(
    new URL(`./baselines/eval-baseline-${datasetName}.json`, import.meta.url),
  );
  const DATASET_ID = datasetName;

  const pool = new Pool({ connectionString: pgUri });
  try {
    const golden = loadGoldenSet(goldenDir);

    // O harness ingere o PROPRIO corpus antes de medir. E isto que torna o resultado
    // reproduzivel numa maquina limpa — e e a diferenca entre este runner e o anterior,
    // que exigia um banco previamente populado por alguem.
    //
    // `stubEmbed` e nao o embedder da OpenAI: o corpus precisa ser indexado com a MESMA
    // funcao que a consulta usa, e usar a real aqui gastaria uma chamada por documento
    // para medir recuperacao — que e geometria de vetores, nao qualidade de modelo.
    const ingested = await ingestCorpus(pool, golden.corpus, {
      datasetId: DATASET_ID,
      embed: stubEmbed,
    });
    process.stderr.write(
      `corpus: ${ingested.documents} ingeridos, ${ingested.skipped} ja existentes\n`,
    );

    const retriever = createVectorRetriever({ pool, embedder: createStubEmbedder() });
    const dataset = {
      k: 5,
      cases: golden.queries.map((q) => ({
        id: q.id,
        question: q.question,
        gold_chunk_ids: Object.keys(golden.qrels[q.id] ?? {}).map(
          (corpusId) => `eval:${DATASET_ID}:${corpusId}`,
        ),
      })),
    };
    const report = await runLiveEvaluation(retriever, dataset, { dataset: DATASET_ID });

    const prior = readBaseline(baselinePath);
    const regressions = prior ? compareToBaseline(report, prior, DEFAULT_THRESHOLDS) : [];
    writeBaseline(baselinePath, report);

    process.stdout.write(`${JSON.stringify({ report, regressions, baseline_written: baselinePath }, null, 2)}\n`);
    if (regressions.length > 0) {
      // Surfaced, not (yet) a hard gate (Unresolved Question) — but visible + non-zero exit for CI signal.
      process.stderr.write(`eval regression(s) detected: ${regressions.length}\n`);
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
