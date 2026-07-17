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

/** One finding in a community report (MS GraphRAG structure). */
export interface ReportFinding {
  readonly summary: string;
  readonly explanation: string;
}

/** An intra-community relationship (both endpoints in the community) — report context. */
export interface CommunityRelationship {
  readonly src: string;
  readonly dst: string;
  readonly weight: number;
}

/** A community + its members (names) + intra-community relationships + provenance (M1). */
export interface CommunityForReport {
  readonly id: string;
  readonly communityKey: string;
  readonly level: number;
  readonly members: readonly { id: string; name: string }[];
  readonly relationships: readonly CommunityRelationship[];
  readonly sourceChunkIds: readonly string[];
}

/** A cached/generated community report (M1). */
export interface CommunityReportRecord {
  readonly reportSha: string;
  readonly title: string;
  readonly summary: string;
  readonly fullContent: string;
  readonly findings: readonly ReportFinding[];
  readonly embedding: number[] | null;
}

/** M10 — one community for visualization: its report summary (always-generated at ingest) + top members. */
export interface CommunityView {
  readonly communityKey: string;
  readonly level: number;
  readonly size: number;
  /** The LLM community report summary materialized onto the row (M1); null if not generated yet. */
  readonly summary: string | null;
  /** Top member entity names (by mention count) — a preview of what the community is about. */
  readonly memberNames: readonly string[];
}

export interface CommunityStore {
  /** Replace ALL communities for the scope with `communities` (transactional). Returns count persisted. */
  replaceCommunities(scope: GraphScope, communities: readonly CommunityInput[]): Promise<number>;
  /** Count communities for a workspace (tenant-isolation assertion helper). */
  countByWorkspace(workspaceId: string): Promise<{ communities: number }>;
  /**
   * M10 — read the scope's communities at `level` for visualization: report summary + size + top
   * member names, ordered by size. Read-only; the "always-generated sensemaking" surface.
   */
  listCommunities(scope: GraphScope, opts: { level: number }): Promise<CommunityView[]>;
  /** M1 — list the scope's communities with member names + provenance, for report generation. */
  listCommunitiesForReport(scope: GraphScope): Promise<CommunityForReport[]>;
  /** M1 — look up a cached report by content sha (survives M0's community wipe); null on miss. */
  getCachedReport(scope: GraphScope, reportSha: string): Promise<CommunityReportRecord | null>;
  /** M1 — cache a generated report (idempotent by sha; ON CONFLICT DO NOTHING). */
  putCachedReport(scope: GraphScope, report: CommunityReportRecord): Promise<void>;
  /** M1 — write a report's summary + embedding onto a (fresh) community row.
   *  M13 (loop-console) — also links the community to its full report via reportSha. */
  updateCommunityReport(
    scope: GraphScope,
    communityId: string,
    summary: string,
    embedding: number[] | null,
    reportSha: string,
  ): Promise<void>;

  /** M13 (loop-console) — the full report (title + full_content + findings) for a community
   *  at a level, joined via the community's report_sha. Null when no report was generated. */
  getCommunityReport(
    scope: GraphScope,
    communityKey: string,
    level: number,
  ): Promise<CommunityReportRecord | null>;
}

/** Serialize an embedding to the pgvector text format, or null. */
function toVector(embedding: number[] | null): string | null {
  return embedding === null ? null : `[${embedding.join(',')}]`;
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

    async listCommunitiesForReport(scope) {
      try {
        // (1) communities + their members (names).
        const communitiesRes = await pool.query<{
          id: string;
          community_key: string;
          level: number;
          source_chunk_ids: string[];
          members: { id: string; name: string }[];
        }>(
          `SELECT c.id, c.community_key, c.level, c.source_chunk_ids,
                  COALESCE(
                    json_agg(json_build_object('id', e.id, 'name', e.name))
                      FILTER (WHERE e.id IS NOT NULL),
                    '[]'
                  ) AS members
           FROM graph_communities c
           LEFT JOIN graph_community_members m ON m.community_id = c.id
           LEFT JOIN graph_entities e ON e.id = m.entity_id
           WHERE c.workspace_id = $1 AND c.collection_id = $2
           GROUP BY c.id, c.community_key, c.level, c.source_chunk_ids
           ORDER BY c.level, c.community_key`,
          [scope.workspaceId, scope.collectionId],
        );
        // (2) intra-community relationships (both endpoints members of the SAME community).
        const edgesRes = await pool.query<{
          community_id: string;
          src: string;
          dst: string;
          weight: number;
        }>(
          `SELECT ms.community_id, es.name AS src, ed.name AS dst, ge.weight
           FROM graph_edges ge
           JOIN graph_community_members ms ON ms.entity_id = ge.src_entity_id
           JOIN graph_community_members md ON md.entity_id = ge.dst_entity_id
                AND md.community_id = ms.community_id
           JOIN graph_entities es ON es.id = ge.src_entity_id
           JOIN graph_entities ed ON ed.id = ge.dst_entity_id
           WHERE ge.workspace_id = $1 AND ge.collection_id = $2`,
          [scope.workspaceId, scope.collectionId],
        );
        const relByCommunity = new Map<string, CommunityRelationship[]>();
        for (const e of edgesRes.rows) {
          const list = relByCommunity.get(e.community_id);
          const rel = { src: e.src, dst: e.dst, weight: Number(e.weight) };
          if (list) list.push(rel);
          else relByCommunity.set(e.community_id, [rel]);
        }
        return communitiesRes.rows.map((r) => ({
          id: r.id,
          communityKey: r.community_key,
          level: Number(r.level),
          members: r.members,
          relationships: relByCommunity.get(r.id) ?? [],
          sourceChunkIds: r.source_chunk_ids ?? [],
        }));
      } catch (err) {
        throw new CommunityStoreError('failed to list communities for report', err);
      }
    },

    async getCachedReport(scope, reportSha) {
      try {
        const res = await pool.query<{
          title: string;
          summary: string;
          full_content: string;
          findings: ReportFinding[];
          embedding: string | null;
        }>(
          `SELECT title, summary, full_content, findings, embedding::text AS embedding
           FROM graph_community_reports
           WHERE workspace_id = $1 AND collection_id = $2 AND report_sha = $3`,
          [scope.workspaceId, scope.collectionId, reportSha],
        );
        const row = res.rows[0];
        if (row === undefined) return null;
        return {
          reportSha,
          title: row.title,
          summary: row.summary,
          fullContent: row.full_content,
          findings: row.findings ?? [],
          embedding:
            row.embedding === null
              ? null
              : (JSON.parse(row.embedding) as number[]),
        };
      } catch (err) {
        throw new CommunityStoreError('failed to get cached community report', err);
      }
    },

    async putCachedReport(scope, report) {
      try {
        await pool.query(
          `INSERT INTO graph_community_reports
             (id, workspace_id, collection_id, report_sha, title, summary, full_content, findings, embedding)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::vector)
           ON CONFLICT (workspace_id, collection_id, report_sha) DO NOTHING`,
          [
            randomUUID(),
            scope.workspaceId,
            scope.collectionId,
            report.reportSha,
            report.title,
            report.summary,
            report.fullContent,
            JSON.stringify(report.findings),
            toVector(report.embedding),
          ],
        );
      } catch (err) {
        throw new CommunityStoreError('failed to cache community report', err);
      }
    },

    async updateCommunityReport(scope, communityId, summary, embedding, reportSha) {
      try {
        await pool.query(
          `UPDATE graph_communities
           SET summary = $4, embedding = $5::vector, report_sha = $6
           WHERE id = $3 AND workspace_id = $1 AND collection_id = $2`,
          [scope.workspaceId, scope.collectionId, communityId, summary, toVector(embedding), reportSha],
        );
      } catch (err) {
        throw new CommunityStoreError('failed to update community report', err);
      }
    },

    async getCommunityReport(scope, communityKey, level) {
      try {
        const res = await pool.query<{
          title: string;
          summary: string;
          full_content: string;
          findings: ReportFinding[];
        }>(
          `SELECT r.title, r.summary, r.full_content, r.findings
           FROM graph_communities c
           JOIN graph_community_reports r
             ON r.workspace_id = c.workspace_id
            AND r.collection_id = c.collection_id
            AND r.report_sha = c.report_sha
           WHERE c.workspace_id = $1 AND c.collection_id = $2
             AND c.community_key = $3 AND c.level = $4
             AND c.report_sha IS NOT NULL
           LIMIT 1`,
          [scope.workspaceId, scope.collectionId, communityKey, level],
        );
        const row = res.rows[0];
        if (row === undefined) return null;
        return {
          reportSha: '',
          title: row.title,
          summary: row.summary,
          fullContent: row.full_content,
          findings: row.findings ?? [],
          embedding: null,
        };
      } catch (err) {
        throw new CommunityStoreError('failed to read community report', err);
      }
    },

    async listCommunities(scope, opts) {
      try {
        const res = await pool.query<{
          community_key: string;
          level: number;
          size: number;
          summary: string | null;
          member_names: string[] | null;
        }>(
          `SELECT c.community_key, c.level, c.size, c.summary,
                  (SELECT array_agg(nm) FROM (
                     SELECT e.name AS nm
                     FROM graph_community_members m
                     JOIN graph_entities e ON e.id = m.entity_id
                     WHERE m.community_id = c.id
                     ORDER BY e.mention_count DESC, e.name ASC
                     LIMIT 12
                   ) t) AS member_names
           FROM graph_communities c
           WHERE c.workspace_id = $1 AND c.collection_id = $2 AND c.level = $3
           ORDER BY c.size DESC, c.community_key ASC`,
          [scope.workspaceId, scope.collectionId, opts.level],
        );
        return res.rows.map((r) => ({
          communityKey: r.community_key,
          level: Number(r.level),
          size: Number(r.size),
          summary: r.summary,
          memberNames: r.member_names ?? [],
        }));
      } catch (err) {
        throw new CommunityStoreError('failed to list communities', err);
      }
    },
  };
}
