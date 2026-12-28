// The whole journey of a customer, through the public API of a service that has just started.
import assert from 'node:assert/strict';

import { call, step, useKeyOf, waitUntilReady } from './client.mjs';

const { EXPECT_NO_EGRESS } = process.env;

if (EXPECT_NO_EGRESS === 'true') {
  await step('the network has no way out', () =>
    assert.rejects(fetch('https://registry.npmjs.org/', { signal: AbortSignal.timeout(5_000) })),
  );
}

await step('create a key', () => useKeyOf('ws_journey'));

const collection = await step('create a space', () => call('POST', '/v1/collections', 201, { name: 'Handbook' }));

const page = await step('create two pages and index them', async () => {
  const create = (name, content) =>
    call('POST', '/v1/wiki/pages', 202, { collection_id: collection.id, name, content });
  const travel = await create('travel.md', '# Travel\n\nThe meal allowance is 42 euros per day of travel.');
  const support = await create('support.md', '# Support\n\nThe support team replies to customers within 4 hours.');
  await Promise.all([travel.id, support.id].map((id) => waitUntilReady(id)));
  return travel;
});

await step('list the pages', async () => {
  const list = await call('GET', `/v1/wiki/pages?collection_id=${collection.id}`, 200);
  assert.deepEqual(list.items.map((item) => item.name).sort(), ['support.md', 'travel.md']);
});

await step('find the page by its words', async () => {
  const found = await call('POST', '/v1/search', 200, { query: 'meal allowance' });
  assert.equal(found.items[0]?.id, page.id);
});

const answer = await step('ask a question', async () => {
  const reply = await call('POST', '/v1/answers', 200, {
    collection_id: collection.id,
    question: 'How much is the meal allowance per day of travel?',
  });
  assert.equal(reply.outcome, 'answered', JSON.stringify(reply).slice(0, 800));
  assert.match(reply.answer, /42/);
  return reply;
});

await step('open the cited passage', async () => {
  const [citation] = answer.citations;
  assert.equal(citation?.document_id, page.id);
  const passage = await call('GET', `/v1/chunks/${citation.chunk_id}`, 200);
  assert.match(passage.text, /42 euros/);
});

console.log('LoopRag runs alone: every step passed');
