// The numbers of the queue of documents, with four workers (#422, #330, #347):
//   1. they index 10 documents per second for 10 minutes;
//   2. a page is in search within 30 seconds (p95) while another customer imports 2,000 files;
//   3. all of them together stay within the limit of the model provider;
//   4. a killed worker leaves no document behind.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { Pool } = createRequire('/app/packages/api/package.json')('pg');
const { LOOPRAG_URL, LOOPRAG_ADMIN_BOOTSTRAP_TOKEN, DATABASE_URL } = process.env;
const LIMIT = Number(process.env.LOOPRAG_EMBED_RPM);
const STEADY_MINUTES = Number(process.env.STEADY_MINUTES);
const OFFERED_PER_SECOND = 11;
const CUSTOMERS = 50;

const database = new Pool({ connectionString: DATABASE_URL, max: 2 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${detail}`);
  if (!ok) failures.push(name);
};

async function call(token, method, path, expected, body) {
  const response = await fetch(`${LOOPRAG_URL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

const mint = async (token, workspace, scopes) =>
  (await call(token, 'POST', '/v1/admin/keys', 201, { name: workspace, workspace_id: workspace, scopes })).raw_key;
const admin = await mint(LOOPRAG_ADMIN_BOOTSTRAP_TOKEN, 'ws_admin', ['rag:platform-admin']);

async function customer(workspace) {
  const token = await mint(admin, workspace, ['rag:read', 'rag:write']);
  const { id } = await call(token, 'POST', '/v1/collections', 201, { name: 'Handbook' });
  return { workspace, token, collection: id };
}

/** About 3,000 characters, so a few passages. */
const text = (subject) =>
  Array.from({ length: 12 }, (_, i) => `Paragraph ${i} of ${subject}. ${'The store ships each order within two days of the payment. '.repeat(4)}`).join('\n\n');

const importFile = ({ token, collection }, name) =>
  call(token, 'POST', '/v1/documents/raw', 202, { collection_id: collection, name, content: text(name) });

const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil((values.length * p) / 100) - 1];
const countOf = async (sql, values = []) => Number((await database.query(sql, values)).rows[0].n);
const unfinished = () => countOf(`SELECT count(*) AS n FROM documents WHERE status IN ('pending', 'processing')`);

async function waitUntilDone(limitSeconds) {
  const startedAt = Date.now();
  while ((await unfinished()) > 0) {
    if (Date.now() - startedAt > limitSeconds * 1000) return false;
    await sleep(1000);
  }
  return true;
}

// 1. A steady flow of documents.
const customers = [];
for (let i = 0; i < CUSTOMERS; i += 1) customers.push(await customer(`ws_${i}`));
const sends = [];
const refused = [];
const startedAt = Date.now();
const total = OFFERED_PER_SECOND * (STEADY_MINUTES * 60 + 20);
for (let i = 0; i < total; i += 1) {
  await sleep(startedAt + (i * 1000) / OFFERED_PER_SECOND - Date.now());
  sends.push(importFile(customers[i % CUSTOMERS], `steady-${i}`).catch((error) => refused.push(error.message)));
}
await Promise.all(sends);
check('every document was accepted', refused.length === 0, `${total - refused.length} of ${total} ${refused[0] ?? ''}`);
// The first 20 seconds only fill the queue.
const { rows: minutes } = await database.query(
  `SELECT floor(extract(epoch FROM updated_at - to_timestamp($1)) / 60)::int AS minute, count(*)::int AS n
     FROM documents WHERE status = 'ready' GROUP BY 1 ORDER BY 1`,
  [(startedAt + 20_000) / 1000],
);
const perMinute = minutes.filter(({ minute }) => minute >= 0 && minute < STEADY_MINUTES).map(({ n }) => n);
check(
  `10 documents per second for ${STEADY_MINUTES} minutes`,
  perMinute.length === STEADY_MINUTES && Math.min(...perMinute) >= 600,
  `ready in each minute: ${perMinute.join(', ')}; ${await unfinished()} still waiting at the end`,
);
await waitUntilDone(120);

// 2. An import of 2,000 files, and another customer who saves pages.
const importer = await customer('ws_import');
const writer = await customer('ws_writer');
const importStartedAt = Date.now();
const files = Array.from({ length: 2000 }, (_, i) => i);
const importing = Promise.all(
  Array.from({ length: 10 }, async () => {
    for (let i = files.shift(); i !== undefined; i = files.shift()) await importFile(importer, `import-${i}`);
  }),
);
const importLeft = () =>
  countOf(`SELECT count(*) AS n FROM documents WHERE workspace_id = 'ws_import' AND status <> 'ready'`);
const waits = [];
const saves = [];
for (let i = 0; ; i += 1) {
  if (i > 5 && files.length === 0 && (await importLeft()) === 0) break;
  saves.push(
    (async () => {
      const word = `marker${i}x`;
      const savedAt = Date.now();
      await call(writer.token, 'POST', '/v1/wiki/pages', 202, {
        collection_id: writer.collection,
        name: `${word}.md`,
        content: `${text(word)}\n\nThe code of this page is ${word}.`,
      });
      for (;;) {
        const { results } = await call(writer.token, 'POST', '/v1/retrievals', 200, {
          query: word,
          collection_id: writer.collection,
          strategy: 'keyword',
          top_k: 5,
        });
        if (results.length > 0) break;
        assert.ok(Date.now() - savedAt < 300_000, `${word} is not in search after 300 s`);
        await sleep(250);
      }
      waits.push((Date.now() - savedAt) / 1000);
    })(),
  );
  await sleep(1500);
}
await importing;
await Promise.all(saves);
const importSeconds = Math.round((Date.now() - importStartedAt) / 1000);
check(
  'a page is in search within 30 s (p95) during an import of 2,000 files',
  waits.length >= 50 && percentile(waits, 95) <= 30,
  `p50 ${percentile(waits, 50).toFixed(1)} s, p95 ${percentile(waits, 95).toFixed(1)} s, max ${Math.max(...waits).toFixed(1)} s, ${waits.length} pages, import in ${importSeconds} s`,
);

// 3. The calls the provider received.
const calls = await (await fetch('http://model-provider:8080/embedding-calls')).json();
let most = 0;
for (let first = 0, last = 0; last < calls.length; last += 1) {
  while (calls[last] - calls[first] >= 60_000) first += 1;
  most = Math.max(most, last - first + 1);
}
check('the workers together stay within the limit of the provider', most <= LIMIT, `at most ${most} calls in a minute, limit ${LIMIT}, ${calls.length} calls in all`);

// 4. A worker dies with documents in its hands.
console.log('pause the workers now');
await sleep(10_000);
await Promise.all(Array.from({ length: 300 }, (_, i) => importFile(importer, `crash-${i}`)));
console.log('let the workers go on');
const crashAt = Date.now();
while ((await countOf(`SELECT count(*) AS n FROM documents WHERE status = 'processing'`)) < 8) {
  assert.ok(Date.now() - crashAt < 60_000, 'the workers never had eight documents in their hands');
  await sleep(20);
}
console.log('kill a worker now');
const done = await waitUntilDone(240);
const failed = await countOf(`SELECT count(*) AS n FROM documents WHERE status = 'failed'`);
const recovered = await countOf(`SELECT count(*) AS n FROM pgboss.job WHERE data ? 'recovery'`);
check('a killed worker leaves no document behind', done && failed === 0 && recovered > 0, `${await unfinished()} unfinished, ${failed} failed, ${recovered} sent again`);

await database.end();
if (failures.length > 0) {
  console.log(`${failures.length} of the checks failed`);
  process.exit(1);
}
console.log('The queue holds: every check passed');
