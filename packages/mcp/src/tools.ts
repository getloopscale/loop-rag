import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CONNECTOR_PROVIDERS, RagAPIError, type ConnectParams, type RagClient } from 'looprag';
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
  'connect_source',
  'sync_source',
  'list_sources',
  'get_analytics',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/**
 * The message an MCP client sees when it sends a removed strategy value (EC-11).
 *
 * v9-M2 review round. Before this, the tool schemas carried the narrowed enum but no
 * message override, so a client passing `strategy:'graph'` read zod's default —
 * `"Invalid enum value. Expected 'vector' | 'keyword' | 'hybrid', received 'graph'"` —
 * which names neither the removal, nor the version, nor the ADR, nor the replacement.
 * The `.describe()` on the field is SCHEMA documentation and never reaches the error
 * path. Fail-closed already held; the affordance did not, and only on this surface: the
 * three HTTP routes have given the full message since T1.1.
 *
 * The real server surfaces this text verbatim — `McpServer.validateToolInput`
 * safeParses the input shape and throws `McpError(InvalidParams, 'Input validation
 * error: Invalid arguments for tool <name>: <zod issue message>')`.
 *
 * HAND-DUPLICATED from `looprag`'s `REMOVED_STRATEGY_MESSAGE`, deliberately:
 * `looprag-mcp` depends only on `looprag`, and the SDK is contract-tested
 * to emit no core specifier into its build (EC-1). Adding core here to import one string
 * would fight that boundary for no runtime benefit. This is the same trade the strategy
 * literal itself already makes across the four contract surfaces, and it carries the same
 * protection: a drift-guard test asserts this constant is byte-identical to core's.
 */
export const REMOVED_STRATEGY_MESSAGE =
  "strategy must be one of: vector, keyword, hybrid. 'graph' and 'global' were removed in v9-M2 (see CHANGELOG and ADR 0009); use 'hybrid'.";

/** The narrowed strategy enum, shared by `retrieve` and `ask` so the two cannot drift. */
const strategySchema = z
  .enum(['vector', 'keyword', 'hybrid'], { message: REMOVED_STRATEGY_MESSAGE })
  .optional();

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
 * status, the error code when it has the shape of one, or the error class name. The full error is logged to STDERR
 * (never stdout — EC-1) for the operator.
 */
function safeMessage(toolName: string, err: unknown): string {
  // eslint-disable-next-line no-console -- stderr is the operator channel; stdout is the JSON-RPC stream (EC-1)
  console.error(`[looprag-mcp] tool ${toolName} failed:`, err);
  // Status comes ONLY from a typed SDK API error (a number) — never from a
  // data-derived field (review domain LOW-2 / architecture #1).
  if (err instanceof RagAPIError) {
    const code = err.code !== undefined && /^[a-z][a-z0-9_]{0,63}$/.test(err.code) ? ` (${err.code})` : '';
    return `${toolName} failed: API returned HTTP ${err.status}${code}.`;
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
        strategy: strategySchema.describe("Retriever selection. Default vector. 'graph'/'global' were removed in v9-M2 (ADR 0009)."),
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
        'Ask a question over one collection, several, or the whole workspace. Returns a grounded answer with citations and a confidence verdict (when self_check / corrective are enabled).',
      inputSchema: {
        collection_id: z.string().trim().min(1).optional().describe('Collection id to answer from. Without it, every collection of the workspace.'),
        collection_ids: z.array(z.string().trim().min(1)).min(1).max(100).optional().describe('Several collections to answer from, instead of collection_id.'),
        previous_turns: z
          .array(z.object({ question: z.string().min(1), answer: z.string() }))
          .max(20)
          .optional()
          .describe('The questions and answers before this one, the oldest first, when the question points back to them.'),
        question: z.string().trim().min(1).describe('The question to answer.'),
        strategy: strategySchema.describe("Retriever selection (vector/keyword/hybrid). Default vector. 'graph'/'global' were removed in v9-M2 (ADR 0009)."),
        self_check: z.boolean().optional().describe('M0: groundedness self-check → confidence.'),
        corrective: z.boolean().optional().describe('M1: corrective retrieval (relevance-gate + rewrite).'),
        top_k: z.number().int().positive().optional(),
      },
    },
    async ({ collection_id, collection_ids, previous_turns, question, strategy, self_check, corrective, top_k }) =>
      safeToolCall('ask', async () => {
        const answer = (await client.answers.create({
          ...(collection_id !== undefined ? { collection_id } : {}),
          ...(collection_ids !== undefined ? { collection_ids } : {}),
          ...(previous_turns !== undefined ? { previous_turns } : {}),
          question,
          ...(strategy !== undefined ? { strategy } : {}),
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

  server.registerTool(
    'connect_source',
    {
      description:
        'Connect an external data source to a collection. Per-provider credentials: google-drive/dropbox/gmail/box/microsoft-365 → OAuth `refresh_token`; salesforce → `refresh_token`+`instance_url`+`object`+`fields`; zendesk → `subdomain`+`email`+`api_token`; notion → `token`; github → `token`+`repos`; s3 → `access_key_id`+`secret_access_key`+`region`+`bucket`; web → `seed_url`; slack → `bot_token`.',
      inputSchema: {
        provider: z.enum(CONNECTOR_PROVIDERS).describe('The connector provider.'),
        collection_id: z.string().trim().min(1).describe('Target collection id.'),
        refresh_token: z.string().optional().describe('OAuth refresh token (google-drive/dropbox/gmail/box/salesforce/microsoft-365).'),
        instance_url: z.string().optional().describe('Salesforce instance URL.'),
        object: z.string().optional().describe('Salesforce sObject to sync.'),
        fields: z.array(z.string()).optional().describe('Salesforce field list.'),
        subdomain: z.string().optional().describe('Zendesk subdomain.'),
        email: z.string().optional().describe('Zendesk agent email.'),
        api_token: z.string().optional().describe('Zendesk API token.'),
        token: z.string().optional().describe('Static access token (notion/github).'),
        repos: z.array(z.string()).optional().describe('GitHub repo list (`owner/repo`).'),
        bot_token: z.string().optional().describe('Slack bot token (`xoxb-…`).'),
        access_key_id: z.string().optional(),
        secret_access_key: z.string().optional(),
        region: z.string().optional(),
        bucket: z.string().optional(),
        prefix: z.string().optional(),
        session_token: z.string().optional(),
        seed_url: z.string().url().optional().describe('Web-crawler seed URL.'),
        max_depth: z.number().int().positive().optional(),
        max_pages: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      // The credential is forwarded to the server (which encrypts + vaults it) and is
      // NEVER echoed back — safeToolCall surfaces only the HTTP status on failure (D3).
      safeToolCall('connect_source', async () => {
        const conn = await client.connectors.connect(args as ConnectParams);
        return `Connected ${conn.id} (${conn.provider_id}) to collection ${conn.collection_id}.`;
      }),
  );

  server.registerTool(
    'sync_source',
    {
      description: 'Trigger an incremental sync for a connected source.',
      inputSchema: { connection_id: z.string().trim().min(1).describe('The connection id (`conn_…`).') },
    },
    async ({ connection_id }) =>
      safeToolCall('sync_source', async () => {
        await client.connectors.sync(connection_id);
        return `Sync enqueued for connection ${connection_id}.`;
      }),
  );

  server.registerTool(
    'list_sources',
    {
      description: 'List the connected data sources in the workspace.',
      inputSchema: { limit: z.number().int().positive().optional() },
    },
    async ({ limit }) =>
      safeToolCall('list_sources', async () => {
        const page = await client.connectors.list(limit !== undefined ? { limit } : {});
        const items = page.items
          .map((c) => `- ${c.id} (${c.provider_id} → ${c.collection_id}) [${c.status}]`)
          .join('\n');
        return page.items.length > 0 ? `Sources:\n${items}` : 'No connected sources.';
      }),
  );

  server.registerTool(
    'get_analytics',
    {
      description: 'Get retrieval + answer usage analytics for the workspace.',
      inputSchema: {},
    },
    async () =>
      safeToolCall('get_analytics', async () => {
        const a = await client.analytics.summary();
        return [
          `Retrievals: ${a.totals.retrievals}`,
          `Answers: ${a.totals.answers}`,
          `Empty-retrieval rate: ${a.totals.empty_retrieval_rate}`,
          `Latency p50/p95: ${a.latency.p50_ms}/${a.latency.p95_ms} ms`,
        ].join('\n');
      }),
  );
}
