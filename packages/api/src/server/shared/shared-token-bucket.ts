/**
 * The limit of a model provider, counted in the database for every worker together (#330).
 *
 * `spent_until` is the time at which the calls made so far would end if they were spread evenly. A
 * call moves it forward by its share of a minute and waits until its turn comes. The update of the
 * row puts the workers in line, and the clock is the one of the database, so theirs may differ. No
 * connection is held during the wait.
 */
import type { Pool } from 'pg';

import { TokenBucketTimeoutError, type TokenBucket } from './token-bucket.js';

const MINUTE_MS = 60_000;

export function createSharedTokenBucket(options: {
  readonly pool: Pick<Pool, 'query'>;
  /** The most calls in any minute, by all the workers. */
  readonly ratePerMinute: number;
  /** How many of them may go at once after a pause. At most half of the limit. */
  readonly burst: number;
  /** A longer wait is refused, and does not use the limit. */
  readonly maxWaitMs?: number;
}): TokenBucket {
  const { pool, ratePerMinute, maxWaitMs = 300_000 } = options;
  const burst = Math.min(options.burst, ratePerMinute / 2);
  // The burst comes out of the limit. On top of it, the first minute would go over.
  const callMs = MINUTE_MS / (ratePerMinute - burst);
  const burstMs = burst * callMs;

  return {
    async consume(key, n) {
      const { rows } = await pool.query<{ wait_ms: number }>(
        `INSERT INTO provider_rate_limits AS used (key, spent_until)
         VALUES ($1, clock_timestamp() + $2 * interval '1 ms')
         ON CONFLICT (key) DO UPDATE
            SET spent_until = greatest(used.spent_until, clock_timestamp()) + $2 * interval '1 ms'
          WHERE greatest(used.spent_until, clock_timestamp()) + ($2::float8 - $3::float8) * interval '1 ms'
                <= clock_timestamp() + $4 * interval '1 ms'
         RETURNING (extract(epoch FROM spent_until - clock_timestamp()) * 1000)::float8 - $3::float8 AS wait_ms`,
        [key, n * callMs, burstMs, maxWaitMs],
      );
      const [turn] = rows;
      if (turn === undefined) throw new TokenBucketTimeoutError(key, n, 0);
      if (turn.wait_ms > 0) await new Promise((resolve) => setTimeout(resolve, Math.ceil(turn.wait_ms)));
    },
  };
}
