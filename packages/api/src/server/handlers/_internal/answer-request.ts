/** What the two answer routes do before an answer: check the request, and find the collections to search. */
import { createHash } from 'node:crypto';

import type { Context } from 'hono';
import { PreviousTurnSchema } from 'looprag-contract/answer';
import { RetrievalStrategySchema } from 'looprag-contract/retrieval';
import { z } from 'zod';

import { requestReaders } from '../../auth/request-author.js';
import { getPrincipal } from '../../middleware/auth.js';
import { RERANKER_NOT_CONFIGURED } from '../../providers/reranker-selection.js';
import { jsonErr } from '../../shared/handler-errors.js';
import type { CollectionsRepository } from '../../store/collections-store.js';
import type { ReaderTag } from '../../store/document-readers.js';

const MAX_COLLECTIONS = 100;
const MAX_TURNS = 20;

export const AnswerRequestSchema = z
  .object({
    question: z.string().max(8192),
    /** One collection, several, or none for every one of the workspace. */
    collection_id: z.string().min(1).optional(),
    collection_ids: z.array(z.string().min(1)).min(1).max(MAX_COLLECTIONS).optional(),
    /** The conversation so far, the oldest first. */
    previous_turns: z.array(PreviousTurnSchema).max(MAX_TURNS).default([]),
    // Retriever selection on the ask path, identical enum to /v1/retrievals.
    // Default 'vector' → existing callers unchanged. v9-M2 (ADR 0009): 'graph' and
    // 'global' were REMOVED; the schema rejects them with REMOVED_STRATEGY_MESSAGE.
    strategy: RetrievalStrategySchema.default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    rerank: z.boolean().default(false),
    rerank_top_n: z.number().int().min(1).max(50).optional(),
    /** Grades whether the passages support the answer, and fills `confidence`. */
    self_check: z.boolean().default(false),
    /** Rewrites the question and searches again when what was found has nothing to do with it. */
    corrective: z.boolean().default(false),
    /** Searches the web when `corrective` found nothing. It needs LOOPRAG_TAVILY_API_KEY. */
    corrective_web_fallback: z.boolean().default(false),
    recency_bias: z.boolean().default(false),
    max_chunks_per_document: z.number().int().min(1).max(50).optional(),
  })
  .strict()
  .refine((request) => request.collection_id === undefined || request.collection_ids === undefined, {
    message: 'send collection_id or collection_ids, not both',
    path: ['collection_ids'],
  });

export type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

export interface SearchedCollections {
  readonly ids: readonly string[];
  /** What the retrievers take. */
  readonly collection: string | string[];
  /** Tells apart, in the cache, the collections, and who asks when that changes what is found. */
  readonly cacheId: string;
  readonly epoch: number | string;
}

export interface PreparedAnswer {
  readonly req: AnswerRequest;
  readonly searched: SearchedCollections;
}

/** The checked request, or the response that refuses it. */
export async function prepareAnswer(
  c: Context,
  deps: { readonly collectionsRepo: CollectionsRepository; readonly canRerank?: boolean | undefined; readonly readerTag?: ReaderTag | undefined },
): Promise<PreparedAnswer | Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return jsonErr(c, 400, { error: 'invalid_json' });
  }
  const parsed = AnswerRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const path = firstIssue?.path.join('.') ?? '';
    if (path === 'collection_id') return jsonErr(c, 422, { error: 'invalid_collection_id' });
    return jsonErr(c, 422, { error: 'invalid_request', detail: firstIssue?.message ?? 'validation failed', path });
  }
  const req = parsed.data;
  if (req.rerank && deps.canRerank === false) return jsonErr(c, 422, RERANKER_NOT_CONFIGURED);
  if (req.question.trim().length === 0) return jsonErr(c, 400, { error: 'empty_question' });

  const { workspaceId } = getPrincipal(c);
  const tag = async (searched: readonly string[]): Promise<string> =>
    (await deps.readerTag?.(workspaceId, searched, requestReaders(c))) ?? '';
  if (req.collection_id !== undefined) {
    const found = await deps.collectionsRepo.get(workspaceId, req.collection_id);
    if (found === undefined) return jsonErr(c, 404, { error: 'collection_not_found', id: req.collection_id });
    return { req, searched: { ids: [found.id], collection: found.id, cacheId: found.id + (await tag([found.id])), epoch: found.cache_epoch } };
  }
  const all = await deps.collectionsRepo.list(workspaceId);
  const wanted = req.collection_ids === undefined ? undefined : new Set(req.collection_ids);
  const missing = [...(wanted ?? [])].find((id) => !all.some((collection) => collection.id === id));
  if (missing !== undefined) return jsonErr(c, 404, { error: 'collection_not_found', id: missing });
  const collections = all
    .filter((collection) => wanted?.has(collection.id) ?? true)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const ids = collections.map((collection) => collection.id);
  const hash = (parts: readonly unknown[]): string => createHash('sha256').update(parts.join(',')).digest('hex').slice(0, 32);
  return {
    req,
    searched: { ids, collection: ids, cacheId: `many:${hash(ids)}${await tag(ids)}`, epoch: hash(collections.map((collection) => collection.cache_epoch)) },
  };
}
