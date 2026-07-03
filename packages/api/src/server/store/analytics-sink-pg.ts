/**
 * Postgres-backed AnalyticsSink (M5). Writes/reads the `query_events` table
 * (`@usetheo/rag/vectorstore`). `record` is FAIL-SOFT — it swallows every error
 * (logs a warning) so an analytics write can never break the hot retrieval/answer
 * path (blueprint ADR D2). `aggregate` computes live windowed aggregates via SQL
 * (no rollup table — ADR D3); empty windows coerce to zeros (EC-3).
 *
 * DIP: injected by `resolveAnalyticsSink` in `app.ts` when a `pg.Pool` is present
 * AND `THEORAG_ANALYTICS !== 'off'`.
 */
import { createId } from '@paralleldrive/cuid2';
import { query_events } from '@usetheo/rag/vectorstore';
import { and, eq, gte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';

import {
  type AnalyticsSink,
  type AnalyticsSummary,
  type QueryEvent,
  emptyAnalyticsSummary,
} from './analytics-sink.js';

type Db = ReturnType<typeof drizzle>;

interface AggregateRow {
  readonly retrievals: number;
  readonly answers: number;
  readonly empty_count: number;
  readonly total_count: number;
  readonly p50_ms: number | null;
  readonly p95_ms: number | null;
  readonly conf_high: number;
  readonly conf_medium: number;
  readonly conf_low: number;
}

export function createPostgresAnalyticsSink(pool: Pool, logger?: Logger): AnalyticsSink {
  const db: Db = drizzle(pool);

  return {
    async record(event: QueryEvent): Promise<void> {
      try {
        await db.insert(query_events).values({
          id: createId(),
          workspace_id: event.workspace_id,
          collection_id: event.collection_id ?? null,
          operation: event.operation,
          strategy: event.strategy ?? null,
          top_k: event.top_k ?? null,
          rerank: event.rerank ?? null,
          recency_bias: event.recency_bias ?? null,
          max_chunks_per_document: event.max_chunks_per_document ?? null,
          self_check: event.self_check ?? null,
          corrective: event.corrective ?? null,
          result_count: event.result_count,
          empty_retrieval: event.empty_retrieval,
          latency_ms: event.latency_ms,
          confidence: event.confidence ?? null,
          prompt_tokens: event.prompt_tokens ?? null,
          completion_tokens: event.completion_tokens ?? null,
          total_tokens: event.total_tokens ?? null,
          cache_hit: event.cache_hit ?? null,
          saved_latency_ms: event.saved_latency_ms ?? null,
          web_fallback_used: event.web_fallback_used ?? null,
        });
      } catch (err) {
        // FAIL-SOFT (ADR D2): never throw — analytics must not break the request.
        logger?.warn({ err: String(err) }, 'analytics_write_failed');
      }
    },

    async aggregate(workspaceId: string, since: Date): Promise<AnalyticsSummary> {
      const where = and(eq(query_events.workspace_id, workspaceId), gte(query_events.occurred_at, since));
      const rows = await db
        .select({
          retrievals: sql<number>`count(*) filter (where ${query_events.operation} = 'retrieval')::int`,
          answers: sql<number>`count(*) filter (where ${query_events.operation} = 'answer')::int`,
          empty_count: sql<number>`count(*) filter (where ${query_events.empty_retrieval})::int`,
          total_count: sql<number>`count(*)::int`,
          p50_ms: sql<number | null>`percentile_cont(0.5) within group (order by ${query_events.latency_ms})`,
          p95_ms: sql<number | null>`percentile_cont(0.95) within group (order by ${query_events.latency_ms})`,
          conf_high: sql<number>`count(*) filter (where ${query_events.confidence} = 'high')::int`,
          conf_medium: sql<number>`count(*) filter (where ${query_events.confidence} = 'medium')::int`,
          conf_low: sql<number>`count(*) filter (where ${query_events.confidence} = 'low')::int`,
        })
        .from(query_events)
        .where(where);

      const r = rows[0] as AggregateRow | undefined;
      if (r === undefined || r.total_count === 0) return emptyAnalyticsSummary(since);

      // EC-3: percentile_cont over an empty/all-null set returns NULL → coerce to 0.
      const emptyRate = r.total_count > 0 ? r.empty_count / r.total_count : 0;
      return {
        window: { since: since.toISOString() },
        totals: {
          retrievals: r.retrievals,
          answers: r.answers,
          empty_retrieval_rate: Number(emptyRate.toFixed(4)),
        },
        latency: { p50_ms: Math.round(r.p50_ms ?? 0), p95_ms: Math.round(r.p95_ms ?? 0) },
        confidence: { high: r.conf_high, medium: r.conf_medium, low: r.conf_low },
      };
    },
  };
}
