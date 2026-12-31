/** Where else a passage is: the documents with the same text, within the reach of the person of the request (#546). */
import type { SamePassage, ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Retriever } from 'looprag-core/retrievers';
import type { Pool } from 'pg';

import { HAS_SAME_TEXT_SQL } from './same-text.js';

/** A text can be in thousands of places, and an answer has several citations. */
const MOST_PLACES = 100;
/** How many passages a search reads at most, when many of them are copies. */
const MOST_READ = 400;

export async function findSamePassages(
  pool: Pick<Pool, 'query'>,
  workspaceId: string,
  passageIds: readonly string[],
): Promise<Map<string, SamePassage[]>> {
  if (passageIds.length === 0) return new Map();
  // The hash of a document can be older than its text, so the passage itself has to be there.
  const { rows } = await pool.query<{ id: string; places: SamePassage[] }>(
    `SELECT c.id, same.places
       FROM chunks c JOIN documents d ON d.id = c.document_id
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('document_id', p.id, 'name', p.name, 'source_url', p.source_url))
                         ORDER BY p.created_at, p.id) AS places
          FROM (SELECT o.id, o.name, o.metadata->>'source_url' AS source_url, o.created_at
                  FROM documents o
                 WHERE ${HAS_SAME_TEXT_SQL}
                   AND EXISTS (SELECT 1 FROM chunks e WHERE e.document_id = o.id AND e.text = c.text)
                 ORDER BY o.created_at, o.id LIMIT ${String(MOST_PLACES)}) p) same
      WHERE c.workspace_id = $1 AND c.id = ANY ($2) AND same.places IS NOT NULL`,
    [workspaceId, passageIds],
  );
  return new Map(rows.map(({ id, places }) => [id, places]));
}

/**
 * Gives a passage of equal texts once, at the best place it has, and asks for more passages in place of
 * the ones it joined.
 */
export function joinSamePassages(retriever: Retriever, pool: Pick<Pool, 'query'>): Retriever {
  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      const { workspaceId, top_k: wanted } = params;
      if (workspaceId === undefined) return retriever.retrieve(params);
      let kept: ScoredChunk[];
      for (let asked = wanted; ; asked = Math.min(asked * 4, MOST_READ)) {
        const found = await retriever.retrieve({ ...params, top_k: asked });
        kept = await withoutRepeats(pool, workspaceId, found);
        if (kept.length >= wanted || found.length < asked || asked >= MOST_READ) break;
      }
      kept = kept.slice(0, wanted);
      const elsewhere = await findSamePassages(pool, workspaceId, kept.map(({ id }) => id));
      return kept.map((passage) => {
        const places = elsewhere.get(passage.id);
        return places === undefined ? passage : { ...passage, also_in: places };
      });
    },
    dispose: () => retriever.dispose?.(),
  };
}

/** Keeps the first of the passages with the same words whose documents have the same text. */
async function withoutRepeats(pool: Pick<Pool, 'query'>, workspaceId: string, found: ScoredChunk[]): Promise<ScoredChunk[]> {
  const times = new Map<string, number>();
  for (const { text } of found) times.set(text, (times.get(text) ?? 0) + 1);
  const repeated = found.filter(({ text }) => times.get(text) !== 1);
  if (repeated.length === 0) return found;
  const { rows } = await pool.query<{ id: string; key: string }>(
    `SELECT id, jsonb_build_array(collection_id, coalesce(text_sha256, sha256_hash))::text AS key
       FROM documents WHERE workspace_id = $1 AND id = ANY ($2) AND sha256_hash <> '' AND source_type <> 'wiki'`,
    [workspaceId, repeated.map(({ document_id: id }) => id)],
  );
  const keys = new Map(rows.map(({ id, key }) => [id, key]));
  const given = new Map<string, string>();
  return found.filter(({ document_id: id, text }) => {
    const key = keys.get(id);
    if (key === undefined) return true;
    const passage = `${key}\n${text}`;
    const first = given.get(passage) ?? id;
    given.set(passage, first);
    // A document can have the same words twice, and those are two passages of it.
    return first === id;
  });
}
