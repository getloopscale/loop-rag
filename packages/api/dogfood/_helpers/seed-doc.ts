/**
 * ROADMAP-dogfood DF1 — shared seed for the OpenAI-bound scenarios (s003/s004/s007):
 * create a collection, ingest a raw document, and poll until it is `ready` (real worker +
 * real embeddings). Returns the ids + whether it reached ready within the budget.
 */
import type { ScenarioContext } from './scenario-context.js';

export interface SeededDoc {
  readonly collectionId: string;
  readonly docId: string;
  readonly ready: boolean;
  readonly status: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function seedReadyDoc(
  ctx: ScenarioContext,
  content: string,
  opts: { timeoutMs?: number } = {},
): Promise<SeededDoc> {
  const nonce = `${Date.now()}`;
  const cRes = await ctx.fetch(`${ctx.baseUrl}/v1/collections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `seed-col-${nonce}` }),
  });
  const collectionId = ((await cRes.json().catch(() => ({}))) as { id?: string }).id ?? '';

  const dRes = await ctx.fetch(`${ctx.baseUrl}/v1/documents/raw`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, content, name: `seed-doc-${nonce}` }),
  });
  const docId = ((await dRes.json().catch(() => ({}))) as { id?: string }).id ?? '';

  // Default 90s (was 30s): in the full catalog run, a seed queued behind ~20 prior scenarios'
  // ingest jobs — several needing heavy LLM graph/entity extraction — shares a single async
  // worker, so `ready` legitimately lands later than in an isolated run. 30s was fine solo but
  // flaky under aggregate load (s019/s020 saw `status=pending`). Waiting for the real async op is
  // correct; the throughput fix (concurrent worker in runner.ts) keeps this window from ballooning.
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  let status = 'unknown';
  while (docId !== '' && Date.now() < deadline) {
    const gRes = await ctx.fetch(`${ctx.baseUrl}/v1/documents/${docId}`);
    status = ((await gRes.json().catch(() => ({}))) as { status?: string }).status ?? status;
    if (status === 'ready' || status === 'failed') break;
    await sleep(500);
  }
  return { collectionId, docId, ready: status === 'ready', status };
}
