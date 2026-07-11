/**
 * ROADMAP-dogfood DF1 (s007) — documents lifecycle over real HTTP + Postgres.
 * Seeds a real doc (createRaw + poll), then exercises the read/patch/retry/delete routes,
 * asserting the deterministic HTTP contract of each verb (status codes, not LLM output).
 * Covers: GET /v1/documents, GET/:id, PATCH/:id, GET/:id/chunks, GET/:id/elements,
 *         POST/:id/retry (not_retryable contract), DELETE/:id (204), GET/:id → 404 after delete.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, guard, statusSub, type Sub } from '../../_helpers/dogfood-assert.js';
import { seedReadyDoc } from '../../_helpers/seed-doc.js';

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const j = { 'content-type': 'application/json' };

  const seed = await seedReadyDoc(ctx, 'The capital of France is Paris. It sits on the Seine.');
  subs.push({ name: 'seed_document_created', passed: seed.docId !== '', ...(seed.docId === '' ? { error: 'no doc id' } : {}) });

  const id = seed.docId;
  subs.push(await guard('documents_list', async () => statusSub('documents_list', (await ctx.fetch(`${ctx.baseUrl}/v1/documents`)).status, 200)));
  subs.push(await guard('document_get', async () => statusSub('document_get', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}`)).status, 200)));
  subs.push(
    await guard('document_patch_metadata', async () =>
      statusSub('document_patch_metadata', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}`, { method: 'PATCH', headers: j, body: JSON.stringify({ metadata: { note: 'dogfood' } }) })).status, 200),
    ),
  );
  subs.push(await guard('document_chunks', async () => statusSub('document_chunks', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}/chunks`)).status, 200)));
  subs.push(await guard('document_elements', async () => statusSub('document_elements', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}/elements`)).status, 200)));
  // retry contract: only status=failed can be retried — a ready/processing doc → 422 not_retryable.
  subs.push(
    await guard('document_retry_not_retryable', async () =>
      statusSub('document_retry_not_retryable', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}/retry`, { method: 'POST' })).status, 422),
    ),
  );
  // negative: unknown id → 404
  subs.push(await guard('document_get_unknown_404', async () => statusSub('document_get_unknown_404', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/doc_does_not_exist`)).status, 404)));
  // delete → 204, then get → 404
  subs.push(await guard('document_delete_204', async () => statusSub('document_delete_204', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}`, { method: 'DELETE' })).status, 204)));
  subs.push(await guard('document_get_after_delete_404', async () => statusSub('document_get_after_delete_404', (await ctx.fetch(`${ctx.baseUrl}/v1/documents/${id}`)).status, 404)));

  return finalize('s007-documents-lifecycle', subs, start);
}
