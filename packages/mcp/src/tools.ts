import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { RagAPIError, type RagClient } from 'looprag-sdk';
import { z } from 'zod';

import { type AnswerLike, formatAnswer, formatRetrieval } from './format.js';

/**
 * Canonical tool set (single source of truth — imported by both the registrar
 * and the parity contract test, plan T5.1 drift guard).
 */
export const TOOL_NAMES = [
  'create_collection',
  'ingest_document',
  'retrieve',
  'ask',
  'list_collections',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** MCP text-content tool result (ADR D4) — the SDK's CallToolResult shape. */
function ok(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

function fail(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Secret-safe error summary (plan ADR D3 / EC): NEVER echo the raw error
 * message (it may contain request bodies / echoed config). Use only the HTTP
 * status (safe) or the error class name. The full error is logged to STDERR
 * (never stdout — EC-1) for the operator.
 */
function safeMessage(toolName: string, err: unknown): string {
  // eslint-disable-next-line no-console -- stderr is the operator channel; stdout is the JSON-RPC stream (EC-1)
  console.error(`[looprag-mcp] tool ${toolName} failed:`, err);
  // Status comes ONLY from a typed SDK API error (a number) — never from a
  // data-derived field (review domain LOW-2 / architecture #1).
  if (err instanceof RagAPIError) {
    return `${toolName} failed: API returned HTTP ${err.status}.`;
  }
  // Allowlist the class name shape so a future data-derived `name` can't leak
  // (review domain LOW-1). Fall back to a generic label otherwise.
  const name = err instanceof Error && /^[A-Za-z]+Error$/.test(err.name) ? err.name : 'Error';
  return `${toolName} failed: ${name}.`;
}

/** Wrap an SDK call, mapping any failure to a secret-safe `isError` result. */
async function safeToolCall(toolName: string, fn: () => Promise<string>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(safeMessage(toolName, err));
  }
}

/**
 * Register the LoopScaleRag RAG tools on an MCP server, delegating to the injected
 * SDK client (DIP — plan ADR D2). The client is NEVER constructed here.
 */
export function registerTools(server: McpServer, client: RagClient): void {
  server.registerTool(
    'create_collection',
    {
      description: 'Create a new LoopScaleRag collection (a container for documents).',
      inputSchema: {
        name: z.string().trim().min(1).describe('Collection name (non-empty).'),
        description: z.string().optional().describe('Optional human description.'),
      },
    },
    async ({ name, description }) =>
      safeToolCall('create_collection', async () => {
        // #95: the server's POST /v1/collections schema is `.strict()` and accepts only
        // { name, metadata } — do NOT send `context_aware` (it 422s). context_aware is now
        // optional on CreateCollectionParams (core contract fix), so { name } compiles.
        const c = await client.collections.create(description !== undefined ? { name, description } : { name });
        return `Created collection ${c.id} (${c.name}).`;
      }),
  );

  server.registerTool(
    'ingest_document',
    {
      description:
        'Ingest a document into a collection. Provide EXACTLY ONE of `content` (raw text) or `url` (fetched by the server).',
      inputSchema: {
        collection: z.string().trim().min(1).describe('Target collection id or slug.'),
        content: z.string().min(1).optional().describe('Raw text to ingest.'),
        url: z.string().url().optional().describe('URL to fetch and ingest.'),
        name: z.string().min(1).optional().describe('Optional document name.'),
      },
    },
    async ({ collection, content, url, name }) => {
      // EC-2: exactly one of content / url, validated BEFORE any SDK call.
      const provided = [content, url].filter((v) => v !== undefined).length;
      if (provided !== 1) {
        return fail('ingest_document: provide exactly one of `content` or `url`.');
      }
      return safeToolCall('ingest_document', async () => {
        // metadata is required by the SDK param type (schema default); pass empty.
        // #96: the create body field is `collection_id` (the tool's `collection` arg maps to it).
        const base = name !== undefined ? { collection_id: collection, name, metadata: {} } : { collection_id: collection, metadata: {} };
        const doc =
          content !== undefined
            ? await client.documents.createRaw({ ...base, content })
            : await client.documents.createFromUrl({ ...base, url: url as string });
        return `Ingested document ${doc.id} into collection ${collection}.`;
      });
    },
  );

  server.registerTool(
    'retrieve',
    {
      description: 'Retrieve relevant chunks from a collection (vector / keyword / hybrid).',
      inputSchema: {
        collection_id: z.string().trim().min(1).describe('Collection id to search.'),
        query: z.string().trim().min(1).describe('Search query.'),
        strategy: z.enum(['vector', 'keyword', 'hybrid']).optional(),
        top_k: z.number().int().positive().optional(),
        filter: z.record(z.string(), z.unknown()).optional().describe('Metadata filter.'),
      },
    },
    async ({ collection_id, query, strategy, top_k, filter }) =>
      safeToolCall('retrieve', async () => {
        const resp = await client.retrievals.create({
          collection_id,
          query,
          ...(strategy !== undefined ? { strategy } : {}),
          ...(top_k !== undefined ? { top_k } : {}),
          ...(filter !== undefined ? { filter } : {}),
        });
        return formatRetrieval(resp);
      }),
  );

  server.registerTool(
    'ask',
    {
      description:
        'Ask a question over a collection — returns a grounded answer with citations and a confidence verdict (when self_check / corrective are enabled).',
      inputSchema: {
        collection_id: z.string().trim().min(1).describe('Collection id to answer from.'),
        question: z.string().trim().min(1).describe('The question to answer.'),
        self_check: z.boolean().optional().describe('M0: groundedness self-check → confidence.'),
        corrective: z.boolean().optional().describe('M1: corrective retrieval (relevance-gate + rewrite).'),
        top_k: z.number().int().positive().optional(),
      },
    },
    async ({ collection_id, question, self_check, corrective, top_k }) =>
      safeToolCall('ask', async () => {
        const answer = (await client.answers.create({
          collection_id,
          question,
          ...(self_check !== undefined ? { self_check } : {}),
          ...(corrective !== undefined ? { corrective } : {}),
          ...(top_k !== undefined ? { top_k } : {}),
        })) as AnswerLike;
        return formatAnswer(answer);
      }),
  );

  server.registerTool(
    'list_collections',
    {
      description: 'List collections in the workspace.',
      inputSchema: {
        limit: z.number().int().positive().optional(),
        cursor: z.string().optional(),
      },
    },
    async ({ limit, cursor }) =>
      safeToolCall('list_collections', async () => {
        const page = await client.collections.list({
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
        });
        const items = page.items.map((c) => `- ${c.id} (${c.name})`).join('\n');
        return page.items.length > 0 ? `Collections:\n${items}` : 'No collections.';
      }),
  );
}
