import type { ConnectionFailure, ConnectionItemFailure } from 'looprag-contract/connector';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  customType,
  foreignKey,
  halfvec,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { toSql as pgvectorToSql } from 'pgvector';

/**
 * pgvector custom type. 1536-dim matches stub embedder + openai
 * text-embedding-3-small. Cross-dimension support deferred (future plan).
 *
 * R1.4 T0.6: encoder delegated to the maintained `pgvector` npm package
 * (Blueprint Q8 ADOPT verdict; replaces the inline `[v.join(',')]` literal).
 * Format compat with the prior literal verified by EC-8 smoke test.
 * The package ships untyped (`any`) — we narrow at the boundary.
 */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(1536)';
  },
  toDriver(value: number[]) {
    return pgvectorToSql(value) as string;
  },
  fromDriver(raw: string) {
    return JSON.parse(raw) as number[];
  },
});

/**
 * r4-api-workspace-isolation — the tenant boundary. Every /v1 object belongs to
 * a workspace; a request's workspace is resolved from its API key. See
 * knowledge-base/discoveries/blueprints/workspace-isolation-pattern.md.
 */
export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * r4-api-workspace-members (Slice 2) — a human member. Created/managed via the
 * member-management API; no login yet (the API key is the actor). `email` is the
 * stable human identifier.
 */
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name'),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * r4-api-workspace-members — M:N membership of users in workspaces with a role
 * (`owner` > `admin` > `member`). owner/admin may manage keys + members; member
 * may use the RAG endpoints. Composite PK (workspace_id, user_id) — a user has
 * exactly one role per workspace.
 */
export const workspace_users = pgTable(
  'workspace_users',
  {
    workspace_id: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    user_id: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspace_id, table.user_id] }),
    roleCheck: check(
      'workspace_users_role_check',
      sql`${table.role} IN ('owner', 'admin', 'member')`,
    ),
  }),
);

/**
 * r4-api-workspace-isolation — API key → workspace resolution. Stores ONLY the
 * SHA-256 hash of the key (never the raw value); the raw key is shown once at
 * creation. `revoked_at` soft-revokes; `last_used_at` is updated async.
 */
export const api_keys = pgTable('api_keys', {
  id: text('id').primaryKey(),
  workspace_id: text('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  // r4-api-workspace-members — the member this key acts as; its role is resolved
  // via workspace_users. Nullable for legacy keys minted before members existed
  // (backfilled to the default-owner in migration 0004).
  user_id: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  key_hash: text('key_hash').notNull().unique(),
  name: text('name').notNull(),
  // M10 edge-scopes-foundation — per-key `rag:` scope grant (data verbs +
  // admin). Nullable + non-destructive: existing keys stay NULL and resolve to
  // RAG_DATA_SCOPES at read time (no backfill SQL). A future M12 mint writes an
  // explicit array here; the verifier honors it verbatim (no-widen).
  scopes: jsonb('scopes').$type<string[]>(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  revoked_at: timestamp('revoked_at', { withTimezone: true }),
  last_used_at: timestamp('last_used_at', { withTimezone: true }),
});

export const collections = pgTable(
  'collections',
  {
    id: text('id').primaryKey(),
    // r4-api-workspace-isolation — tenancy anchor (cascade root). Default
    // 'default' keeps the migration non-destructive: existing rows backfill to
    // the default workspace, new inserts always pass it explicitly from the
    // Principal.
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    is_default: boolean('is_default').notNull().default(false),
    context_aware: boolean('context_aware').notNull().default(false),
    metadata_schema: jsonb('metadata_schema'),
    pages_hosted_limit_monthly: integer('pages_hosted_limit_monthly'),
    pages_processed_limit_monthly: integer('pages_processed_limit_monthly'),
    pages_hosted_limit_max: integer('pages_hosted_limit_max'),
    pages_processed_limit_max: integer('pages_processed_limit_max'),
    limit_exceeded_at: timestamp('limit_exceeded_at', { withTimezone: true }),
    /**
     * M9 caching layer — monotonic cache invalidation epoch. Included in the
     * answer/retrieval cache key; bumped on every corpus mutation (document
     * ingest/delete/re-ingest, collection update/delete) so a changed corpus
     * never serves a stale cached answer. Default 0 keeps the migration
     * non-destructive (existing rows start at epoch 0).
     */
    cache_epoch: integer('cache_epoch').notNull().default(0),
    /** In the trash since then, with its documents (#345). */
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    /** Target of the composite foreign keys that keep a child row in its collection's workspace. */
    workspaceIdUnique: unique('collections_workspace_id_id_unique').on(table.workspace_id, table.id),
    /**
     * EC-8: at most one default collection PER WORKSPACE. Partial unique index.
     *
     * The workspace column is load-bearing and was missing until migration 0028.
     * Without it the predicate admits a single row in the whole table, so the
     * first tenant to mark a default collection locked every other tenant out of
     * having one — measured, `Key (is_default)=(t) already exists`. The sibling
     * index below already carried the column, with the comment explaining why;
     * the workspace-isolation pass fixed the NAME index and walked past this one.
     */
    oneDefault: uniqueIndex('collections_one_default')
      .on(table.workspace_id, table.is_default)
      .where(sql`is_default = true AND deleted_at IS NULL`),
    /**
     * r4-api-workspace-isolation — name is unique PER WORKSPACE, not globally,
     * so two workspaces can each have a collection named the same. A collection in the trash
     * leaves its name free.
     */
    workspaceName: uniqueIndex('collections_workspace_name')
      .on(table.workspace_id, table.name)
      .where(sql`deleted_at IS NULL`),
  }),
);

export const documents = pgTable(
  'documents',
  {
    id: text('id').primaryKey(),
    // r4-api-workspace-isolation — denormalized from the parent collection so
    // document queries can filter by workspace without a join (R2R owner_id
    // pattern). Default 'default' keeps the migration non-destructive.
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    /** Until when the worker that indexes the document is known to be alive (#347). It keeps moving it. */
    ingest_lease_until: timestamp('ingest_lease_until', { withTimezone: true }),
    current_step: text('current_step'),
    name: text('name').notNull(),
    external_id: text('external_id'),
    source_type: text('source_type').notNull(),
    source_uri: text('source_uri'),
    size_bytes: bigint('size_bytes', { mode: 'number' }),
    page_count: numeric('page_count'),
    chunk_count: integer('chunk_count'),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    errors: text('errors').array().notNull().default(sql`ARRAY[]::text[]`),
    /** Why the document failed, as `DocumentFailure`. Null in any other status (#350). */
    failure: jsonb('failure'),
    /**
     * R4.1.3 T1.2: SHA256 content-hash for idempotency dedupe per ADR D4.
     * Partial unique on (collection_id, sha256_hash) enables EC-2 race recovery
     * in T4.2 handler (try/catch on 23505 -> re-query -> X-Idempotent: cached).
     *
     * SENTINEL DEFAULT `''` exists for backward compatibility with R1.5 ingest
     * path (`packages/rag/src/pipeline/ingest.ts:107`) which INSERTs documents
     * without supplying sha256_hash. Partial unique idx filter `WHERE
     * sha256_hash != ''` excludes the sentinel from dedupe so multiple R1.5
     * pre-T2.1 inserts in the same collection do NOT collide. T4.2 handler
     * always supplies a real hex digest, so EC-2 race recovery works for the
     * async ingest path. Real-hash backfill of legacy rows deferred to
     * `r4-api-sha256-backfill` backlog slice (paired with R1.5 ingest update).
     */
    sha256_hash: text('sha256_hash').notNull().default(''),
    /**
     * R4.1.3 T1.2: Caller-provided Idempotency-Key header per ADR D4.
     * Partial unique idx mirrors external_id pattern (line 91) — allows
     * NULL when caller does not provide the header.
     */
    idempotency_key: text('idempotency_key'),
    /**
     * M11 ingest-robustness (ADR D1): monotonic revision counter. Starts at 1;
     * incremented in place on an `external_id`-driven re-ingest whose content
     * hash differs (see `updateWithVersionBump`). A counter (not r2r's string
     * label, not an immutable version chain — YAGNI) answers "which revision"
     * and orders naturally. Additive `DEFAULT 1` → existing rows backfill to 1,
     * metadata-only on PG ≥ 11 (non-volatile default, no table rewrite).
     */
    version: integer('version').notNull().default(1),
    /** The ingest job that owns the row. Null after a new text, until its job is enqueued (#343). */
    ingest_job_id: text('ingest_job_id'),
    /** The person who answers for the document (#373). Named by the caller, and not checked here. */
    owner_id: text('owner_id'),
    /** The connection it goes away with, when only who reads it at the source can find it (#380). */
    source_connection_id: text('source_connection_id').references((): AnyPgColumn => connections.id, { onDelete: 'cascade' }),
    /** Who said that the text is right, when, and until when. All three or none. A new text clears them. */
    verified_by: text('verified_by'),
    verified_at: timestamp('verified_at', { withTimezone: true }),
    verified_until: timestamp('verified_until', { withTimezone: true }),
    /** In the trash since then (#345). Equal to that of its collection when both went together. */
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    verificationIsWhole: check('documents_verification_is_whole', sql`num_nulls(${table.verified_by}, ${table.verified_at}, ${table.verified_until}) IN (0, 3)`),
    /** The key `document_contents` points at, so that a text stays in the workspace of its document. */
    workspaceIdUnique: unique('documents_workspace_id_id_unique').on(table.workspace_id, table.id),
    /**
     * The order of the lists (#348). The one by collection carries the workspace too: with one
     * index for each, the planner combines both and sorts every document of the collection. It
     * starts with the collection so that it also serves the cascade of a deleted collection.
     */
    workspaceCreatedIdx: index('documents_workspace_created').on(table.workspace_id, table.created_at, table.id),
    collectionCreatedIdx: index('documents_collection_created').on(
      table.collection_id,
      table.workspace_id,
      table.created_at,
      table.id,
    ),
    /** What the recovery of stuck documents reads. Few rows are in it at a time. */
    inIngestIdx: index('documents_in_ingest')
      .on(table.updated_at)
      .where(sql`status IN ('pending', 'processing') AND deleted_at IS NULL`),
    sourceConnectionIdx: index('documents_source_connection')
      .on(table.source_connection_id)
      .where(sql`source_connection_id IS NOT NULL`),
    trashIdx: index('documents_trash')
      .on(table.workspace_id, table.deleted_at, table.id)
      .where(sql`deleted_at IS NOT NULL`),
    /** D11/EC-4: url source_type requires non-null source_uri. */
    urlRequiresUri: check(
      'documents_url_requires_uri',
      sql`(${table.source_type} = 'url' AND ${table.source_uri} IS NOT NULL) OR ${table.source_type} <> 'url'`,
    ),
    /** Partial unique index for external_id within collection. */
    externalIdUnique: uniqueIndex('documents_collection_external_id_unique')
      .on(table.collection_id, table.external_id)
      .where(sql`external_id IS NOT NULL`),
    /**
     * R4.1.3 T1.2: SHA256 content-hash idempotency idx per ADR D4.
     * Name is LOAD-BEARING — referenced verbatim in T4.2 EC-2 race-recovery
     * handler (plan line 636: isUniqueViolation(err, 'documents_collection_sha256_unique')).
     * Partial filter `WHERE sha256_hash != ''` excludes the sentinel default
     * so R1.5 legacy ingest path does not collide; T4.2 always supplies real
     * hex digest so EC-2 race recovery semantics are preserved.
     * Wiki pages are left out: a page is identified by its id, and two pages may
     * start from the same template (#339).
     */
    sha256Unique: uniqueIndex('documents_collection_sha256_unique')
      .on(table.collection_id, table.sha256_hash)
      .where(sql`sha256_hash != '' AND source_type <> 'wiki'`),
    /** R4.1.3 T1.2: Idempotency-Key partial unique idx per ADR D4 (mirror external_id pattern). */
    idempotencyKeyUnique: uniqueIndex('documents_collection_idempotency_unique')
      .on(table.collection_id, table.idempotency_key)
      .where(sql`idempotency_key IS NOT NULL`),
    /**
     * The collection must belong to the workspace of the document. The key on
     * `collection_id` alone accepts a collection of any tenant, because foreign
     * key checks do not go through row level security (#341).
     */
    workspaceCollectionFk: foreignKey({
      name: 'documents_workspace_collection_fk',
      columns: [table.workspace_id, table.collection_id],
      foreignColumns: [collections.workspace_id, collections.id],
    }).onDelete('cascade'),
  }),
);

/**
 * The text of a document, one row per version, apart from the fields of the document (#343). A list
 * or a change of status does not read or rewrite it.
 *
 * The migration partitions the table by hash of the workspace, which this schema cannot express.
 */
export const document_contents = pgTable(
  'document_contents',
  {
    workspace_id: text('workspace_id').notNull(),
    document_id: text('document_id').notNull(),
    /** The `documents.version` this text belongs to. */
    version: integer('version').notNull(),
    content: text('content').notNull(),
    /** The JSON of the passages a file loader produced, when the text alone would lose their type. */
    loaded_chunks: text('loaded_chunks'),
    /**
     * The rest of a version of a wiki page (#344): its name, its frontmatter and who wrote it. Null
     * in the versions from before they were recorded.
     */
    name: text('name'),
    okf: jsonb('okf'),
    author_kind: text('author_kind'),
    author_id: text('author_id'),
    /** Why the server wrote this version (`VersionReason`). Null when a person or a program did. */
    reason: jsonb('reason'),
    /** When the run of close saves that wrote this version began. Null when no save may absorb it. */
    editing_since: timestamp('editing_since', { withTimezone: true }),
    /**
     * The links of a wiki page as it writes them (`WikiLink[]`), so that the map does not read the
     * text. Where each one leads depends on the other pages and is worked out on each read. Null in
     * the texts from before they were stored.
     */
    links: jsonb('links'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspace_id, table.document_id, table.version] }),
    documentFk: foreignKey({
      name: 'document_contents_document_fk',
      columns: [table.workspace_id, table.document_id],
      foreignColumns: [documents.workspace_id, documents.id],
    }).onDelete('cascade'),
    authorComplete: check(
      'document_contents_author',
      // Without the name of the table: PostgreSQL refuses it in a check of a partitioned one.
      sql`(author_kind IS NULL AND author_id IS NULL) OR (author_kind IN ('user', 'api_key', 'agent') AND author_id IS NOT NULL)`,
    ),
  }),
);

/**
 * The files as they were uploaded (#423). The bytes are in the storage, under the workspace and the
 * id. The document may be gone, or not be there yet: the row then tells the worker what to remove.
 */
export const original_files = pgTable(
  'original_files',
  {
    workspace_id: text('workspace_id').notNull(),
    id: text('id').notNull(),
    document_id: text('document_id'),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size_bytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** When a document took it. Null while the upload runs. */
    attached_at: timestamp('attached_at', { withTimezone: true }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspace_id, table.id] }),
    documentUnique: uniqueIndex('original_files_document').on(table.workspace_id, table.document_id),
    leftOverIdx: index('original_files_left_over').on(table.created_at).where(sql`document_id IS NULL`),
    /** The migration sets only `document_id` to null, which this schema cannot express. */
    documentFk: foreignKey({
      name: 'original_files_document_fk',
      columns: [table.workspace_id, table.document_id],
      foreignColumns: [documents.workspace_id, documents.id],
    }).onDelete('set null'),
  }),
);

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/**
 * The bytes of the files that wait for the worker to read them, when no storage is set (#540). They go
 * with the row of the file, once the text is stored.
 */
export const waiting_file_contents = pgTable(
  'waiting_file_contents',
  {
    workspace_id: text('workspace_id').notNull(),
    id: text('id').notNull(),
    bytes: bytea('bytes').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspace_id, table.id] }),
    fileFk: foreignKey({
      name: 'waiting_file_contents_file_fk',
      columns: [table.workspace_id, table.id],
      foreignColumns: [original_files.workspace_id, original_files.id],
    }).onDelete('cascade'),
  }),
);

/**
 * What each workspace stores, and its limits (#424). Triggers of the migration keep `documents` and
 * `stored_bytes` in step with every write, whoever makes it. A null limit stands for the one of the
 * service. As in `rate_limit_counts`, no foreign key: limits can be set before the workspace exists.
 */
export const workspace_usage = pgTable('workspace_usage', {
  workspace_id: text('workspace_id').primaryKey(),
  /** Outside the trash. */
  documents: bigint('documents', { mode: 'number' }).notNull().default(0),
  /** The texts, with every version of the pages, and the uploaded files. The trash counts. */
  stored_bytes: bigint('stored_bytes', { mode: 'number' }).notNull().default(0),
  max_documents: bigint('max_documents', { mode: 'number' }),
  max_stored_bytes: bigint('max_stored_bytes', { mode: 'number' }),
  max_questions_per_month: bigint('max_questions_per_month', { mode: 'number' }),
});

/** How many questions each workspace asked in each month, in UTC (#424). */
export const workspace_questions = pgTable(
  'workspace_questions',
  {
    workspace_id: text('workspace_id').notNull(),
    month: date('month').notNull(),
    questions: bigint('questions', { mode: 'number' }).notNull(),
  },
  (table) => ({ pk: primaryKey({ columns: [table.workspace_id, table.month] }) }),
);

/**
 * R4.1.3 T1.2: Per-stage Postgres checkpoint persistence per ADR D6 partial-
 * failure recovery. Worker writes one row per (doc_id, stage_name) AFTER the
 * stage completes; POST /retry reads checkpoints + skips completed stages
 * (avoids re-paying embedding cost). Unique (doc_id, stage_name) prevents
 * duplicate checkpoint writes on re-enqueued retry jobs.
 */
export const document_checkpoints = pgTable(
  'document_checkpoints',
  {
    doc_id: text('doc_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    // issue #60 — store-layer workspace backstop (invariant #2 defense-in-depth).
    // Denormalized from the parent document so a checkpoint read filters by
    // workspace without a join. Default 'default' keeps the migration
    // non-destructive; backfilled from documents.workspace_id in 0012.
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    stage_name: text('stage_name').notNull(),
    output_ref: text('output_ref'),
    completed_at: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    docStageUnique: uniqueIndex('document_checkpoints_doc_stage').on(
      table.doc_id,
      table.stage_name,
    ),
    workspaceIdx: index('document_checkpoints_workspace_id').on(table.workspace_id),
  }),
);

/**
 * R4.1.3 T1.2: Per-collection async-ingest quota table per ADR D6.
 * SEPARATE axis from `collections.pages_*_limit_*` (page-budget) — this is
 * doc-count + storage + embed-spend budget for the async ingest pipeline.
 * Enforced at create-time in T4.2 handler (cheap fail-fast BEFORE SHA256 compute).
 */
export const collection_quotas = pgTable('collection_quotas', {
  collection_id: text('collection_id')
    .primaryKey()
    .references(() => collections.id, { onDelete: 'cascade' }),
  monthly_doc_count_limit: integer('monthly_doc_count_limit'),
  monthly_storage_gb_limit: integer('monthly_storage_gb_limit'),
  monthly_embed_usd_limit: numeric('monthly_embed_usd_limit'),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const chunks = pgTable(
  'chunks',
  {
    id: text('id').primaryKey(),
    document_id: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    // issue #60 — store-layer workspace backstop (see document_checkpoints).
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    index: integer('index').notNull(),
    text: text('text').notNull(),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    token_count: integer('token_count'),
    page_number: integer('page_number'),
    section_title: text('section_title'),
    // ROADMAP-v2 M0 (ADR D1) — per-chunk modality discriminator
    // (`text|image|audio|video|table`). Typed column, not a metadata key, so a
    // user's metadata cannot shadow the system-set value (the `chunk_content_type`
    // reserved-key hazard). Additive NOT NULL DEFAULT 'text' → no table rewrite on
    // PG ≥ 11, existing rows resolve to 'text'. The authority for the response
    // `content_type` field; `extractContentType(metadata)` remains a legacy fallback.
    content_type: text('content_type').notNull().default('text'),
    // ROADMAP-v2 M2 (#81) — per-chunk media track for video chunks (`audio|visual`).
    // NULLABLE (unlike content_type): only video-derived chunks carry a track; every
    // other modality (text/image/table/audio-file) is NULL. Typed column (not a metadata
    // key) so it is filterable as a promoted column, mirroring content_type. The track-aware
    // chunker guarantees a stored chunk spans exactly one track.
    media_track: text('media_track'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perDocIndex: uniqueIndex('chunks_document_id_index').on(table.document_id, table.index),
    /** Also the key `passage_vectors` points at, so that a vector stays in the workspace of its passage. */
    workspaceAndId: unique('chunks_workspace_id_id_unique').on(table.workspace_id, table.id),
  }),
);

/** Empty since 0.0.0-rc.104. The release before it writes here, and a trigger copies that to `passage_vectors`. */
export const embeddings = pgTable(
  'embeddings',
  {
    id: text('id').primaryKey(),
    chunk_id: text('chunk_id')
      .notNull()
      .references(() => chunks.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    dimensions: integer('dimensions').notNull(),
    vector: vector('vector').notNull(),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perChunkModel: uniqueIndex('embeddings_chunk_provider_model').on(
      table.chunk_id,
      table.provider,
      table.model,
    ),
  }),
);

/**
 * The vectors the search reads (#217), at half precision and inside the row, so that ranking all the
 * passages of a customer is fast.
 *
 * The migration partitions the table by hash of the workspace, which this schema cannot express.
 */
export const passage_vectors = pgTable(
  'passage_vectors',
  {
    workspace_id: text('workspace_id').notNull(),
    collection_id: text('collection_id').notNull(),
    document_id: text('document_id').notNull(),
    chunk_id: text('chunk_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** In the vector index. Only the passages of large workspaces are; the others are ranked one by one. */
    in_index: boolean('in_index').notNull().default(false),
    vector: halfvec('vector', { dimensions: 1536 }).notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspace_id, table.chunk_id, table.provider, table.model] }),
    chunkFk: foreignKey({
      name: 'passage_vectors_chunk_fk',
      columns: [table.workspace_id, table.chunk_id],
      foreignColumns: [chunks.workspace_id, chunks.id],
    }).onDelete('cascade'),
    scope: index('passage_vectors_scope').on(table.workspace_id, table.collection_id, table.in_index),
    nearest: index('passage_vectors_nearest')
      .using('hnsw', table.vector.op('halfvec_cosine_ops'))
      .where(sql`in_index`),
  }),
);

// Nothing writes or reads the graph tables since #415: the map of links is computed from the
// pages. They stay because an installation may still hold rows of the removed GraphRAG extraction.
export const graph_entities = pgTable(
  'graph_entities',
  {
    id: text('id').primaryKey(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    name: text('name').notNull(),
    normalized_name: text('normalized_name').notNull(),
    type: text('type').notNull().default('entity'),
    embedding: vector('embedding'),
    mention_count: integer('mention_count').notNull().default(1),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perScopeName: uniqueIndex('graph_entities_scope_normalized_name').on(
      table.workspace_id,
      table.collection_id,
      table.normalized_name,
    ),
    workspaceIdx: index('graph_entities_workspace_id').on(table.workspace_id),
  }),
);

export const graph_edges = pgTable(
  'graph_edges',
  {
    id: text('id').primaryKey(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    src_entity_id: text('src_entity_id')
      .notNull()
      .references(() => graph_entities.id, { onDelete: 'cascade' }),
    dst_entity_id: text('dst_entity_id')
      .notNull()
      .references(() => graph_entities.id, { onDelete: 'cascade' }),
    weight: integer('weight').notNull().default(1),
    // ROADMAP-v6.md M2: the LLM-extracted relationship description (empty for the
    // heuristic co-occurrence extractor). Additive/defaulted → zero-downtime.
    description: text('description').notNull().default(''),
    source_chunk_ids: text('source_chunk_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perScopePair: uniqueIndex('graph_edges_scope_pair').on(
      table.workspace_id,
      table.collection_id,
      table.src_entity_id,
      table.dst_entity_id,
    ),
    srcIdx: index('graph_edges_workspace_src').on(table.workspace_id, table.src_entity_id),
  }),
);

// ROADMAP-v5.md M0 (GraphRAG global-sensemaking, plan ADR D1/D5) — pgvector-native
// community store. A purely-structural (no-LLM) Louvain pass clusters the entity
// graph into hierarchical communities; each community carries its member entities
// (via `graph_community_members`) and its intra-community-edge chunk provenance
// (`source_chunk_ids`). `summary` + `embedding` are nullable — M1 fills them with
// the LLM community report + its embedding, so M1 needs no migration. No Neo4j/AGE.
export const graph_communities = pgTable(
  'graph_communities',
  {
    id: text('id').primaryKey(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    // Stable within (workspace, collection, level): "<level>:<louvain community id>".
    community_key: text('community_key').notNull(),
    level: integer('level').notNull(),
    // The community_key of the parent (coarser-level) community, or null at the top level.
    parent_key: text('parent_key'),
    size: integer('size').notNull().default(0),
    source_chunk_ids: text('source_chunk_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    // Populated by M1 (community report + embedding); nullable in M0.
    summary: text('summary'),
    embedding: vector('embedding'),
    // M13 (loop-console) — content-sha FK to the community's full report in
    // graph_community_reports, written alongside summary at report-generation time so the
    // explorer can drill down to full_content + findings without content-matching.
    report_sha: text('report_sha'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perScopeKey: uniqueIndex('graph_communities_scope_key').on(
      table.workspace_id,
      table.collection_id,
      table.level,
      table.community_key,
    ),
    workspaceIdx: index('graph_communities_workspace_id').on(table.workspace_id),
  }),
);

export const graph_community_members = pgTable(
  'graph_community_members',
  {
    community_id: text('community_id')
      .notNull()
      .references(() => graph_communities.id, { onDelete: 'cascade' }),
    entity_id: text('entity_id')
      .notNull()
      .references(() => graph_entities.id, { onDelete: 'cascade' }),
    workspace_id: text('workspace_id').notNull().default('default'),
    collection_id: text('collection_id').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.community_id, table.entity_id] }),
    workspaceEntityIdx: index('graph_community_members_workspace_entity').on(
      table.workspace_id,
      table.entity_id,
    ),
  }),
);

// ROADMAP-v5.md M1 (GraphRAG global-sensemaking, plan ADR D3) — the community-report
// cache. v9-M2 (ADR 0009): this table is PERMANENTLY UNWRITTEN — its writer (the community
// report stage) and its only reader (`strategy:'global'`) are both deleted. It is kept, not
// dropped, because the six graph tables survive the milestone deliberately (ADR 0009
// § Deferred) so a rebuild starts from existing rows. The description below is the historical
// contract, retained for that rebuild; nothing exercises it today. Keyed by a content sha over a community's stable inputs (sorted member entity
// ids + source chunk ids), so an unchanged community reuses its LLM report across ingests
// even though M0's `replaceCommunities` DELETE+INSERTs the community rows each pass. This
// table SURVIVES that wipe (M0 never touches it). `embedding` is the report-text vector
// used by M2's `strategy:'global'`. Workspace-scoped (Model-B). No LLM cost is re-paid on
// a sha hit.
export const graph_community_reports = pgTable(
  'graph_community_reports',
  {
    id: text('id').primaryKey(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    // sha256(sorted member_entity_ids + sorted source_chunk_ids) — the reuse cache key.
    report_sha: text('report_sha').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    full_content: text('full_content').notNull(),
    findings: jsonb('findings').notNull().default(sql`'[]'::jsonb`),
    embedding: vector('embedding'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perScopeSha: uniqueIndex('graph_community_reports_scope_sha').on(
      table.workspace_id,
      table.collection_id,
      table.report_sha,
    ),
    workspaceIdx: index('graph_community_reports_workspace_id').on(table.workspace_id),
  }),
);

// ROADMAP-v6.md M1 (extraction cost control) — the LLM-extraction cache. Keyed by a
// content sha over the chunk text + entity types + model, so an unchanged chunk hits
// the cache and costs ZERO new LLM calls on re-ingest. Stores the parsed extraction
// (entities + edges) + the token count. Mirrors `graph_community_reports` (M1's report
// cache). Only the LLM extractor populates it; the heuristic path never touches it.
export const graph_extraction_cache = pgTable(
  'graph_extraction_cache',
  {
    id: text('id').primaryKey(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    // sha256(text + entity_types + model) — the reuse cache key.
    extraction_sha: text('extraction_sha').notNull(),
    entities: jsonb('entities').notNull().default(sql`'[]'::jsonb`),
    edges: jsonb('edges').notNull().default(sql`'[]'::jsonb`),
    tokens: integer('tokens').notNull().default(0),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perScopeSha: uniqueIndex('graph_extraction_cache_scope_sha').on(
      table.workspace_id,
      table.collection_id,
      table.extraction_sha,
    ),
    workspaceIdx: index('graph_extraction_cache_workspace_id').on(table.workspace_id),
  }),
);

// r4-api-elements (R4.1.7): structural document elements (title/text/code/
// table/figure/caption) with a char_index or bbox location. Sole writer is the
// element-ingest orchestrator at the document-creation boundary; read-only API.
export const elements = pgTable(
  'elements',
  {
    id: text('id').primaryKey(),
    document_id: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    // issue #60 — store-layer workspace backstop (see document_checkpoints).
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    index: integer('index').notNull(),
    kind: text('kind').notNull(),
    text: text('text'),
    location: jsonb('location').notNull(),
    extra: jsonb('extra').notNull().default(sql`'{}'::jsonb`),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perDocIndex: uniqueIndex('elements_document_id_index').on(table.document_id, table.index),
    workspaceIdx: index('elements_workspace_id').on(table.workspace_id),
  }),
);

export const webhook_endpoints = pgTable('webhook_endpoints', {
  id: text('id').primaryKey(),
  // r4-api-workspace-isolation — webhook endpoints are workspace-scoped so a
  // workspace cannot receive events for another workspace's collections.
  workspace_id: text('workspace_id')
    .notNull()
    .default('default')
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  collection_pattern: text('collection_pattern'),
  active: boolean('active').notNull().default(true),
  secret: text('secret').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  /** Every change of a document looks for them (#350). */
  index('webhook_endpoints_active').on(table.workspace_id).where(sql`${table.active}`),
]);

/** A trigger on `documents` writes the events of a document here, in the transaction of the change (#350). */
export const webhook_deliveries = pgTable('webhook_deliveries', {
  id: text('id').primaryKey(),
  endpoint_id: text('endpoint_id')
    .notNull()
    .references(() => webhook_endpoints.id, { onDelete: 'cascade' }),
  event_type: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  attempt_count: integer('attempt_count').notNull().default(0),
  delivered_at: timestamp('delivered_at', { withTimezone: true }),
  failed_at: timestamp('failed_at', { withTimezone: true }),
  next_retry_at: timestamp('next_retry_at', { withTimezone: true }),
  // r6-api-webhook-outbox: stamped after a successful queue.send so the
  // reconciler scan can skip already-enqueued rows. NULL = the original send
  // never landed (the H1 crash window) → an orphan to re-enqueue.
  enqueued_at: timestamp('enqueued_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  // r6-api-webhook-outbox: partial index over the orphan predicate keeps the
  // reconciler's periodic scan cheap (only un-enqueued, undelivered rows).
  index('webhook_deliveries_orphan_scan')
    .on(table.created_at)
    .where(
      sql`${table.delivered_at} IS NULL AND ${table.failed_at} IS NULL AND ${table.enqueued_at} IS NULL`,
    ),
]);

/**
 * How many requests each caller made in its current minute, one row per caller and kind of
 * request, so that every API process counts in the same place (#351). `caller` is a hash: the
 * table holds no credential and no user id. The workspace has no foreign key because the count
 * must not depend on what else exists.
 */
export const rate_limit_counts = pgTable(
  'rate_limit_counts',
  {
    workspace_id: text('workspace_id').notNull(),
    caller: text('caller').notNull(),
    // 'request' | 'model_call'
    kind: text('kind').notNull(),
    window_start: timestamp('window_start', { withTimezone: true }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspace_id, table.caller, table.kind] })],
);

/**
 * query_events — M5 privacy-first RAG query analytics (aggregate, NO raw query
 * text). One row per retrieval/answer request. The privacy invariant is
 * STRUCTURAL: there is deliberately NO column that can hold the user's query or
 * the generated answer — only typed, aggregate-able fields. Workspace-scoped
 * (tenancy cascade root). Token columns populate only for answer ops when the
 * LLM provider returned usage. Live-aggregated by GET /v1/analytics (no rollup
 * table — blueprint rag-analytics ADR D1/D3).
 */
export const query_events = pgTable(
  'query_events',
  {
    id: text('id').primaryKey(),
    occurred_at: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id'),
    // 'retrieval' | 'answer'
    operation: text('operation').notNull(),
    // request knobs (no PII)
    strategy: text('strategy'),
    top_k: integer('top_k'),
    rerank: boolean('rerank'),
    // M10 — retrieval-parity knobs recorded per query event.
    recency_bias: boolean('recency_bias'),
    max_chunks_per_document: integer('max_chunks_per_document'),
    self_check: boolean('self_check'),
    corrective: boolean('corrective'),
    // outcome (no PII)
    result_count: integer('result_count').notNull(),
    empty_retrieval: boolean('empty_retrieval').notNull(),
    latency_ms: integer('latency_ms').notNull(),
    // 'high' | 'medium' | 'low' (answer + self_check only)
    confidence: text('confidence'),
    // token ledger (answer ops with usage only)
    prompt_tokens: integer('prompt_tokens'),
    completion_tokens: integer('completion_tokens'),
    total_tokens: integer('total_tokens'),
    // M9 caching layer — cache observability (privacy-clean booleans/ints).
    cache_hit: boolean('cache_hit'),
    saved_latency_ms: integer('saved_latency_ms'),
    // M3 crag-web-fallback — true when the corpus-miss branch returned web
    // results for this answer (privacy-clean boolean, wiring-triad metric).
    web_fallback_used: boolean('web_fallback_used'),
    // PERMANENTLY UNWRITTEN as of v9-M2 (ADR 0009). These three columns recorded
    // the ROADMAP-v7 M0/M5 query router. That router is gone: T1.2 removed it end
    // to end, and the v9-M2 review round removed its last reader (the `/v1/analytics`
    // router block). No code path writes them, so every row from v9-M2 onward has
    // NULL here — a reader cannot tell "no fallback occurred" from "nothing records
    // fallbacks", which is why the reporting surface was removed rather than left
    // returning a meaningless zero.
    // Retained, not dropped: dropping columns is a destructive migration, and
    // `drizzle push --force` would treat the removal as drift. Historical rows
    // written before v9-M2 remain queryable. Their meaning THEN: `query_router_class`
    // was the class the router auto-selected from (local_fact | global_sensemaking |
    // multi_hop); `query_router_fallback` whether any fallback fired;
    // `query_router_fallback_reason` why.
    query_router_class: text('query_router_class'),
    query_router_fallback: boolean('query_router_fallback'),
    query_router_fallback_reason: text('query_router_fallback_reason'),
  },
  (table) => [index('query_events_ws_time').on(table.workspace_id, table.occurred_at)],
);

/**
 * ingest_events — issue #86: per-tier ingest metering (ROADMAP-v2 M4 DoD
 * "extends M5 analytics"). One row per SUCCESSFULLY-ingested document, emitted at
 * the worker's `ready` completion. Privacy-first + STRUCTURAL like query_events:
 * NO column holds document content — only typed, aggregate-able dimensions so the
 * fast-vs-hi_res cost/latency tradeoff is measurable (north-star input). Live-
 * aggregated by GET /v1/analytics (no rollup table). Workspace-scoped (cascade).
 */
export const ingest_events = pgTable(
  'ingest_events',
  {
    id: text('id').primaryKey(),
    occurred_at: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    workspace_id: text('workspace_id')
      .notNull()
      .default('default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id'),
    // resolved ingest tier: 'fast' | 'hi_res'
    ingest_mode: text('ingest_mode').notNull(),
    // source MIME (low-cardinality dimension; no content)
    mime: text('mime'),
    // outcome dimensions (no PII)
    chunk_count: integer('chunk_count').notNull(),
    latency_ms: integer('latency_ms').notNull(),
  },
  (table) => [index('ingest_events_ws_time').on(table.workspace_id, table.occurred_at)],
);

/** Issue #86: row shape for the per-tier ingest metering table. */
export type IngestEventRow = typeof ingest_events.$inferSelect;

/**
 * M9 caching layer — shared (Postgres-backed) cache entries. The composite PK
 * `(workspace_id, namespace, key)` enforces multi-tenant isolation at the row
 * level (mirrors anythingllm `cache_data.belongsTo`). `value` is the cached
 * payload (JSON-serialized Answer / ScoredChunk[] / embedding vector);
 * `expires_at` drives lazy TTL expiry on read. The Postgres `Cache` impl
 * (`cache-store-pg.ts`) reads/writes this table via raw SQL; this Drizzle
 * definition exists so the table ships in a generated migration.
 */
export const cache_entries = pgTable(
  'cache_entries',
  {
    workspace_id: text('workspace_id').notNull(),
    namespace: text('namespace').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    expires_at: timestamp('expires_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspace_id, table.namespace, table.key] }),
    index('cache_entries_expires').on(table.expires_at),
  ],
);

/**
 * M12 edge-admin-mint — single-use bootstrap flag for the admin key-mint path.
 * One row (id=1, seeded by migration 0011). `LOOPRAG_ADMIN_BOOTSTRAP_TOKEN`
 * authenticates as a synthetic platform-admin ONLY while `consumed=false`; the
 * mint handler flips it (consume-first) so the bootstrap token mints exactly one
 * admin key. Operator reset: `UPDATE admin_bootstrap SET consumed=false WHERE id=1`.
 */
export const admin_bootstrap = pgTable('admin_bootstrap', {
  id: integer('id').primaryKey(),
  consumed: boolean('consumed').notNull().default(false),
  consumed_at: timestamp('consumed_at', { withTimezone: true }),
});

/**
 * M12 connector-foundation: a per-tenant connection to an external data source
 * (Google Drive first). Workspace-scoped exactly like `documents` (invariant
 * `workspace_id == tenant_id`). OAuth credentials are stored ENCRYPTED at rest
 * (AES-256-GCM — `encrypted_credentials` + `credentials_iv` + `credentials_tag`,
 * mirroring the Nango connection model); the plaintext token NEVER lands in a
 * column or a log. `cursor` is the incremental-sync token (Google Drive
 * `startPageToken`), null before the first sync. `status` tracks the connection
 * lifecycle (active / expired / revoked / error / syncing).
 */
export const connections = pgTable('connections', {
  id: text('id').primaryKey(),
  workspace_id: text('workspace_id')
    .notNull()
    .default('default')
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  collection_id: text('collection_id')
    .notNull()
    .references(() => collections.id, { onDelete: 'cascade' }),
  provider_id: text('provider_id').notNull(),
  status: text('status').notNull().default('active'),
  encrypted_credentials: text('encrypted_credentials').notNull(),
  credentials_iv: text('credentials_iv').notNull(),
  credentials_tag: text('credentials_tag').notNull(),
  cursor: text('cursor'),
  sync_interval_minutes: integer('sync_interval_minutes').notNull().default(60),
  next_sync_at: timestamp('next_sync_at', { withTimezone: true }).notNull().defaultNow(),
  /** The end of the last run that went through everything. */
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  /** The start of the last run that listed the whole source. What it did not list was removed there. */
  last_listed_at: timestamp('last_listed_at', { withTimezone: true }),
  /** Why the last run stopped. Null when it ended well. */
  failure: jsonb('failure').$type<ConnectionFailure>(),
  item_count: integer('item_count').notNull().default(0),
  failed_item_count: integer('failed_item_count').notNull().default(0),
  /** Who finds what it brings (#380): everybody in the workspace, or only who can read it at the source. */
  readable_by: text('readable_by').$type<'workspace' | 'source'>().notNull().default('workspace'),
  /** When the source last told who reads each item. When that is old, `documents_out_of_reach` hides them all. */
  readers_confirmed_at: timestamp('readers_confirmed_at', { withTimezone: true }),
  /** The items of which the source did not tell every reader. */
  unknown_reader_count: integer('unknown_reader_count').notNull().default(0),
  /** The run that has the connection now, and until when without a sign of life. */
  sync_run_id: text('sync_run_id'),
  sync_lease_until: timestamp('sync_lease_until', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  /** Same rule as `documents_workspace_collection_fk`. */
  workspaceCollectionFk: foreignKey({
    name: 'connections_workspace_collection_fk',
    columns: [table.workspace_id, table.collection_id],
    foreignColumns: [collections.workspace_id, collections.id],
  }).onDelete('cascade'),
  workspaceIdUnique: unique('connections_workspace_id_id_unique').on(table.workspace_id, table.id),
  due: index('connections_due').on(table.next_sync_at),
  readableBy: check('connections_readable_by', sql`${table.readable_by} IN ('workspace', 'source')`),
}));

/**
 * Who can read, at the source, each document of a connection with `readable_by` = `source` (#380). A
 * document that is not here is for the whole workspace. The policies of the tables that hold content read
 * it through `documents_out_of_reach`. Only the worker writes it.
 */
export const documentReaders = pgTable('document_readers', {
  document_id: text('document_id').primaryKey(),
  workspace_id: text('workspace_id').notNull(),
  connection_id: text('connection_id').notNull().references(() => connections.id, { onDelete: 'cascade' }),
  /** The id of the item at the source. */
  external_id: text('external_id').notNull(),
  /** `user:ana@example.com`, `domain:example.com` or `anyone`. Empty is nobody. */
  readers: text('readers').array().notNull(),
  /** Why the list may miss somebody. Null when it is whole. */
  unknown: text('unknown').$type<'groups' | 'not_shown'>(),
}, (table) => ({
  documentFk: foreignKey({
    name: 'document_readers_document_fk',
    columns: [table.workspace_id, table.document_id],
    foreignColumns: [documents.workspace_id, documents.id],
  }).onDelete('cascade'),
  itemUnique: unique('document_readers_item_unique').on(table.connection_id, table.external_id),
  workspaceIdx: index('document_readers_workspace').on(table.workspace_id),
}));

/** What each connection has read from its source, and what it could not read (#378, #379). */
export const connectionItems = pgTable('connection_items', {
  connection_id: text('connection_id').notNull(),
  workspace_id: text('workspace_id').notNull(),
  external_id: text('external_id').notNull(),
  name: text('name').notNull(),
  mime_type: text('mime_type').notNull(),
  /** Changes with the content at the source. Null when the provider does not tell. */
  source_version: text('source_version'),
  failure: jsonb('failure').$type<ConnectionItemFailure>(),
  /** The start of the last run that found it at the source. */
  seen_at: timestamp('seen_at', { withTimezone: true }).notNull(),
}, (table) => ({
  pk: primaryKey({ name: 'connection_items_pkey', columns: [table.connection_id, table.external_id] }),
  connectionFk: foreignKey({
    name: 'connection_items_connection_fk',
    columns: [table.workspace_id, table.connection_id],
    foreignColumns: [connections.workspace_id, connections.id],
  }).onDelete('cascade'),
  failed: index('connection_items_failed').on(table.connection_id, table.external_id).where(sql`${table.failure} IS NOT NULL`),
  externalId: index('connection_items_external_id').on(table.workspace_id, table.external_id),
}));

/**
 * How much of the limit of a model provider the workers have used, together (#330). It has no data of
 * a customer, so it has no workspace and no row security.
 */
export const provider_rate_limits = pgTable('provider_rate_limits', {
  /** The provider and the model, as in `openai:text-embedding-3-small`. */
  key: text('key').primaryKey(),
  /** When the calls made so far would end, if they were spread evenly at the limit. */
  spent_until: timestamp('spent_until', { withTimezone: true }).notNull(),
});

/**
 * The turns of the jobs that index documents (#422): the last one each workspace took in a lane, and
 * under the name of the lane, the last one a worker got to. Like the queue, it spans the workspaces.
 */
export const ingest_turns = pgTable('ingest_turns', {
  key: text('key').primaryKey(),
  turn: integer('turn').notNull(),
});

export type CollectionRow = typeof collections.$inferSelect;
export type CacheEntryRow = typeof cache_entries.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type ChunkRow = typeof chunks.$inferSelect;
export type EmbeddingRow = typeof embeddings.$inferSelect;
export type ElementRow = typeof elements.$inferSelect;
export type WebhookEndpointRow = typeof webhook_endpoints.$inferSelect;
export type WebhookDeliveryRow = typeof webhook_deliveries.$inferSelect;
export type DocumentCheckpointRow = typeof document_checkpoints.$inferSelect;
export type ConnectionRow = typeof connections.$inferSelect;
export type CollectionQuotaRow = typeof collection_quotas.$inferSelect;
export type QueryEventRow = typeof query_events.$inferSelect;
export type GraphEntityRow = typeof graph_entities.$inferSelect;
export type GraphEdgeRow = typeof graph_edges.$inferSelect;

/** For how many days a workspace keeps its questions. A workspace without a row keeps none (#377). */
export const questionSettings = pgTable('question_settings', {
  workspace_id: text('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  retention_days: integer('retention_days').notNull(),
});

/** The questions that got no answer, and the answers that a reader rated (#377). */
export const askedQuestions = pgTable('asked_questions', {
  /** The id of the answer. */
  id: text('id').primaryKey(),
  workspace_id: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  question: text('question').notNull(),
  /** The words alone, so that the same question is counted once. */
  question_key: text('question_key').notNull(),
  asked_by: text('asked_by'),
  collection_ids: text('collection_ids').array().notNull(),
  outcome: text('outcome').notNull(),
  answer: text('answer').notNull(),
  document_ids: text('document_ids').array().notNull(),
  helpful: boolean('helpful'),
  rated_at: timestamp('rated_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  unanswered: index('asked_questions_unanswered').on(table.workspace_id, table.created_at).where(sql`${table.outcome} = 'no_evidence'`),
  rated: index('asked_questions_rated').on(table.workspace_id, table.rated_at).where(sql`${table.rated_at} IS NOT NULL`),
  created: index('asked_questions_created').on(table.created_at),
}));
