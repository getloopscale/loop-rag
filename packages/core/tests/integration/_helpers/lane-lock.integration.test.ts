/**
 * #105 / #146: the integration lane is not isolated from ANOTHER lane.
 *
 * ── The defect, measured ─────────────────────────────────────────────────────────────
 * `truncateAll()` runs `TRUNCATE ... CASCADE` in `beforeEach`. `fileParallelism: false`
 * serialises the files INSIDE a lane, so each lane on its own is stable: 3/3
 * green in `core` and 3/3 in `api`, measured. What nothing serialises is one lane against
 * the OTHER: both point to the same database, and one's TRUNCATE lands in the middle of the
 * other's seed.
 *
 * Forcing both to run simultaneously (2026-07-28, same database):
 *
 *     core  30 failures of 317      api  21 failures of 175, 7 of them SQLSTATE 23503
 *
 * ── Why CI passes today, and why that is no comfort ──────────────────────────────────
 * The nightly job runs `pnpm -r test:integration`. `pnpm -r` orders by dependency, and
 * `looprag-api` depends on `looprag`, so the lanes are never concurrent.
 * The protection is REAL but ACCIDENTAL: nobody chose it, nothing declares it, and it
 * disappears on its own the day api stops depending on core, or a third package with its
 * own lane depends on neither of the two. The symptom that comes back is exactly the one in
 * the issues: files that pass alone fail together, and the failure moves from file to
 * file on each run according to the interleaving.
 *
 * ── The fix, and why this one ────────────────────────────────────────────────────────
 * A Postgres advisory lock, acquired on the first `truncateAll()` of the process and
 * held until `closePool()`. Exclusion is now guaranteed by the DATABASE, which is the
 * contended resource, not by the test runner, which only happened to serialise.
 * It holds for any caller: `pnpm -r`, `--filter`, two terminals, a future workflow.
 *
 * The alternative of adding `--workspace-concurrency=1` to the CI command would protect
 * ONE line of ONE workflow and leave every other door open: it would trade one
 * accident for another.
 *
 * Advisory locks are SESSION-scoped: if the process dies, the connection drops and the
 * server releases the lock. There is no stuck state to clean up after a crash.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { requireDbUrl } from './env.js';
import { LANE_LOCK_CLASS, LANE_LOCK_OBJ, getPool, setupCleanDb } from './db.js';

const HAS_DB = process.env['LOOPRAG_PG_URI'] !== undefined;

describe.skipIf(!HAS_DB)('lane lock: exclusion between lanes (#105, #146)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_truncate_acquires_exclusive_lane_lock', async () => {
    // `setupCleanDb` already called `truncateAll` in beforeEach; if the lock was not taken
    // there, it is not taken anywhere. TRUNCATE is the only point every
    // lane is forced to go through.
    const pool = await getPool();

    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND granted`,
      [LANE_LOCK_CLASS, LANE_LOCK_OBJ],
    );

    expect(rows[0]?.n).toBeGreaterThan(0);
  });

  it('test_another_lane_cannot_get_the_same_lock', async () => {
    // The assertion that matters is not "a lock exists", it is that the lock EXCLUDES. A second
    // connection, standing for the other lane, tries the same lock without blocking. If it
    // gets it, the lock serialises nothing and the test above would be measuring theatre.
    const otherLane = new Pool({ connectionString: requireDbUrl(), max: 1 });
    try {
      const { rows } = await otherLane.query<{ taken: boolean }>(
        'SELECT pg_try_advisory_lock($1, $2) AS taken',
        [LANE_LOCK_CLASS, LANE_LOCK_OBJ],
      );

      expect(rows[0]?.taken).toBe(false);
    } finally {
      await otherLane.end();
    }
  });
});
