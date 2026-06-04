/**
 * Node entry point for `@usetheo/rag-api`. Boots the Hono app via
 * `@hono/node-server`, listens on PORT (default 8787), and logs the
 * resolved address. Mirrors theo-memory's runner shape.
 */
import { serve } from '@hono/node-server';

import { createApp } from './server/app.js';

const port = Number(process.env['PORT'] ?? 8787);
const app = createApp();

serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
  // eslint-disable-next-line no-console
  console.log(`@usetheo/rag-api listening on http://127.0.0.1:${actualPort}`);
});
