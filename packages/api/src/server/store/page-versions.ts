/**
 * The earlier versions of a wiki page (#344). `documents.version` counts the saves of a page, and
 * each save keeps its text under that number, except the ones absorbed by the next save.
 */
import type { Pool } from 'pg';

/** Who wrote a version. Null when it was written before authors were recorded. */
export interface Author {
  /** `user`: a person, named by the platform. `api_key`: a program. `agent`: an AI agent. */
  readonly kind: 'user' | 'api_key' | 'agent';
  readonly id: string;
}

/** Why the server wrote a version by itself: a page that this one links to has a new name (#356). */
export interface VersionReason {
  readonly kind: 'page_renamed';
  readonly page_id: string;
  readonly from: string;
  readonly to: string;
}

export interface PageVersionSummary {
  readonly version: number;
  readonly name: string;
  /** Of a version with a `reason`, who renamed the other page. */
  readonly author: Author | null;
  readonly reason: VersionReason | null;
  readonly created_at: string;
}

export interface PageVersion extends PageVersionSummary {
  readonly content: string;
  readonly okf: Readonly<Record<string, unknown>> | null;
}

export interface PageVersionsReader {
  /** The stored versions of a page, the newest first. */
  listVersions(
    workspaceId: string,
    documentId: string,
    options: { readonly before?: number | undefined; readonly limit: number },
  ): Promise<PageVersionSummary[]>;
  getVersion(workspaceId: string, documentId: string, version: number): Promise<PageVersion | undefined>;
}

/** An editor saves every few seconds. Saves this close to the first of a run are one version. */
const ONE_EDIT_MS = 10 * 60 * 1000;

/** What decides whether the next save absorbs a version. */
export interface EditRun {
  readonly author: Author | null;
  /** When the first save of the run was made. Null for a version no save may absorb. */
  readonly editing_since: Date | null;
}

/** Whether a save by `author` at `now` goes on with the edit that wrote `previous`. */
export function continuesEdit(previous: EditRun, author: Author | null, now: Date): boolean {
  return (
    previous.editing_since !== null &&
    previous.author !== null &&
    previous.author.kind === author?.kind &&
    previous.author.id === author.id &&
    now.getTime() - previous.editing_since.getTime() < ONE_EDIT_MS
  );
}

interface VersionRow {
  readonly version: number;
  readonly name: string;
  readonly author_kind: Author['kind'] | null;
  readonly author_id: string | null;
  readonly reason: VersionReason | null;
  readonly created_at: Date;
}

const toSummary = (row: VersionRow): PageVersionSummary => ({
  version: row.version,
  name: row.name,
  author: row.author_kind === null || row.author_id === null ? null : { kind: row.author_kind, id: row.author_id },
  reason: row.reason,
  created_at: row.created_at.toISOString(),
});

const SUMMARY_COLUMNS = `t.version, coalesce(t.name, d.name) AS name, t.author_kind, t.author_id, t.reason, t.created_at`;
const FROM_VERSIONS = `FROM document_contents t
  JOIN documents d ON d.workspace_id = t.workspace_id AND d.id = t.document_id
 WHERE t.workspace_id = $1 AND t.document_id = $2`;

export function createPostgresPageVersionsReader(pool: Pick<Pool, 'query'>): PageVersionsReader {
  return {
    async listVersions(workspaceId, documentId, { before, limit }) {
      const { rows } = await pool.query<VersionRow>(
        `SELECT ${SUMMARY_COLUMNS} ${FROM_VERSIONS} AND ($3::int IS NULL OR t.version < $3)
          ORDER BY t.version DESC LIMIT $4`,
        [workspaceId, documentId, before ?? null, limit],
      );
      return rows.map(toSummary);
    },
    async getVersion(workspaceId, documentId, version) {
      const { rows } = await pool.query<VersionRow & Pick<PageVersion, 'content' | 'okf'>>(
        `SELECT ${SUMMARY_COLUMNS}, t.content, t.okf ${FROM_VERSIONS} AND t.version = $3`,
        [workspaceId, documentId, version],
      );
      const [row] = rows;
      return row === undefined ? undefined : { ...toSummary(row), content: row.content, okf: row.okf };
    },
  };
}
