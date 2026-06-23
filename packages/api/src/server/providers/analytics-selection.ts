/**
 * M5 — AnalyticsSink selection helper. Mirrors `reranker-selection.ts` at the
 * role level. Selection rule (blueprint rag-analytics ADR D2):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else if `LOOPKNOWLEDGE_ANALYTICS=off` OR no Postgres pool → no-op sink (the
 *      opt-out gates the DB WRITE itself — closing anythingllm's gap where
 *      `DISABLE_TELEMETRY` skips only the client).
 *   3. Else → Postgres-backed sink.
 *
 * The sink is ALWAYS resolved (no-op default), so callers never see `undefined`.
 * Pure selection, no side-effects.
 */
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';
import { createPostgresAnalyticsSink } from '../store/analytics-sink-pg.js';
import { type AnalyticsSink, createNoopAnalyticsSink } from '../store/analytics-sink.js';

export interface ResolveAnalyticsSinkOptions {
  /** Explicit AnalyticsSink injection (test seam). Wins over env/pool. */
  readonly explicit?: AnalyticsSink | undefined;
  /** Postgres pool — when absent, analytics is a no-op (needs persistence). */
  readonly pool?: Pool | undefined;
  /** Logger for fail-soft warnings on the pg sink. */
  readonly logger?: Logger | undefined;
  /** Env source. Defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export function resolveAnalyticsSink(opts: ResolveAnalyticsSinkOptions = {}): AnalyticsSink {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  if (env['LOOPKNOWLEDGE_ANALYTICS'] === 'off' || opts.pool === undefined) {
    return createNoopAnalyticsSink();
  }
  return createPostgresAnalyticsSink(opts.pool, opts.logger);
}
