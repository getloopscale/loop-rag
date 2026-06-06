/**
 * `parseStage` — first stage of the per-stage closures extracted from the
 * monolithic R1.5 `ingestImpl`. Delegates to the injected `Loader` and
 * returns a `ParsedDoc` envelope carrying the AsyncIterable PLUS the
 * resolved sourceUri so downstream stages preserve provenance without
 * materializing the iterable here (backpressure preserved per R1.1).
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1 ADR D1 + D7 (one stage per
 * file under `src/pipeline/stages/`). Public export — consumed by:
 * - `ingest.ts` thin orchestrator (R1.5 backward-compat path)
 * - `packages/api/src/worker.ts` executeStage('parsing', doc) routing
 *
 * @see ParsedDoc envelope at `./types.ts`
 */

import type { Loader } from '../../loaders/types.js';

import type { ParsedDoc } from './types.js';

export interface ParseStageDeps {
  readonly loader: Loader<unknown>;
}

export interface ParseStageInput {
  readonly source: unknown;
  readonly sourceUri?: string;
}

/** Default sourceUri when caller did not supply one (matches R1.5
 * orchestrator's prior default — see `ingest.ts:102`). */
const DEFAULT_SOURCE_URI = 'pipeline:inline';

export function parseStage(
  deps: ParseStageDeps,
  input: ParseStageInput,
): Promise<ParsedDoc> {
  const loaded = deps.loader.load(input.source);
  const sourceUri = input.sourceUri ?? DEFAULT_SOURCE_URI;
  return Promise.resolve({ loaded, sourceUri });
}
