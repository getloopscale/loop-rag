/**
 * What a workspace stores and asks, and its limits (#424). Triggers of the database keep the counts.
 *
 * A write is checked after it is made, inside its transaction: by then it holds the row of its
 * workspace, so the count is exact and no other write can take the same place.
 */
import type { Pool } from 'pg';

export type LimitName = 'documents' | 'stored_bytes' | 'questions_per_month';
/** Null is no limit. */
export type Limits = Readonly<Record<LimitName, number | null>>;

export class QuotaExceededError extends Error {
  constructor(readonly limit: LimitName, readonly max: number, readonly used: number) {
    super(`the workspace reached its limit of ${limit}: ${String(used)} of ${String(max)}`);
    this.name = 'QuotaExceededError';
  }
}

/** The limits of a workspace that has none of its own. */
export function limitsFromEnv(env: NodeJS.ProcessEnv): Limits {
  const read = (name: string): number | null => {
    const value = env[name]?.trim();
    if (value === undefined || value === '') return null;
    const limit = Number(value);
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(`${name} must be a whole number, and it is "${value}"`);
    return limit;
  };
  return {
    documents: read('LOOPRAG_MAX_DOCUMENTS'),
    stored_bytes: read('LOOPRAG_MAX_STORED_BYTES'),
    questions_per_month: read('LOOPRAG_MAX_QUESTIONS_PER_MONTH'),
  };
}

export type Sql = (text: string, values: unknown[]) => Promise<{ rows: unknown[] }>;

interface UsageRow {
  readonly documents: number;
  readonly stored_bytes: number;
  readonly questions: number;
  readonly max_documents: number | null;
  readonly max_stored_bytes: number | null;
  readonly max_questions_per_month: number | null;
}

/** The start of the month in UTC, whatever the time zone of the database. */
const MONTH = `date_trunc('month', now() AT TIME ZONE 'UTC')::date`;

async function readUsage(sql: Sql, workspaceId: string): Promise<UsageRow> {
  const { rows } = await sql(
    `SELECT coalesce(u.documents, 0)::float8 AS documents, coalesce(u.stored_bytes, 0)::float8 AS stored_bytes,
            coalesce(q.questions, 0)::float8 AS questions, u.max_documents::float8 AS max_documents,
            u.max_stored_bytes::float8 AS max_stored_bytes, u.max_questions_per_month::float8 AS max_questions_per_month
       FROM (SELECT $1::text AS id) w
       LEFT JOIN workspace_usage u ON u.workspace_id = w.id
       LEFT JOIN workspace_questions q ON q.workspace_id = w.id AND q.month = ${MONTH}`,
    [workspaceId],
  );
  return rows[0] as UsageRow;
}

/**
 * Runs a write that may store more, and refuses it when it goes over a limit. Throwing undoes the
 * transaction. A write that does not grow the use goes on, so that a workspace over a limit that was
 * lowered can still make room.
 */
export async function withinLimits<T>(sql: Sql, workspaceId: string, defaults: Limits, write: () => Promise<T>): Promise<T> {
  const before = await readUsage(sql, workspaceId);
  const result = await write();
  const after = await readUsage(sql, workspaceId);
  for (const name of ['documents', 'stored_bytes'] as const) {
    const max = after[`max_${name}`] ?? defaults[name];
    if (max !== null && after[name] > max && after[name] > before[name]) {
      throw new QuotaExceededError(name, max, before[name]);
    }
  }
  return result;
}

export interface WorkspaceUsage {
  readonly used: Readonly<Record<LimitName, number>>;
  readonly limits: Limits;
}

export interface WorkspaceUsageRepository {
  read(workspaceId: string): Promise<WorkspaceUsage>;
  /** Null gives a limit back to the default of the service. An absent one stays as it is. */
  setLimits(workspaceId: string, limits: Partial<Limits>): Promise<WorkspaceUsage>;
  /** Counts a question, or throws `QuotaExceededError` and does not. */
  addQuestion(workspaceId: string): Promise<void>;
}

export function createPostgresWorkspaceUsage(pool: Pick<Pool, 'query'>, defaults: Limits): WorkspaceUsageRepository {
  const sql: Sql = (text, values) => pool.query(text, values);
  const read = async (workspaceId: string): Promise<WorkspaceUsage> => {
    const row = await readUsage(sql, workspaceId);
    return {
      used: { documents: row.documents, stored_bytes: row.stored_bytes, questions_per_month: row.questions },
      limits: {
        documents: row.max_documents ?? defaults.documents,
        stored_bytes: row.max_stored_bytes ?? defaults.stored_bytes,
        questions_per_month: row.max_questions_per_month ?? defaults.questions_per_month,
      },
    };
  };
  return {
    read,

    async setLimits(workspaceId, limits) {
      const names = (['documents', 'stored_bytes', 'questions_per_month'] as const).filter((name) => limits[name] !== undefined);
      if (names.length > 0) {
        const columns = names.map((name) => `max_${name}`);
        await sql(
          `INSERT INTO workspace_usage (workspace_id, ${columns.join(', ')})
           VALUES ($1, ${columns.map((_, i) => `$${String(i + 2)}`).join(', ')})
           ON CONFLICT (workspace_id) DO UPDATE SET ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`,
          [workspaceId, ...names.map((name) => limits[name])],
        );
      }
      return read(workspaceId);
    },

    async addQuestion(workspaceId) {
      // The row is locked by the update, so two questions cannot both be the last one.
      const { rows } = await sql(
        `INSERT INTO workspace_questions AS q (workspace_id, month, questions)
         SELECT $1, ${MONTH}, 1
          WHERE coalesce((SELECT max_questions_per_month FROM workspace_usage WHERE workspace_id = $1), $2::bigint, 1) >= 1
         ON CONFLICT (workspace_id, month) DO UPDATE SET questions = q.questions + 1
           WHERE q.questions < coalesce((SELECT max_questions_per_month FROM workspace_usage WHERE workspace_id = $1), $2::bigint, q.questions + 1)
         RETURNING 1`,
        [workspaceId, defaults.questions_per_month],
      );
      if (rows.length > 0) return;
      const { used, limits } = await read(workspaceId);
      throw new QuotaExceededError('questions_per_month', limits.questions_per_month ?? 0, used.questions_per_month);
    },
  };
}
