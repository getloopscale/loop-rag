/** The request limits over a real Postgres, where every API process counts in the same place. */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier } from '../../src/server/auth/auth-verifier.js';

const LIMIT = 3;
const CONSOLE_SCOPES = ['rag:read', 'rag:act-for-user'];

/** A token is `<workspace>` for a plain key, or `<workspace>:console` for one that acts for people. */
const verifier: AuthVerifier = {
  resolvePrincipal: (token) => {
    const [workspaceId, kind] = token.split(':');
    return Promise.resolve({
      workspaceId: workspaceId!,
      userId: null,
      role: 'member',
      scopes: kind === 'console' ? CONSOLE_SCOPES : ['rag:read'],
    });
  },
  verify: () => Promise.resolve(true),
};

async function newProcess(): Promise<ReturnType<typeof createApp>> {
  return createApp({ pool: await getPool(), authVerifier: verifier, rateLimitRpm: LIMIT });
}

const read = (app: ReturnType<typeof createApp>, token: string, user?: string): Promise<Response> =>
  Promise.resolve(
    app.request('/v1/collections', {
      headers: { authorization: `Bearer ${token}`, ...(user === undefined ? {} : { 'x-loopscale-user-id': user }) },
    }),
  );

async function statuses(requests: (() => Promise<Response>)[]): Promise<number[]> {
  const out: number[] = [];
  for (const request of requests) out.push((await request()).status);
  return out;
}

const times = <T>(n: number, item: T): T[] => Array.from({ length: n }, () => item);

describeIntegration('request limits', () => {
  setupCleanDb({ beforeEach, afterAll });
  beforeEach(async () => {
    await (await getPool()).query('TRUNCATE rate_limit_counts');
  });

  it('gives two processes the limit of one', async () => {
    const [a, b] = [await newProcess(), await newProcess()];
    const seen = await statuses([() => read(a, 'ws1'), () => read(b, 'ws1'), () => read(a, 'ws1'), () => read(b, 'ws1')]);
    expect(seen).toEqual([200, 200, 200, 429]);
  });

  it('counts requests sent at the same time once each', async () => {
    const [a, b] = [await newProcess(), await newProcess()];
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => read(i % 2 === 0 ? a : b, 'ws1')));
    expect(all.filter((res) => res.status === 200)).toHaveLength(LIMIT);
  });

  it('leaves the others of the team alone when one person reaches the limit', async () => {
    const app = await newProcess();
    expect(await statuses(times(LIMIT + 1, () => read(app, 'ws1:console', 'ana')))).toEqual([200, 200, 200, 429]);
    expect((await read(app, 'ws1:console', 'bia')).status).toBe(200);
  });

  it('counts one person apart in each workspace', async () => {
    const app = await newProcess();
    await statuses(times(LIMIT, () => read(app, 'ws1:console', 'ana')));
    expect((await read(app, 'ws2:console', 'ana')).status).toBe(200);
  });

  it('does not let a plain key choose the user it is counted as', async () => {
    const app = await newProcess();
    const seen = await statuses(['a', 'b', 'c', 'd'].map((user) => () => read(app, 'ws1', user)));
    expect(seen).toEqual([200, 200, 200, 429]);
  });

  it('opens again after a minute and says when', async () => {
    const app = await newProcess();
    await statuses(times(LIMIT, () => read(app, 'ws1')));
    const refused = await read(app, 'ws1');
    const wait = Number(refused.headers.get('retry-after'));
    expect(wait).toBeGreaterThan(50);
    expect(wait).toBeLessThanOrEqual(60);
    await (await getPool()).query(`UPDATE rate_limit_counts SET window_start = window_start - interval '1 minute'`);
    expect((await read(app, 'ws1')).status).toBe(200);
  });

  it('drops the counts of callers that are gone and never stores a credential', async () => {
    const pool = await getPool();
    const app = await newProcess();
    await read(app, 'ws1');
    await pool.query(`UPDATE rate_limit_counts SET window_start = window_start - interval '1 day'`);
    await read(app, 'ws1:console', 'ana');
    const { rows } = await pool.query<{ caller: string }>('SELECT caller FROM rate_limit_counts');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.caller).toMatch(/^[0-9a-f]{64}$/);
  });
});
