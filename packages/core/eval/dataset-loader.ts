/**
 * M10 T1.2: golden set loader.
 *
 * ── Why it lives here, and not in `src/domain/eval/` ────────────────────────────────
 * It reads disk. `rules/architecture.md § 2` keeps the domain unaware of I/O, and
 * the contract + validation (`src/domain/eval/dataset.ts`) are pure precisely so they
 * can be tested without a single file. This is the dirty half, and it sits in the
 * runner layer: the same split `BeirEvaluator` makes: it loads and ingests, and injects
 * the ready retriever into the evaluator.
 *
 * ── What this module solves (#183) ──────────────────────────────────────────────────
 * While the gold ID came from a database, the eval only ran on a machine where someone had
 * already ingested the right documents, and that condition was never recorded
 * anywhere. Loading corpus and gold from the SAME versioned directory, the run no longer
 * depends on prior state.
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

/** The three files that make up a golden set on disk. */
const FILES = ['corpus.json', 'queries.json', 'qrels.json'] as const;

function readJson(dir: string, file: string): unknown {
  const full = join(dir, file);
  let raw: string;
  try {
    raw = readFileSync(full, 'utf8');
  } catch {
    // Typed error NAMING the expected file. A raw `ENOENT` forces whoever gets it to
    // guess which of the three was missing (`rules/error-handling.md § 2`).
    throw new EvalDatasetError(
      `incomplete golden set: '${full}' could not be read. ` +
        `A golden set needs all three files: ${FILES.join(', ')}.`,
    );
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new EvalDatasetError(`'${full}' is not valid JSON.`);
  }
}

/**
 * Loads and **validates** the golden set of a directory.
 *
 * Validation is neither optional nor separable: a loader that returned an invalid set
 * would push the defect into the middle of the run, where it becomes a wrong `recall@k`
 * instead of an error. Failing here is the cheapest point possible (`rules/error-handling.md § 1`).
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
 * The document id the corpus is ingested with.
 *
 * ── Why deterministic, and why prefixed (EC-3) ──────────────────────────────────────
 * **Deterministic** because that is what makes `ingestCorpus` idempotent by construction, and
 * not by promise: running twice produces the same keys, and the `ON CONFLICT DO NOTHING`
 * of the INSERT handles the rest. If the id were generated at ingest, the second run
 * would duplicate the corpus and `recall@k` would go up: a wrong number that looks right, which is
 * the worst possible result for a harness.
 *
 * **With the `eval:` prefix** because commit `db4adcd3` this week fixed integration
 * lanes that destroyed each other by sharing the same Postgres. The eval becomes a
 * third writer on the same tables; without a namespace of its own, either it tramples the
 * lanes, or they trample the baseline.
 */
export function evalDocumentId(datasetId: string, corpusId: string): string {
  return `eval:${datasetId}:${corpusId}`;
}

/** The reverse path: back to the corpus id, which is what the qrels use. */
export function corpusIdFromDocumentId(documentId: string): string | undefined {
  const parts = documentId.split(':');
  return parts.length === 3 && parts[0] === 'eval' ? parts[2] : undefined;
}
