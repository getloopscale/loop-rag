/**
 * ROADMAP-dogfood DF3 (T1.1) — MCP e2e: drive every @usetheo/rag-mcp tool through the
 * injected MCP protocol invoker (NO fetch/SDK) — a real JSON-RPC round-trip → SDK → HTTP.
 * Covers MCP tools: create_collection, list_collections, ingest_document, retrieve, ask.
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, type Sub } from '../../_helpers/dogfood-assert.js';

const COL_ID = /col_[a-z0-9]+/;

function textOf(res: CallToolResult): string {
  return (res.content?.[0] as { text?: string } | undefined)?.text ?? '';
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const nonce = `${Date.now()}`;
  const name = `mcp-col-${nonce}`;
  let colId = '';

  /** Run a tool; pass when the result is not an error and an optional text assertion holds. */
  const toolSub = async (subName: string, tool: string, args: Record<string, unknown>, assertText?: (t: string) => boolean): Promise<Sub> => {
    try {
      const res = await ctx.mcp.callTool(tool, args);
      const text = textOf(res);
      const ok = res.isError !== true && (assertText ? assertText(text) : true);
      return { name: subName, passed: ok, ...(ok ? {} : { error: `isError=${res.isError === true} text=${text.slice(0, 80)}` }) };
    } catch (err) {
      return { name: subName, passed: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  // create_collection — capture the col_ id from "Created collection col_xxx (name)."
  subs.push(
    await (async (): Promise<Sub> => {
      try {
        const res = await ctx.mcp.callTool('create_collection', { name });
        const text = textOf(res);
        colId = text.match(COL_ID)?.[0] ?? '';
        const ok = res.isError !== true && colId !== '';
        return { name: 'mcp_create_collection', passed: ok, ...(ok ? {} : { error: `isError=${res.isError === true} text=${text.slice(0, 80)}` }) };
      } catch (err) {
        return { name: 'mcp_create_collection', passed: false, error: err instanceof Error ? err.message : String(err) };
      }
    })(),
  );

  // list_collections — proves the MCP tool works end-to-end (returns the collections list).
  subs.push(await toolSub('mcp_list_collections', 'list_collections', { limit: 100 }, (t) => t.startsWith('Collections:') || t === 'No collections.'));

  // ingest_document / retrieve / ask are gated on create_collection, which currently 422s
  // against the strict POST /v1/collections schema (the SDK CreateCollectionParams requires
  // `context_aware`, which the server rejects — DF3 dogfood finding; tracked for a fix). They
  // run only once create_collection is fixed (colId non-empty).
  if (colId !== '') {
    subs.push(await toolSub('mcp_ingest_document', 'ingest_document', { collection: colId, content: `Poseidonia is the capital of Atlantis. Nonce ${nonce}.`, name: `mcp-doc-${nonce}` }));
    // retrieve + ask — reachability (query-time OpenAI; deep semantics live in s003/s004).
    subs.push(await toolSub('mcp_retrieve', 'retrieve', { collection_id: colId, query: 'capital of Atlantis' }));
    subs.push(await toolSub('mcp_ask', 'ask', { collection_id: colId, question: 'What is the capital of Atlantis?' }));
  }

  return finalize('s013-mcp-tools', subs, start);
}
