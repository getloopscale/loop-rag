/**
 * ROADMAP-dogfood v7 (s020) — the document sub-surfaces over real HTTP + Postgres.
 * Closes the dogfood gaps for the read/mutate endpoints that had no dedicated scenario:
 *   GET  /v1/documents/:doc_id/chunks   — the doc's chunks (ready doc → non-empty)
 *   GET  /v1/chunks/:id                 — a chunk by id (+ the 404 contract for a missing id)
 *   GET  /v1/documents/:id/content      — the stored raw content
 *   GET  /v1/documents/:id/summary      — the LLM-generated summary
 *   GET  /v1/documents/:doc_id/elements — the parsed-element page (raw doc → empty page, 200)
 *   GET  /v1/elements/:id               — an element by id (404 contract for a missing id)
 *   PUT  /v1/documents/:id/file         — re-ingest from a file (404 contract for a missing doc)
 *   PUT  /v1/documents/:id/url          — re-ingest from a url (422 contract for an invalid url)
 * Positive reads on a seeded ready doc + deterministic negative contracts (no LLM, no side effects).
 * Real HTTP + Postgres.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

const j = { 'content-type': 'application/json' };
const CORPUS =
  'The Manchester Baby ran the first stored program in 1948. It was built by Frederic Williams and Tom Kilburn. ' +
  'The program searched for the highest proper factor of a number.';
const MISSING = 'doc_000000000000000000000000';

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];

  const seed = await seedReadyDoc(ctx, CORPUS);
  subs.push({ name: 'seed_ready', passed: seed.ready, ...(seed.ready ? {} : { error: `seed status=${seed.status}` }) });

  // GET /v1/documents/:doc_id/chunks → 200 + non-empty; capture a real chunk id for the by-id read.
  let chunkId = '';
  subs.push(
    await guard('doc_chunks_list', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${seed.docId}/chunks`, { method: 'GET' });
      if (res.status !== 200) return statusSub('doc_chunks_list', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { chunks?: { id?: string }[]; items?: { id?: string }[]; data?: { id?: string }[] };
      const list = b.chunks ?? b.items ?? b.data ?? [];
      chunkId = list[0]?.id ?? '';
      const ok = list.length > 0 && chunkId !== '';
      return { name: 'doc_chunks_list', passed: ok, ...(ok ? {} : { error: `no chunks for a ready doc: ${JSON.stringify(b).slice(0, 120)}` }) };
    }),
  );

  // GET /v1/chunks/:id → 200 for the real chunk id.
  subs.push(
    await guard('chunk_by_id', async () => {
      if (chunkId === '') return { name: 'chunk_by_id', passed: false, error: 'no chunk id from doc_chunks_list' };
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/chunks/${chunkId}`, { method: 'GET' });
      return statusSub('chunk_by_id', res.status, 200);
    }),
  );

  // GET /v1/chunks/:id → 404 for a missing id (deterministic negative contract).
  subs.push(
    await guard('chunk_by_id_404_contract', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/chunks/chk_000000000000000000000000`, { method: 'GET' });
      return statusSub('chunk_by_id_404_contract', res.status, 404);
    }),
  );

  // GET /v1/documents/:id/content → 200 with the stored raw content.
  subs.push(
    await guard('doc_content', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${seed.docId}/content`, { method: 'GET' });
      if (res.status !== 200) return statusSub('doc_content', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { content?: unknown };
      const ok = typeof b.content === 'string' && (b.content as string).length > 0;
      return { name: 'doc_content', passed: ok, ...(ok ? {} : { error: 'content missing/empty on a ready raw doc' }) };
    }),
  );

  // GET /v1/documents/:id/summary → 200 with an LLM-generated summary (real OpenAI).
  subs.push(
    await guard('doc_summary', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${seed.docId}/summary`, { method: 'GET' });
      if (res.status !== 200) return statusSub('doc_summary', res.status, 200);
      const b = (await res.json().catch(() => ({}))) as { summary?: unknown };
      const ok = typeof b.summary === 'string' && (b.summary as string).length > 0;
      return { name: 'doc_summary', passed: ok, ...(ok ? {} : { error: 'summary missing/empty' }) };
    }),
  );

  // GET /v1/documents/:doc_id/elements → 200 with a page (a raw doc has no parsed elements → empty page, still 200).
  subs.push(
    await guard('doc_elements_list', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${seed.docId}/elements`, { method: 'GET' });
      return statusSub('doc_elements_list', res.status, 200);
    }),
  );

  // GET /v1/elements/:id → 404 for a missing id (deterministic negative contract).
  subs.push(
    await guard('element_by_id_404_contract', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/elements/elem_000000000000000000000000`, { method: 'GET' });
      return statusSub('element_by_id_404_contract', res.status, 404);
    }),
  );

  // PUT /v1/documents/:id/file → 404 for a missing doc (deterministic negative contract; no re-ingest side effect).
  subs.push(
    await guard('doc_file_put_404_contract', async () => {
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${MISSING}/file`, {
        method: 'PUT', body: new FormData(),
      });
      return statusSub('doc_file_put_404_contract', res.status, 404);
    }),
  );

  // PUT /v1/documents/:id/url → 422 for an invalid url on the real doc (deterministic; rejected before re-ingest).
  subs.push(
    await guard('doc_url_put_422_contract', async () => {
      // Honest diagnosis (avoid conflating a failed seed with a broken 422 contract): if the seed
      // produced no docId, `/v1/documents//url` routes to 404, not 422. Surface the seed cause here
      // instead of a misleading status mismatch — the seed_ready sub-case is the real signal.
      if (seed.docId === '') return { name: 'doc_url_put_422_contract', passed: false, error: 'skipped: seed produced no docId (see seed_ready)' };
      const res = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${seed.docId}/url`, {
        method: 'PUT', headers: j, body: JSON.stringify({ url: '' }),
      });
      return statusSub('doc_url_put_422_contract', res.status, 422);
    }),
  );

  return finalize('s020-document-subsurfaces', subs, start);
}
