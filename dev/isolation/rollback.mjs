// One version of the service on a database that another version used. rollback.sh runs it once for
// each version, with the name of the page to save and the names of the ones saved before.
import assert from 'node:assert/strict';

import { call, step, useKeyOf, waitUntilReady } from './client.mjs';

const [saved, ...earlier] = process.argv.slice(2);

/** Text that a careless copy would change: line ends, tabs, spaces at the end and other scripts. */
const textOf = (name) =>
  `# The ${name} page\r\n\r\nAção, 日本, 🙂 and\ttabs.  \nThe code word is zebra${name}. See [[another page]].\n\n\n    code\n\u00a0The end `;

await useKeyOf('ws_rollback');
const { items: spaces } = await call('GET', '/v1/collections', 200);
const space = spaces[0] ?? (await call('POST', '/v1/collections', 201, { name: 'Rollback' }));

const { items: pages } = await call('GET', `/v1/wiki/pages?collection_id=${space.id}`, 200);
assert.deepEqual(pages.map(({ name }) => name).sort(), earlier.map((name) => `${name}.md`).sort());

for (const name of earlier) {
  const { id } = pages.find((page) => page.name === `${name}.md`);
  await step(`the ${name} page has the same text and is in search`, async () => {
    const { content } = await call('GET', `/v1/documents/${id}/content`, 200);
    assert.equal(content, textOf(name));
    const found = await call('POST', '/v1/search', 200, { query: `code word zebra${name}` });
    assert.equal(found.items[0]?.id, id);
  });
}

await step(`the ${saved} page is saved and indexed`, async () => {
  const page = await call('POST', '/v1/wiki/pages', 202, {
    collection_id: space.id,
    name: `${saved}.md`,
    content: textOf(saved),
  });
  await waitUntilReady(page.id);
});
