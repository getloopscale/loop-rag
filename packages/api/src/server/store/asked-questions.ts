/**
 * The questions that got no answer, and the ones whose answer a reader rated (#377).
 *
 * A question can have personal data. A workspace keeps none until somebody turns it on, by choosing for
 * how many days, and none of this goes to the logs. An answer that nobody rated within a day is removed.
 */
import type { Pool } from 'pg';

export interface AskedQuestion {
  /** The id of the answer. */
  readonly id: string;
  readonly question: string;
  /** What the person wrote, when `question` was completed from the turns before it. */
  readonly asked?: string;
  readonly askedBy: string | null;
  readonly collectionIds: readonly string[];
  readonly outcome: 'answered' | 'no_evidence';
  readonly answer: string;
  readonly documentIds: readonly string[];
}

export interface UnansweredQuestion {
  /** As it was asked the last time. */
  readonly question: string;
  readonly times_asked: number;
  /** How many different people asked it. */
  readonly people: number;
  readonly first_asked_at: string;
  readonly last_asked_at: string;
  readonly collection_ids: string[];
}

export interface RatedAnswer {
  readonly answer_id: string;
  readonly question: string;
  readonly answer: string;
  readonly helpful: boolean;
  readonly document_ids: string[];
  readonly asked_at: string;
  readonly rated_at: string;
}

export interface QuestionsQuery {
  readonly since: Date;
  readonly limit: number;
}

export interface AskedQuestions {
  /** Keeps it, when the workspace keeps its questions. */
  keep(workspaceId: string, asked: AskedQuestion): Promise<void>;
  /** False when the person has no such answer: it was not kept, it was removed, or somebody else asked. */
  rate(workspaceId: string, askedBy: string | null, answerId: string, helpful: boolean): Promise<boolean>;
  /** Asked by the most people first. */
  unanswered(workspaceId: string, query: QuestionsQuery): Promise<UnansweredQuestion[]>;
  /** The last rated first. */
  rated(workspaceId: string, helpful: boolean | undefined, query: QuestionsQuery): Promise<RatedAnswer[]>;
  /** For how many days a question is kept. 0 when the workspace keeps none. */
  retentionDays(workspaceId: string): Promise<number>;
  /** It also removes at once what is older than the new number of days. */
  setRetentionDays(workspaceId: string, days: number): Promise<void>;
}

/** Two questions with the same words are the same one, whatever the case, the accents and the punctuation. */
export function questionKey(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function createAskedQuestions(pool: Pick<Pool, 'query'>): AskedQuestions {
  return {
    async keep(workspaceId, { id, question, asked, askedBy, collectionIds, outcome, answer, documentIds }) {
      await pool.query(
        `INSERT INTO asked_questions (id, workspace_id, question, question_key, asked_by, collection_ids, outcome, answer, document_ids)
         SELECT $2, $1, CASE WHEN restricted THEN $10 ELSE $3 END, CASE WHEN restricted THEN $11 ELSE $4 END, $5, $6, $7,
                CASE WHEN restricted THEN '' ELSE $8 END, $9
           FROM question_settings,
                -- The people in charge read this list. The answer can have what only its reader may see, and so
                -- can a question that was completed from the answers before it.
                LATERAL (SELECT EXISTS (SELECT 1 FROM connections c WHERE c.workspace_id = $1 AND c.readable_by = 'source'
                                           AND c.collection_id = ANY ($6)) AS restricted) r
          WHERE workspace_id = $1 AND retention_days > 0`,
        [
          workspaceId, id, question, questionKey(question), askedBy, collectionIds, outcome, answer, documentIds,
          asked ?? question, questionKey(asked ?? question),
        ],
      );
    },

    async rate(workspaceId, askedBy, answerId, helpful) {
      const { rowCount } = await pool.query(
        `UPDATE asked_questions SET helpful = $4, rated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND asked_by IS NOT DISTINCT FROM $3`,
        [workspaceId, answerId, askedBy, helpful],
      );
      return (rowCount ?? 0) > 0;
    },

    async unanswered(workspaceId, { since, limit }) {
      const { rows } = await pool.query<Omit<UnansweredQuestion, 'first_asked_at' | 'last_asked_at'> & { first: Date; last: Date }>(
        `SELECT (array_agg(question ORDER BY created_at DESC))[1] AS question, count(*)::int AS times_asked,
                count(DISTINCT coalesce(asked_by, ''))::int AS people, min(created_at) AS first, max(created_at) AS last,
                (array_agg(to_jsonb(collection_ids) ORDER BY created_at DESC))[1] AS collection_ids
           FROM asked_questions
          WHERE workspace_id = $1 AND outcome = 'no_evidence' AND created_at >= $2
          GROUP BY question_key ORDER BY people DESC, last DESC LIMIT $3`,
        [workspaceId, since, limit],
      );
      return rows.map(({ first, last, ...row }) => ({
        ...row, first_asked_at: first.toISOString(), last_asked_at: last.toISOString(),
      }));
    },

    async rated(workspaceId, helpful, { since, limit }) {
      const { rows } = await pool.query<Omit<RatedAnswer, 'asked_at' | 'rated_at'> & { asked: Date; rated: Date }>(
        `SELECT id AS answer_id, question, answer, helpful, document_ids, created_at AS asked, rated_at AS rated
           FROM asked_questions
          WHERE workspace_id = $1 AND rated_at >= $2 AND ($3::boolean IS NULL OR helpful = $3)
          ORDER BY rated_at DESC, id LIMIT $4`,
        [workspaceId, since, helpful ?? null, limit],
      );
      return rows.map(({ asked, rated, ...row }) => ({ ...row, asked_at: asked.toISOString(), rated_at: rated.toISOString() }));
    },

    async retentionDays(workspaceId) {
      const { rows } = await pool.query<{ retention_days: number }>(
        'SELECT retention_days FROM question_settings WHERE workspace_id = $1',
        [workspaceId],
      );
      return rows[0]?.retention_days ?? 0;
    },

    async setRetentionDays(workspaceId, days) {
      await pool.query(
        `WITH setting AS (
           INSERT INTO question_settings (workspace_id, retention_days) VALUES ($1, $2)
           ON CONFLICT (workspace_id) DO UPDATE SET retention_days = excluded.retention_days)
         DELETE FROM asked_questions WHERE workspace_id = $1 AND ($2 = 0 OR created_at < now() - make_interval(days => $2))`,
        [workspaceId, days],
      );
    },
  };
}

const PURGE_BATCH = 1_000;

/** Removes what is past its time, in every workspace. Only the worker can read them all. */
export async function purgeAskedQuestions(pool: Pick<Pool, 'query'>, stopped: () => boolean = () => false): Promise<number> {
  let removed = 0;
  for (let batch = PURGE_BATCH; batch === PURGE_BATCH && !stopped(); removed += batch) {
    const { rowCount } = await pool.query(
      `DELETE FROM asked_questions WHERE id = ANY (ARRAY(
         SELECT q.id FROM asked_questions q LEFT JOIN question_settings s ON s.workspace_id = q.workspace_id
          WHERE q.created_at < now() - interval '1 day'
            AND ((q.outcome = 'answered' AND q.helpful IS NULL)
              OR q.created_at < now() - make_interval(days => coalesce(s.retention_days, 0)))
          LIMIT ${String(PURGE_BATCH)} FOR UPDATE OF q SKIP LOCKED))`,
    );
    batch = rowCount ?? 0;
  }
  return removed;
}
