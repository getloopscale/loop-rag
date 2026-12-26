/** The limit of the model provider holds for all the workers together (#330). */
import pg from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createSharedTokenBucket } from '../../src/server/shared/shared-token-bucket.js';
import { TokenBucketTimeoutError } from '../../src/server/shared/token-bucket.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const KEY = 'openai:text-embedding-3-small';

describeIntegration('the shared limit of a model provider', () => {
  setupCleanDb({ beforeEach, afterAll });
  beforeEach(async () => {
    await (await getPool()).query('DELETE FROM provider_rate_limits');
  });

  it('lets four workers make together no more calls than the limit of one', async () => {
    // Each with connections of its own, as separate processes have.
    const pools = Array.from({ length: 4 }, () => new pg.Pool({ connectionString: requireDbUrl(), max: 2 }));
    const [ratePerMinute, burst, seconds] = [1_200, 20, 2];
    let calls = 0;
    const end = Date.now() + seconds * 1000;
    try {
      await Promise.all(
        pools.map(async (pool) => {
          const bucket = createSharedTokenBucket({ pool, ratePerMinute, burst });
          for (;;) {
            await bucket.consume(KEY, 1);
            if (Date.now() >= end) return;
            calls += 1;
          }
        }),
      );
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
    const allowed = burst + ((ratePerMinute - burst) / 60) * seconds;
    expect(calls).toBeLessThanOrEqual(allowed + 1);
    // And they do use it: the limit is what holds them.
    expect(calls).toBeGreaterThan(allowed * 0.7);
  });

  it('stays within the limit in the first minute, the burst included', async () => {
    const bucket = createSharedTokenBucket({ pool: await getPool(), ratePerMinute: 600, burst: 100, maxWaitMs: 0 });
    await bucket.consume(KEY, 100);
    const { rows } = await (await getPool()).query<{ rate: number }>(
      `SELECT 100 / extract(epoch FROM spent_until - clock_timestamp())::float8 * 60 AS rate FROM provider_rate_limits`,
    );
    // 100 at once leave 500 for the minute.
    expect(rows[0]?.rate).toBeGreaterThan(495);
    expect(rows[0]?.rate).toBeLessThan(520);
  });

  it('refuses a wait that is too long, and does not count the call', async () => {
    const pool = await getPool();
    const bucket = createSharedTokenBucket({ pool, ratePerMinute: 60, burst: 2, maxWaitMs: 100 });
    await bucket.consume(KEY, 2);
    const spent = async (): Promise<unknown> => (await pool.query('SELECT spent_until FROM provider_rate_limits')).rows;
    const before = await spent();
    await expect(bucket.consume(KEY, 1)).rejects.toBeInstanceOf(TokenBucketTimeoutError);
    expect(await spent()).toEqual(before);
  });

  it('counts each model apart', async () => {
    const bucket = createSharedTokenBucket({ pool: await getPool(), ratePerMinute: 60, burst: 2, maxWaitMs: 0 });
    await bucket.consume(KEY, 2);
    await expect(bucket.consume('openai:text-embedding-3-large', 2)).resolves.toBeUndefined();
  });
});
