/**
 * Open Wiki / OKF (2026) — the wiki LINK-graph feed stage.
 *
 * Runs for `source_type='wiki'` documents AFTER store, UNCONDITIONALLY — it is
 * deterministic and cheap (zero LLM), so it has no flag to be gated on. v9-M2 (ADR 0009):
 * this used to be described as the always-on sibling of the LLM entity-graph extract
 * stage, gated off by contrast with it; that stage and its flag are gone, so the only
 * writer of the graph tables on the ingest path is now this one. It parses the
 * page's authoritative markdown (`documents.metadata.raw_content`) for wikilinks and feeds
 * the SAME `graph_entities` / `graph_edges` store complementarily:
 *   - the page itself       -> one `type='wiki_page'` entity (node)
 *   - each outbound wikilink -> one `description='wiki_link'` edge to the target page node
 *
 * A link to a not-yet-created page still creates a (dangling) target node — `upsertEntities`
 * is idempotent by normalized_name, so the node merges when that page is later authored.
 * Best-effort: a failure NEVER aborts ingest (the caller wraps it) — the graph is a derived
 * index, the chunks are already committed.
 */
import type { Pool, PoolClient } from 'pg';

import type { GraphEdgeInput, GraphStore } from '../../graph-store/graph-store.js';
import { parseWikilinks, slugifyWikiName } from '../../wiki/wikilink-parser.js';

export interface WikiLinkStageDeps {
  readonly pool: Pick<Pool | PoolClient, 'query'>;
  readonly graphStore: GraphStore;
}

export interface WikiLinkResult {
  /** Distinct wiki_page nodes upserted (this page + resolved/dangling targets). */
  readonly node_count: number;
  /** wiki_link edges upserted this pass. */
  readonly edge_count: number;
}

interface DocRow {
  readonly name: string;
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly metadata: Record<string, unknown> | null;
}

/**
 * The page the console writes to keep an empty wiki folder visible (`<folder>/.keep`). It is a
 * marker, not a page, so it never becomes a graph node or a passage.
 */
const FOLDER_MARKER = '.keep';

export function isFolderMarker(name: string): boolean {
  return name === FOLDER_MARKER || name.endsWith(`/${FOLDER_MARKER}`);
}

/** Feed the page + its wikilinks into the graph store. See module doc. */
export async function wikiLinkStage(
  deps: WikiLinkStageDeps,
  target: { readonly doc_id: string },
): Promise<WikiLinkResult> {
  const docRes = await deps.pool.query<DocRow>(
    `SELECT name, workspace_id, collection_id, metadata FROM documents WHERE id = $1`,
    [target.doc_id],
  );
  const doc = docRes.rows[0];
  if (doc === undefined || isFolderMarker(doc.name)) return { node_count: 0, edge_count: 0 };

  const pageSlug = slugifyWikiName(doc.name);
  if (pageSlug === '') return { node_count: 0, edge_count: 0 };

  const rawContent =
    doc.metadata !== null && typeof doc.metadata['raw_content'] === 'string'
      ? (doc.metadata['raw_content'])
      : '';
  const targets = parseWikilinks(rawContent);

  const scope = { workspaceId: doc.workspace_id, collectionId: doc.collection_id };
  const entities = [
    { name: doc.name, normalizedName: pageSlug, type: 'wiki_page' },
    ...targets.map((t) => ({ name: t, normalizedName: t, type: 'wiki_page' })),
  ];
  const idByName = await deps.graphStore.upsertEntities(scope, entities);
  const srcId = idByName.get(pageSlug);

  let edge_count = 0;
  if (srcId !== undefined && targets.length > 0) {
    // Provenance: the page's first chunk (a real chunk exists — store ran before this).
    // Falls back to the doc id if, exceptionally, no chunk was produced.
    const chunkRes = await deps.pool.query<{ id: string }>(
      `SELECT id FROM chunks WHERE document_id = $1 ORDER BY index LIMIT 1`,
      [target.doc_id],
    );
    const provenance = chunkRes.rows[0]?.id ?? target.doc_id;

    const edges: GraphEdgeInput[] = [];
    for (const t of targets) {
      const dstId = idByName.get(t);
      if (dstId !== undefined && dstId !== srcId) {
        edges.push({ srcEntityId: srcId, dstEntityId: dstId, description: 'wiki_link', sourceChunkId: provenance });
      }
    }
    if (edges.length > 0) edge_count = await deps.graphStore.upsertEdges(scope, edges);
  }

  return { node_count: idByName.size, edge_count };
}
