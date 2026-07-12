/**
 * ROADMAP-v5.md M0 (GraphRAG global-sensemaking, plan T1.1) — the community persistence port.
 *
 * A narrow port over `graph_communities` + `graph_community_members`. `replaceCommunities`
 * is a scoped batch replace (DELETE the scope's communities, then set-based INSERT) run in a
 * single transaction on a PINNED client (a Pool would spread BEGIN/COMMIT across different
 * pooled connections). A transaction-scoped advisory lock keyed by (workspace, collection)
 * serializes concurrent replaces of the same scope → last-writer-wins, never a mixed state.
 * This is the right shape for M0's batch recompute (the M4 DRIFT milestone revisits incremental
 * merge). Workspace+collection scoped (Model-B tenancy). A driver failure surfaces as a typed
 * `CommunityStoreError` (Rule 8).
 */
import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import type { GraphScope } from './graph-store.js';

/** Raised on any community-store persistence failure — typed, carries the cause. */
export class CommunityStoreError extends Error {
  override readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'CommunityStoreError';
    this.cause = cause;
  }
}

/** One community to persist (identity = communityKey within the scope+level). */
export interface CommunityInput {
  readonly communityKey: string;
  readonly level: number;
  readonly parentKey: string | null;
  readonly memberEntityIds: readonly string[];
  readonly sourceChunkIds: readonly string[];
  readonly size: number;
}

export interface CommunityStore {
  /** Replace ALL communities for the scope with `communities` (transactional). Returns count persisted. */
  replaceCommunities(scope: GraphScope, communities: readonly CommunityInput[]): Promise<number>;
  /** Count communities for a workspace (tenant-isolation assertion helper). */
  countByWorkspace(workspaceId: string): Promise<{ communities: number }>;
}

/** Minimal Pool surface: `connect()` for the transaction + `query` for reads. */
type PoolLike = Pick<Pool, 'connect' | 'query'>;

export function createCommunityStore(pool: PoolLike): CommunityStore {
  return {
    async replaceCommunities(scope, communities) {
      let client: PoolClient;
      try {
        client = await pool.connect();
      } catch (err) {
        throw new CommunityStoreError('failed to acquire a client for community replace', err);
      }
      try {
        await client.query('BEGIN');
        // Serialize concurrent replaces of the SAME scope: a transaction-scoped advisory
        // lock keyed by (workspace, collection) makes two parallel `replaceCommunities`
        // last-writer-wins instead of interleaving into a mixed DELETE+INSERT state
        // (which READ COMMITTED with disjoint keys would otherwise allow). Released on
        // COMMIT/ROLLBACK.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `graph_communities:${scope.workspaceId}:${scope.collectionId}`,
        ]);
        // Members cascade on community delete (FK ON DELETE cascade), so deleting the
        // scope's communities clears the old membership too.
        await client.query(
          'DELETE FROM graph_communities WHERE workspace_id = $1 AND collection_id = $2',
          [scope.workspaceId, scope.collectionId],
        );
        if (communities.length > 0) {
          const ids = communities.map(() => randomUUID());
          // Multi-row VALUES (not unnest): `source_chunk_ids` is a per-row text[]; a 2D
          // array through unnest would FLATTEN it. The driver maps each JS string[] to a
          // text[] column value. 8 columns per row.
          const rows: string[] = [];
          const params: unknown[] = [];
          for (let i = 0; i < communities.length; i++) {
            const c = communities[i]!;
            const b = i * 8;
            rows.push(
              `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}::text[])`,
            );
            params.push(
              ids[i],
              scope.workspaceId,
              scope.collectionId,
              c.communityKey,
              c.level,
              c.parentKey,
              c.size,
              c.sourceChunkIds,
            );
          }
          await client.query(
            `INSERT INTO graph_communities
               (id, workspace_id, collection_id, community_key, level, parent_key, size, source_chunk_ids)
             VALUES ${rows.join(', ')}`,
            params,
          );
          // Membership rows: flatten (communityId, entityId) pairs.
          const memberCommunityIds: string[] = [];
          const memberEntityIds: string[] = [];
          for (let i = 0; i < communities.length; i++) {
            for (const entityId of communities[i]!.memberEntityIds) {
              memberCommunityIds.push(ids[i]!);
              memberEntityIds.push(entityId);
            }
          }
          if (memberCommunityIds.length > 0) {
            await client.query(
              `INSERT INTO graph_community_members (community_id, entity_id, workspace_id, collection_id)
               SELECT cid, eid, $1, $2
               FROM unnest($3::text[], $4::text[]) AS u(cid, eid)`,
              [scope.workspaceId, scope.collectionId, memberCommunityIds, memberEntityIds],
            );
          }
        }
        await client.query('COMMIT');
        return communities.length;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback failure — surface the original error below
        }
        throw new CommunityStoreError('failed to replace graph communities', err);
      } finally {
        client.release();
      }
    },

    async countByWorkspace(workspaceId) {
      try {
        const res = await pool.query<{ c: string }>(
          'SELECT count(*)::text AS c FROM graph_communities WHERE workspace_id = $1',
          [workspaceId],
        );
        return { communities: Number(res.rows[0]?.c ?? 0) };
      } catch (err) {
        throw new CommunityStoreError('failed to count graph communities by workspace', err);
      }
    },
  };
}
