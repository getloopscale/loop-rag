/**
 * Counts requests in Postgres, so that every API process shares one count for each caller (#351).
 */
import type { Pool } from 'pg';

export type RequestKind = 'request' | 'model_call';

export interface RateLimitCounts {
  /** Adds one request and gives the count of the current minute, with the seconds until it ends. */
  add(workspaceId: string, caller: string, kind: RequestKind): Promise<{ count: number; secondsLeft: number }>;
}

export function createPgRateLimitCounts(pool: Pick<Pool, 'query'>): RateLimitCounts {
  return {
    async add(workspaceId, caller, kind) {
      const { rows } = await pool.query<{ count: number; seconds_left: number }>(
        `INSERT INTO rate_limit_counts AS r (workspace_id, caller, kind, window_start, count)
         VALUES ($1, $2, $3, clock_timestamp(), 1)
         ON CONFLICT (workspace_id, caller, kind) DO UPDATE SET
           count = CASE WHEN r.window_start > excluded.window_start - interval '1 minute' THEN r.count + 1 ELSE 1 END,
           window_start = CASE WHEN r.window_start > excluded.window_start - interval '1 minute'
                               THEN r.window_start ELSE excluded.window_start END
         RETURNING count, ceil(extract(epoch FROM window_start + interval '1 minute' - clock_timestamp()))::int AS seconds_left`,
        [workspaceId, caller, kind],
      );
      const { count, seconds_left } = rows[0]!;
      // Keys are replaced over time. The first request of a minute drops the callers that are gone.
      if (count === 1) {
        await pool.query(
          `DELETE FROM rate_limit_counts WHERE workspace_id = $1 AND window_start < now() - interval '1 hour'`,
          [workspaceId],
        );
      }
      return { count, secondsLeft: Math.max(1, seconds_left) };
    },
  };
}
