// The whole journey of a customer, through the public API of a service that has just started.
import assert from 'node:assert/strict';

const { LOOPRAG_URL, LOOPRAG_ADMIN_BOOTSTRAP_TOKEN, EXPECT_NO_EGRESS } = process.env;
const INDEXING_TIMEOUT_MS = 90_000;
let token = LOOPRAG_ADMIN_BOOTSTRAP_TOKEN;

async function call(method, path, expected, body) {
  const response = await fetch(`${LOOPRAG_URL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

async function step(name, run) {
  const startedAt = Date.now();
  const result = await run();
  console.log(`ok  ${name} (${Date.now() - startedAt} ms)`);
  return result;
}

async function waitUntilReady(id) {
  const deadline = Date.now() + INDEXING_TIMEOUT_MS;
  for (;;) {
    const { status } = await call('GET', `/v1/documents/${id}`, 200);
    if (status === 'ready') return;
    assert.notEqual(status, 'failed', `indexing of ${id} failed`);
    assert.ok(Date.now() < deadline, `${id} is still ${status} after ${INDEXING_TIMEOUT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

if (EXPECT_NO_EGRESS === 'true') {
  await step('the network has no way out', () =>
    assert.rejects(fetch('https://registry.npmjs.org/', { signal: AbortSignal.timeout(5_000) })),
  );
}

token = await step('create a key', async () => {
  const created = await call('POST', '/v1/admin/keys', 201, {
    name: 'journey',
    workspace_id: 'ws_journey',
    scopes: ['rag:read', 'rag:write', 'rag:delete'],
  });
  assert.ok(typeof created.raw_key === 'string', `no key in ${Object.keys(created)}`);
  return created.raw_key;
});

const collection = await step('create a space', () => call('POST', '/v1/collections', 201, { name: 'Handbook' }));

const page = await step('create two pages and index them', async () => {
  const create = (name, content) =>
    call('POST', '/v1/wiki/pages', 202, { collection_id: collection.id, name, content });
  const travel = await create('travel.md', '# Travel\n\nThe meal allowance is 42 euros per day of travel.');
  const support = await create('support.md', '# Support\n\nThe support team replies to customers within 4 hours.');
  await Promise.all([travel.id, support.id].map(waitUntilReady));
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
