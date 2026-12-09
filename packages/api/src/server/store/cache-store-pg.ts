/**
 * Postgres-backed `Cache` (M9 T6.1) — the shared backend (zero new dep; reuses
 * the existing `pg` pool). Stores entries in `cache_entries(workspace_id,
 * namespace, key, value jsonb, expires_at timestamptz)` PK
 * `(workspace_id, namespace, key)`.
 *
 * The port's `ns` namespace is split into `workspace_id` + `namespace` on the
 * first `:` so multi-tenant rows are physically partitionable by workspace
 * (mirrors anythingllm `cache_data.belongsTo`,
 * `.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:224`).
 *
 * **Fail-open (ADR D1):** every method swallows pool/SQL errors (logs a
 * warning) and degrades to "not cached" — a DB outage NEVER breaks a request.
 * TTL is enforced lazily on read (`expires_at > now()`). The orchestration
 * layer (T4.2) re-validates the value shape on a hit, so this impl returns the
 * raw parsed `value` and never throws on a hit (EC-2).
 */
import type { Cache } from 'looprag-core/caches';
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';

/** Split a port `ns` (`${workspaceId}:${kind}...`) into (workspace_id, namespace).
 * Everything before the first `:` is the workspace; the rest is the namespace.
 * A `ns` with no `:` puts the whole string in `namespace` with an empty
 * workspace (still isolated — empty workspace is its own partition). */
function splitNs(ns: string): { workspaceId: string; namespace: string } {
  const idx = ns.indexOf(':');
  if (idx === -1) return { workspaceId: '', namespace: ns };
  return { workspaceId: ns.slice(0, idx), namespace: ns.slice(idx + 1) };
}

export function createPostgresCache(pool: Pool, logger?: Logger): Cache {
  return {
    async get<T>(ns: string, key: string): Promise<T | undefined> {
      try {
        const { workspaceId, namespace } = splitNs(ns);
        const res = await pool.query<{ value: T }>(
          `SELECT value FROM cache_entries
           WHERE workspace_id = $1 AND namespace = $2 AND key = $3
             AND (expires_at IS NULL OR expires_at > now())
           LIMIT 1`,
          [workspaceId, namespace, key],
        );
        const row = res.rows[0];
        return row === undefined ? undefined : row.value;
      } catch (err) {
        logger?.warn({ err: String(err), ns }, 'cache_pg_get_failed');
        return undefined; // fail-open
      }
    },

    async set<T>(ns: string, key: string, value: T, ttlMs?: number): Promise<void> {
      try {
        const { workspaceId, namespace } = splitNs(ns);
        const expiresClause = ttlMs !== undefined ? `now() + ($5 || ' milliseconds')::interval` : 'NULL';
        const params: unknown[] = [workspaceId, namespace, key, JSON.stringify(value)];
        if (ttlMs !== undefined) params.push(String(ttlMs));
        await pool.query(
          `INSERT INTO cache_entries (workspace_id, namespace, key, value, expires_at)
           VALUES ($1, $2, $3, $4::jsonb, ${expiresClause})
           ON CONFLICT (workspace_id, namespace, key)
           DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
          params,
        );
      } catch (err) {
        logger?.warn({ err: String(err), ns }, 'cache_pg_set_failed');
        // fail-open: a failed write degrades to "not cached".
      }
    },

    async delete(ns: string, key: string): Promise<void> {
      try {
        const { workspaceId, namespace } = splitNs(ns);
        await pool.query(
          `DELETE FROM cache_entries WHERE workspace_id = $1 AND namespace = $2 AND key = $3`,
          [workspaceId, namespace, key],
        );
      } catch (err) {
        logger?.warn({ err: String(err), ns }, 'cache_pg_delete_failed');
        // fail-open
      }
    },
  };
}
