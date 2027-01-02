/**
 * Postgres-backed documents store. Implements `DocumentsRepository`
 * (T3.1) against the `documents` table defined in `looprag-core/vectorstore`
 * (schema R0.2 + T1.2 additions). DIP wiring: injected by `createApp({pool})`
 * when a `pg.Pool` is present; falls back to in-memory sibling otherwise.
 *
 * Mirrors `collections-store-pg.ts` shape:
 *  - `db.transaction` + `SELECT FOR UPDATE` in `update` for lost-update
 *    safety (status changes are concurrency-sensitive at the EC-3 cancel
 *    path).
 *  - Pure helper (`_mapRow`) exported with `_` prefix for unit-test access
 *    without mocking Drizzle. Transition validation is enforced by
 *    `assertTransition` from the state machine (#74 — shared with the in-memory
 *    store; tested in ingest-state-machine.test.ts).
 *
 * Minimal-slice Document shape (T3.1) is a subset of the DB schema. Extra
 * DB columns (current_step, external_id, size_bytes, page_count,
 * chunk_count, errors) receive defaults at INSERT and are ignored at
 * SELECT. The full surface lands when handlers in T4.2 + observability
 * follow-ups need them.
 *
 * @see ADR D4 + D5 (idempotency on (collection_id, sha256_hash))
 * @see T2.4 state machine (canTransition + assertTransition — shared validator)
 * @see T3.1 documents-store.ts (interface + in-memory sibling)
 */
import { createId } from '@paralleldrive/cuid2';
import { and, asc, count, eq, getTableColumns, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { parseWikilinks } from 'looprag-core/pipeline';
import {
  collections,
  document_contents as contents,
  documents,
  original_files as originals,
  type DocumentRow,
  documentReaders,
} from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import { assertTransition, type DocumentStatus } from '../ingest/ingest-state-machine.js';
import { HAS_LIVE_JOB_SQL } from '../queue/ingest-recovery.js';

import { bumpCacheEpoch } from './collections-store-pg.js';
import { storedMetadata, TEXT_METADATA_KEYS } from './document-metadata.js';
import { nextVerification, toVerification } from './document-verification.js';
import {
  changesDocument,
  changesText,
  CollectionNotFoundError,
  isExpectedState,
  isKnownByText,
  nextMetadata,
  SameFileError,
  SameTextInProgressError,
  toDocumentPage,
  type CreateDocumentInput,
  type Document,
  type DocumentFilters,
  type DocumentsRepository,
  type EnqueueAfterUpdate,
  type ExpectedDocumentState,
  type ListDocumentsOptions,
  type SameFile,
  type TransactionSql,
  type UpdateDocumentInput,
  type UpdateIfUnchangedOutcome,
  nextFailure,
} from './documents-store.js';
import { continuesEdit, type Author, type VersionReason } from './page-versions.js';
import { HAS_SAME_TEXT_SQL } from './same-text.js';
import { type Limits, limitsFromEnv, withinLimits } from './workspace-usage.js';

const ID_PREFIX = 'doc_';

/** The keys a list leaves out, as the text[] the jsonb `-` operator takes. */
const TEXT_KEYS_SQL = `ARRAY[${TEXT_METADATA_KEYS.map((key) => `'${key}'`).join(', ')}]`;

/**
 * Convert a Drizzle row to the minimal-slice Document shape. Status is cast
 * via type assertion — the lib schema stores `text` while the api layer
 * narrows to the 5-state `DocumentStatus` union (lib still 4-state per
 * T2.4 followup note; api-side superset is intentional per EC-3
 * absorption).
 */
export function _mapRow(row: DocumentRow, text?: DocumentText | null): Document {
  // The text and the job id have columns of their own, and a document still shows them here. The
  // worker moves the ones that older releases left in `metadata` (#343). Until then the job id there
  // is the right one, even when it is absent: those releases did not know the column.
  const metadata: Record<string, unknown> = { ...(row.metadata as Record<string, unknown> | null) };
  if (row.ingest_job_id !== null && !('raw_content' in metadata)) metadata['job_id'] ??= row.ingest_job_id;
  if (text !== undefined && text !== null) {
    metadata['raw_content'] = text.content;
    if (text.loaded_chunks !== null) metadata['loaded_chunks'] = text.loaded_chunks;
  }
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    collection_id: row.collection_id,
    status: row.status as DocumentStatus,
    name: row.name,
    source_type: row.source_type as 'raw' | 'url',
    source_uri: row.source_uri,
    sha256_hash: row.sha256_hash,
    idempotency_key: row.idempotency_key,
    external_id: row.external_id,
    version: row.version,
    metadata,
    failure: row.failure as Document['failure'] & (object | null),
    owner_id: row.owner_id,
    verification: toVerification(row),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

interface DocumentText {
  readonly content: string;
  readonly loaded_chunks: string | null;
}

/** An escaped null character in JSON, and not the text `\\u0000`, whose backslash is the one that is escaped. */
const NULL_IN_JSON = /(?<!\\)((?:\\\\)*)\\u0000/g;

/** PostgreSQL keeps no null character. A space in its place leaves `page_starts` and the other places as they are. */
function textOf({ raw_content: content, loaded_chunks: chunks }: Readonly<Record<string, unknown>>): DocumentText | null {
  if (typeof content !== 'string') return null;
  return {
    content: content.replaceAll('\0', ' '),
    loaded_chunks: typeof chunks === 'string' ? chunks.replace(NULL_IN_JSON, '$1 ') : null,
  };
}

/** The text of the version the document is at, and never of an earlier one. */
const CURRENT_TEXT = and(
  eq(contents.workspace_id, documents.workspace_id),
  eq(contents.document_id, documents.id),
  eq(contents.version, documents.version),
);

/** Not in the trash (#345). Every read but the one of the trash has it. */
const LIVE = isNull(documents.deleted_at);

/** A page of the wiki is identified by its id, never by its text (#339). */
const sameFile = (workspaceId: string, { collection_id: collectionId, sha256_hash: hash, name }: SameFile): SQL | undefined =>
  and(
    eq(documents.workspace_id, workspaceId),
    eq(documents.collection_id, collectionId),
    eq(documents.sha256_hash, hash),
    eq(documents.name, name),
    ne(documents.source_type, 'wiki'),
  );

const jobIdOf = (metadata: Readonly<Record<string, unknown>>): string | null =>
  typeof metadata['job_id'] === 'string' ? metadata['job_id'] : null;

interface LockedDocument {
  readonly document: Document;
  /** An older release wrote it, and the worker did not move the text yet. */
  readonly textInMetadata: boolean;
}

interface TextWrite {
  /** The document before the write. Absent when the write creates it. */
  readonly previous?: Document;
  readonly author?: Author | undefined;
  readonly separate_version?: boolean | undefined;
  readonly reason?: VersionReason | undefined;
  readonly original_id?: string | undefined;
}

/** Gives the document the file its new text came from, and lets go of the one it had. */
async function replaceOriginal(
  tx: Pick<NodePgDatabase, 'update'>,
  row: DocumentRow,
  originalId: string | undefined,
): Promise<void> {
  const ofWorkspace = eq(originals.workspace_id, row.workspace_id);
  if (row.version > 1) {
    await tx
      .update(originals)
      .set({ document_id: null })
      .where(
        and(ofWorkspace, eq(originals.document_id, row.id), originalId === undefined ? undefined : ne(originals.id, originalId)),
      );
  }
  if (originalId === undefined) return;
  const { rowCount } = await tx
    .update(originals)
    .set({ document_id: row.id, attached_at: new Date() })
    .where(
      and(ofWorkspace, eq(originals.id, originalId), or(isNull(originals.document_id), eq(originals.document_id, row.id))),
    );
  if (rowCount !== 1) throw new Error(`the uploaded file ${originalId} is gone: the upload took too long`);
}

/**
 * Stores the text `metadata` carries as the text of the version `row` is at. A wiki page keeps the
 * versions before it. Any other document keeps only this one.
 */
async function writeText(
  tx: Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete'>,
  row: DocumentRow,
  metadata: Readonly<Record<string, unknown>>,
  { previous, author, separate_version: separate = false, reason, original_id: originalId }: TextWrite,
): Promise<void> {
  if (row.source_type !== 'wiki' && previous?.version !== row.version) await replaceOriginal(tx, row, originalId);
  const ofDocument = and(eq(contents.workspace_id, row.workspace_id), eq(contents.document_id, row.id));
  const text = textOf(metadata);
  if (text === null) {
    await tx.delete(contents).where(ofDocument);
    return;
  }
  const key = { workspace_id: row.workspace_id, document_id: row.id };
  const target = [contents.workspace_id, contents.document_id, contents.version];
  if (row.source_type !== 'wiki') {
    await tx
      .insert(contents)
      .values({ ...key, version: row.version, ...text })
      .onConflictDoUpdate({ target, set: text });
    await tx.delete(contents).where(and(ofDocument, ne(contents.version, row.version)));
    return;
  }

  let editingSince: Date | null = null;
  if (previous !== undefined && previous.version !== row.version) {
    const ofPrevious = and(ofDocument, eq(contents.version, previous.version));
    const [run] = await tx
      .select({
        author_kind: contents.author_kind,
        author_id: contents.author_id,
        editing_since: contents.editing_since,
      })
      .from(contents)
      .where(ofPrevious);
    if (run === undefined) await keepUnrecordedVersion(tx, previous);
    const continued =
      run !== undefined &&
      continuesEdit({ author: toAuthor(run), editing_since: run.editing_since }, author ?? null, row.updated_at);
    if (continued && !separate) await tx.delete(contents).where(ofPrevious);
    if (!separate) editingSince = continued ? run.editing_since : row.updated_at;
  }
  const pageText = { ...text, links: parseWikilinks(text.content) };
  const version = {
    ...pageText,
    name: row.name,
    okf: metadata['okf'] ?? null,
    author_kind: author?.kind ?? null,
    author_id: author?.id ?? null,
    reason: reason ?? null,
    editing_since: editingSince,
  };
  await tx
    .insert(contents)
    .values({ ...key, version: row.version, ...version })
    .onConflictDoUpdate({ target, set: previous?.version === row.version ? pageText : version });
}

const toAuthor = (row: { author_kind: string | null; author_id: string | null }): Author | null =>
  row.author_kind === null || row.author_id === null
    ? null
    : { kind: row.author_kind as Author['kind'], id: row.author_id };

/** The text a page had before it was edited for the first time on this release: only `metadata` has it. */
async function keepUnrecordedVersion(tx: Pick<NodePgDatabase, 'insert'>, page: Document): Promise<void> {
  const content = page.metadata['raw_content'];
  if (typeof content !== 'string') return;
  await tx.insert(contents).values({
    workspace_id: page.workspace_id,
    document_id: page.id,
    version: page.version,
    content,
    name: page.name,
    okf: page.metadata['okf'] ?? null,
    created_at: new Date(page.updated_at),
  });
}

function filtersOf(workspaceId: string, filters: DocumentFilters): SQL[] {
  const conditions: SQL[] = [LIVE, eq(documents.workspace_id, workspaceId)];
  if (filters.collection_id !== undefined) conditions.push(eq(documents.collection_id, filters.collection_id));
  if (filters.kind === 'page') conditions.push(eq(documents.source_type, 'wiki'));
  if (filters.kind === 'file') conditions.push(ne(documents.source_type, 'wiki'));
  if (filters.status !== undefined) conditions.push(eq(documents.status, filters.status));
  if (filters.owner_id !== undefined) conditions.push(eq(documents.owner_id, filters.owner_id));
  if (filters.verification === 'unverified') conditions.push(isNull(documents.verified_until));
  if (filters.verification === 'verified') conditions.push(sql`${documents.verified_until} > now()`);
  if (filters.verification === 'review_due') conditions.push(sql`${documents.verified_until} <= now()`);
  if (filters.updated_since !== undefined) conditions.push(sql`${documents.updated_at} >= ${filters.updated_since}::timestamptz`);
  return conditions;
}

export function createPostgresDocumentsRepository(
  pool: Pool,
  limits: Limits = limitsFromEnv(process.env),
): DocumentsRepository {
  const db = drizzle(pool);

  /** A transaction that also takes the queries of the queue, and holds the write to the limits of the workspace. */
  const inTransaction = async <T>(
    workspaceId: string,
    work: (tx: Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete'>, sql: TransactionSql) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      return await drizzle(client).transaction((tx) =>
        withinLimits(
          (text, values) => client.query<Record<string, unknown>>(text, values),
          workspaceId,
          limits,
          () => work(tx, { executeSql: (text, values) => client.query<Record<string, unknown>>(text, values) }),
        ),
      );
    } finally {
      client.release();
    }
  };

  /** The first document `where` finds, with its text. */
  const findOne = async (where: SQL | undefined): Promise<Document | undefined> => {
    const [found] = await db.select().from(documents).leftJoin(contents, CURRENT_TEXT).where(and(LIVE, where)).limit(1);
    return found === undefined ? undefined : _mapRow(found.documents, found.document_contents);
  };

  /**
   * The document as it is once the row is locked. The text comes in a second query: in the same one,
   * a wait for the lock would pair the new row with the text of the snapshot from before the wait.
   */
  const lockOne = async (
    tx: Pick<NodePgDatabase, 'select'>,
    workspaceId: string,
    id: string,
  ): Promise<LockedDocument | undefined> => {
    const [row] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId), LIVE))
      .for('update')
      .limit(1);
    if (row === undefined) return undefined;
    const [text] = await tx
      .select()
      .from(contents)
      .where(
        and(eq(contents.workspace_id, workspaceId), eq(contents.document_id, id), eq(contents.version, row.version)),
      )
      .limit(1);
    return { document: _mapRow(row, text), textInMetadata: 'raw_content' in (row.metadata as object) };
  };

  const refuseSameTextInProgress = async (tx: Pick<NodePgDatabase, 'execute'>, id: string): Promise<void> => {
    // The claims of a text take turns, so of two at once the second one sees the first as `processing`.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(
               jsonb_build_array('looprag:same-text', collection_id, coalesce(text_sha256, sha256_hash))::text, 0))
        FROM documents WHERE id = ${id} AND sha256_hash <> ''`);
    const { rows } = await tx.execute<{ waits: boolean }>(sql`
      SELECT coalesce(bool_or(o.status = 'processing') AND NOT bool_or(o.status = 'ready'), false) AS waits
        FROM documents d JOIN documents o ON ${sql.raw(HAS_SAME_TEXT_SQL)} WHERE d.id = ${id}`);
    if (rows[0]?.waits === true) throw new SameTextInProgressError(id);
  };

  const applyUpdate = async (
    tx: Pick<NodePgDatabase, 'select' | 'update' | 'insert' | 'delete'>,
    { document: existing, textInMetadata }: LockedDocument,
    input: UpdateDocumentInput,
  ): Promise<Document | undefined> => {
    const metadata = nextMetadata(existing.metadata, input);
    const [updated] = await tx
      .update(documents)
      .set({
        name: input.name ?? existing.name,
        status: input.status ?? existing.status,
        failure: nextFailure(existing, input),
        source_uri: input.source_uri === undefined ? existing.source_uri : input.source_uri,
        metadata: storedMetadata(metadata),
        ingest_job_id: jobIdOf(metadata),
        version: input.bump_version === true ? existing.version + 1 : existing.version,
        ...(input.sha256_hash === undefined ? {} : { sha256_hash: input.sha256_hash, text_sha256: null }),
        ...(input.owner_id === undefined ? {} : { owner_id: input.owner_id }),
        ...(input.size_bytes === undefined ? {} : { size_bytes: input.size_bytes }),
        ...nextVerification(existing.verification, input.verification, input.reason === undefined && changesText(existing, metadata)),
        updated_at: changesDocument(input) ? new Date() : sql`${documents.updated_at}`,
      })
      .where(and(eq(documents.id, existing.id), eq(documents.workspace_id, existing.workspace_id)))
      .returning();
    if (updated === undefined) return undefined;
    // Only these two can change the text. A change of status leaves it where it is, unless an older
    // release left it in `metadata`, which no longer has it.
    if (input.metadata !== undefined || input.bump_version === true || textInMetadata) {
      await writeText(tx, updated, metadata, {
        previous: existing,
        author: input.author,
        separate_version: input.separate_version,
        reason: input.reason,
        original_id: input.original_id,
      });
    }
    return _mapRow(updated, textOf(metadata));
  };

  return {
    async create(workspaceId, input, enqueue) {
      // F-db-7 absorbed: 9 fields explicitly supplied; 6 fields fall to
      // DB defaults intentionally (minimal-slice Document shape does not
      // surface them):
      //   - current_step: NULL (nullable; T3.3 checkpoints carry per-stage
      //     progress, current_step is a denormalised cache to be wired by
      //     the r4-api-worker-pipeline-wiring backlog slice).
      //   - external_id: NULL (nullable; caller-supplied idempotency-axis
      //     parallel to idempotency_key; partial unique idx allows null).
      //   - size_bytes: issue #117 — persisted from input when the ingest
      //     handler supplies the UTF-8 byte length of the content (so the M7
      //     scale endpoint reports a non-zero corpus size); NULL otherwise.
      //   - page_count / chunk_count: NULL (nullable; written by the real
      //     pipeline.ingest stages, not the placeholder).
      //   - errors: ARRAY[]::text[] (DB default; worker writes parsing /
      //     embedding errors as a text[] when r4-api-worker-pipeline-wiring
      //     ships; today no caller writes to it).
      // When the wiring slice lands and any of these become hot-path,
      // surface them via CreateDocumentInput at that point.
      // Checked before the INSERT: a unique violation is raised ahead of the foreign key, and
      // it would tell the caller that another workspace already holds this text (#341).
      // The lock keeps the collection out of the trash until the document is in it, so that they go together.
      const id = `${ID_PREFIX}${createId()}`;
      return inTransaction(workspaceId, async (tx, transactionSql) => {
        const owned = await tx
          .select({ id: collections.id })
          .from(collections)
          .where(
            and(
              eq(collections.id, input.collection_id),
              eq(collections.workspace_id, workspaceId),
              isNull(collections.deleted_at),
            ),
          )
          .for('share')
          .limit(1);
        if (owned.length === 0) throw new CollectionNotFoundError(input.collection_id);
        if (isKnownByText(input)) {
          // Two requests with the same file take turns here, and the second one finds the document of the first.
          await transactionSql.executeSql('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            JSON.stringify(['looprag:same-file', input.collection_id, input.sha256_hash, input.name]),
          ]);
          const [stored] = await tx.select({ id: documents.id }).from(documents).where(and(LIVE, sameFile(workspaceId, input))).limit(1);
          if (stored !== undefined) throw new SameFileError(stored.id);
        }
        const jobId = (await enqueue?.(id, transactionSql)) ?? null;
        const metadata = { ...input.metadata, ...(jobId === null ? {} : { job_id: jobId }) };
        const [row] = await tx
          .insert(documents)
          .values({
            id,
            // r4-api-workspace-isolation: stamp the owning workspace from the
            // Principal — never from the request body.
            workspace_id: workspaceId,
            collection_id: input.collection_id,
            status: 'pending',
            name: input.name,
            source_type: input.source_type,
            source_uri: input.source_uri ?? null,
            sha256_hash: input.sha256_hash,
            text_sha256: input.text_sha256 ?? null,
            idempotency_key: input.idempotency_key ?? null,
            // M11 ingest-robustness: external_id is no longer dropped at this
            // boundary — it is the caller's stable document identity that drives
            // the re-ingest path. `version` falls to the DB default (1).
            external_id: input.external_id ?? null,
            // Issue #117: persist the corpus byte length so M7 scale reports it.
            size_bytes: input.size_bytes ?? null,
            metadata: storedMetadata(metadata),
            ingest_job_id: jobIdOf(metadata),
            source_connection_id: input.restricted?.connection_id ?? null,
          })
          .returning();
        if (row === undefined) {
          throw new Error('PostgresDocumentsRepository.create: INSERT returned no row');
        }
        if (input.restricted !== undefined) {
          const { connection_id, external_id, readers, unknown } = input.restricted;
          await tx.insert(documentReaders).values({
            document_id: id, workspace_id: workspaceId, connection_id, external_id, readers: [...readers], unknown: unknown ?? null,
          });
        }
        await writeText(tx, row, metadata, { author: input.author, original_id: input.original_id });
        return _mapRow(row, textOf(metadata));
      });
    },

    async get(workspaceId: string, id: string): Promise<Document | undefined> {
      return findOne(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)));
    },

    async hasLiveJob(workspaceId, id) {
      const { rowCount } = await pool.query(
        `SELECT 1 FROM documents d WHERE d.workspace_id = $1 AND d.id = $2 AND ${HAS_LIVE_JOB_SQL}`,
        [workspaceId, id],
      );
      return (rowCount ?? 0) > 0;
    },

    async list(workspaceId: string, opts?: ListDocumentsOptions): Promise<Document[]> {
      const where =
        opts?.collection_id === undefined
          ? eq(documents.workspace_id, workspaceId)
          : and(
              eq(documents.workspace_id, workspaceId),
              eq(documents.collection_id, opts.collection_id),
            );
      const rows = await db
        .select()
        .from(documents)
        .leftJoin(contents, CURRENT_TEXT)
        .where(and(LIVE, where))
        .orderBy(asc(documents.created_at));
      return rows.map((row) => _mapRow(row.documents, row.document_contents));
    },

    async listPage(workspaceId, opts) {
      // In microseconds: a cursor cut to the milliseconds of a Date would skip or repeat rows.
      const createdAt = sql<string>`to_char(${documents.created_at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
      const conditions = filtersOf(workspaceId, opts);
      if (opts.source_type !== undefined) conditions.push(eq(documents.source_type, opts.source_type));
      if (opts.name !== undefined) conditions.push(eq(documents.name, opts.name));
      if (opts.after !== undefined) {
        conditions.push(
          sql`(${documents.created_at}, ${documents.id}) > (${opts.after.created_at}::timestamptz, ${opts.after.id})`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(documents),
          metadata: sql<unknown>`${documents.metadata} - ${sql.raw(TEXT_KEYS_SQL)}`,
          created_at_text: createdAt,
        })
        .from(documents)
        .where(and(...conditions))
        .orderBy(asc(documents.created_at), asc(documents.id))
        .limit(opts.limit + 1)
        .offset(opts.after === undefined ? (opts.offset ?? 0) : 0);
      return toDocumentPage(
        rows.map(({ created_at_text, ...row }) => ({ document: _mapRow(row), created_at: created_at_text })),
        opts.limit,
      );
    },

    async count(workspaceId, filters = {}) {
      const [row] = await db
        .select({ n: count() })
        .from(documents)
        .where(and(...filtersOf(workspaceId, filters)));
      return row?.n ?? 0;
    },

    async update(
      workspaceId: string,
      id: string,
      input: UpdateDocumentInput,
    ): Promise<Document | undefined> {
      // SELECT FOR UPDATE serializes concurrent PATCHes on the same row;
      // mirrors collections-store-pg pattern. Status transitions validated
      // via assertTransition before the UPDATE fires.
      return db.transaction(async (tx) => {
        const locked = await lockOne(tx, workspaceId, id);
        if (locked === undefined) return undefined;

        if (input.status !== undefined) {
          assertTransition(locked.document.status, input.status, 'PostgresDocumentsRepository.update');
        }
        if (input.unless_same_text_in_progress === true) await refuseSameTextInProgress(tx, id);

        return applyUpdate(tx, locked, input);
      });
    },

    async updateIfUnchanged(
      workspaceId: string,
      id: string,
      input: UpdateDocumentInput,
      expected: ExpectedDocumentState,
      enqueue?: EnqueueAfterUpdate,
    ): Promise<UpdateIfUnchangedOutcome> {
      // Optimistic compare-and-set (issue #71): the SAME SELECT FOR UPDATE that
      // serializes `update` also serializes two racing re-ingests here — the
      // second caller blocks until the first commits, then observes the mutated
      // state and returns `conflict` instead of clobbering. The write
      // never spans the multi-second URL fetch: the caller fetches FIRST, then
      // calls this with the state it observed pre-fetch.
      const write = async (
        tx: Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete'>,
        transactionSql?: TransactionSql,
      ): Promise<UpdateIfUnchangedOutcome> => {
        const locked = await lockOne(tx, workspaceId, id);
        if (locked === undefined) return { outcome: 'not_found' };
        if (!isExpectedState(locked.document, expected)) return { outcome: 'conflict' };

        if (input.status !== undefined) {
          assertTransition(locked.document.status, input.status, 'PostgresDocumentsRepository.updateIfUnchanged');
        }

        const updated = await applyUpdate(tx, locked, input);
        if (updated !== undefined) await enqueue?.(transactionSql);
        return updated === undefined ? { outcome: 'conflict' } : { outcome: 'updated', document: updated };
      };
      // Only a new text can store more. The changes of status are many, and are not checked.
      return input.bump_version === true || enqueue !== undefined
        ? inTransaction(workspaceId, write)
        : db.transaction((tx) => write(tx));
    },

    async delete(workspaceId: string, id: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning({ collection_id: documents.collection_id });
        if (deleted === undefined) return false;
        await bumpCacheEpoch(tx, workspaceId, deleted.collection_id);
        return true;
      });
    },

    async deleteAtomic(
      workspaceId: string,
      id: string,
      transitionToDeleting: boolean,
    ): Promise<boolean> {
      // F-db-2 fix: SELECT FOR UPDATE + (optional UPDATE status='deleting')
      // + DELETE in ONE transaction. Concurrent DELETEs on the same row
      // serialise on the row lock; the worker's per-stage status check
      // observes status='deleting' before the row vanishes (cascade FK
      // cleans up checkpoints atomically).
      return db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: documents.id, status: documents.status })
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .for('update')
          .limit(1);
        if (existing[0] === undefined) return false;
        if (transitionToDeleting) {
          await tx
            .update(documents)
            .set({ status: 'deleting', updated_at: new Date() })
            .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)));
        }
        const deleted = await tx
          .delete(documents)
          .where(and(eq(documents.id, id), eq(documents.workspace_id, workspaceId)))
          .returning({ id: documents.id });
        return deleted.length > 0;
      });
    },

    async checkSameFile(workspaceId, file) {
      return file.sha256_hash === '' ? undefined : findOne(sameFile(workspaceId, file));
    },

    async checkIdempotencyKey(
      workspaceId: string,
      collection_id: string,
      idempotency_key: string,
    ): Promise<Document | undefined> {
      // F-dom-6 fix: mirror checkSameFile for the second dedupe
      // axis. Partial unique idx documents_collection_idempotency_unique
      // is `WHERE idempotency_key IS NOT NULL`, so empty string is NOT
      // a sentinel here — caller passes empty string only when key is
      // structurally invalid (cheap fail-fast).
      if (idempotency_key === '') return undefined;
      return findOne(
        and(
          eq(documents.workspace_id, workspaceId),
          eq(documents.collection_id, collection_id),
          eq(documents.idempotency_key, idempotency_key),
        ),
      );
    },

    async checkExternalId(
      workspaceId: string,
      collection_id: string,
      external_id: string,
    ): Promise<Document | undefined> {
      // M11 ingest-robustness (ADR D2): scoped by (workspace_id, collection_id)
      // per the partial unique idx documents_collection_external_id_unique
      // WHERE external_id IS NOT NULL. Empty string is a structural fail-fast
      // sentinel (never a real external_id), so it MUST NOT match.
      if (external_id === '') return undefined;
      return findOne(
        and(
          eq(documents.workspace_id, workspaceId),
          eq(documents.collection_id, collection_id),
          eq(documents.external_id, external_id),
        ),
      );
    },

    async describe(workspaceId, collectionId, externalId, { set, remove }): Promise<void> {
      // One statement, because a sync asks this for each item that did not change. An answer with a filter
      // can depend on these fields, so the cached ones go when a field changes.
      await pool.query(
        `WITH changed AS (
           UPDATE documents SET metadata = (metadata - $4::text[]) || $5::jsonb
            WHERE workspace_id = $1 AND collection_id = $2 AND external_id = $3
              AND metadata IS DISTINCT FROM (metadata - $4::text[]) || $5::jsonb
           RETURNING collection_id
         )
         UPDATE collections SET cache_epoch = cache_epoch + 1
          WHERE workspace_id = $1 AND id IN (SELECT collection_id FROM changed)`,
        [workspaceId, collectionId, externalId, [...remove], JSON.stringify(set)],
      );
    },

    async updateWithVersionBump(
      workspaceId: string,
      id: string,
      input: CreateDocumentInput,
    ): Promise<Document | undefined> {
      // M11 ingest-robustness (ADR D2): update-in-place on an external_id
      // re-ingest with changed content. SELECT FOR UPDATE serialises concurrent
      // re-ingests on the same row (mirrors `update`); the counter is bumped
      // via `version + 1` so a lost update cannot skip a revision. Status resets
      // to 'pending' so the worker re-processes the new content.
      return inTransaction(workspaceId, async (tx) => {
        const existing = (await lockOne(tx, workspaceId, id))?.document;
        if (existing === undefined) return undefined;
        const metadata = input.metadata ?? existing.metadata;

        const [updated] = await tx
          .update(documents)
          .set({
            name: input.name,
            source_type: input.source_type,
            source_uri: input.source_uri ?? null,
            sha256_hash: input.sha256_hash,
            text_sha256: input.text_sha256 ?? null,
            // Issue #117: a re-ingest with new content updates the corpus byte length.
            size_bytes: input.size_bytes ?? null,
            metadata: storedMetadata(metadata),
            ingest_job_id: jobIdOf(metadata),
            status: 'pending',
            ...nextVerification(existing.verification, undefined, changesText(existing, metadata)),
            version: sql`${documents.version} + 1`,
            updated_at: new Date(),
          })
          .where(
            and(
              eq(documents.id, id),
              eq(documents.workspace_id, workspaceId),
              sql`${documents.source_connection_id} IS NOT DISTINCT FROM ${input.restricted?.connection_id ?? null}`,
            ),
          )
          .returning();
        if (updated === undefined) {
          // Its text would go to the readers of the other one (#380).
          throw new Error(`document ${id} has the external_id of an item, but it is not of the same connection`);
        }
        await writeText(tx, updated, metadata, { previous: existing, author: input.author, original_id: input.original_id });
        return _mapRow(updated, textOf(metadata));
      });
    },
  };
}
