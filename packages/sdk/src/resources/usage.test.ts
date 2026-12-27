import { expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

it('reads the use of the workspace and its limits', async () => {
  const usage = {
    used: { documents: 3, stored_bytes: 90, questions_per_month: 1 },
    limits: { documents: 5, stored_bytes: null, questions_per_month: null },
  };
  const calls: string[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push(`${init?.method} ${url}`);
    return Promise.resolve(new Response(JSON.stringify(usage), { status: 200 }));
  };
  expect(await new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch }).usage.retrieve()).toEqual(usage);
  expect(calls).toEqual(['GET http://h/v1/usage']);
});
