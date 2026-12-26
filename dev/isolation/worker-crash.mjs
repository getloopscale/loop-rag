// A page whose worker is killed while it indexes it. run.sh does the killing, when this script says
// that the worker has the page.
import { call, step, useKeyOf, waitUntilReady } from './client.mjs';

await useKeyOf('ws_worker_crash');
const collection = await call('POST', '/v1/collections', 201, { name: 'Crash' });
const page = await call('POST', '/v1/wiki/pages', 202, {
  collection_id: collection.id,
  name: 'crash.md',
  content: '# Crash\n\nThe backup runs every night at three.',
});
while ((await call('GET', `/v1/documents/${page.id}`, 200)).status !== 'processing') {
  await new Promise((resolve) => setTimeout(resolve, 200));
}
console.log('the worker has the page');
await step('the page is ready after its worker was killed', () => waitUntilReady(page.id, 180_000));
