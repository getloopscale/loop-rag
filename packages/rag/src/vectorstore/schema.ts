import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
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

export const collections = pgTable(
  'collections',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull().unique(),
    description: text('description'),
    is_default: boolean('is_default').notNull().default(false),
    context_aware: boolean('context_aware').notNull().default(false),
    metadata_schema: jsonb('metadata_schema'),
    pages_hosted_limit_monthly: integer('pages_hosted_limit_monthly'),
    pages_processed_limit_monthly: integer('pages_processed_limit_monthly'),
    pages_hosted_limit_max: integer('pages_hosted_limit_max'),
    pages_processed_limit_max: integer('pages_processed_limit_max'),
    limit_exceeded_at: timestamp('limit_exceeded_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    /** EC-8: at most one default collection. Partial unique index. */
    oneDefault: uniqueIndex('collections_one_default')
      .on(table.is_default)
      .where(sql`is_default = true`),
  }),
);

export const documents = pgTable(
  'documents',
  {
    id: text('id').primaryKey(),
    collection_id: text('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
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
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    /** D11/EC-4: url source_type requires non-null source_uri. */
    urlRequiresUri: check(
      'documents_url_requires_uri',
      sql`(${table.source_type} = 'url' AND ${table.source_uri} IS NOT NULL) OR ${table.source_type} <> 'url'`,
    ),
    /** Partial unique index for external_id within collection. */
    externalIdUnique: uniqueIndex('documents_collection_external_id_unique')
      .on(table.collection_id, table.external_id)
      .where(sql`external_id IS NOT NULL`),
  }),
);

export const chunks = pgTable(
  'chunks',
  {
    id: text('id').primaryKey(),
    document_id: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    collection_id: text('collection_id').notNull(),
    index: integer('index').notNull(),
    text: text('text').notNull(),
    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
    token_count: integer('token_count'),
    page_number: integer('page_number'),
    section_title: text('section_title'),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    perDocIndex: uniqueIndex('chunks_document_id_index').on(table.document_id, table.index),
  }),
);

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

export const webhook_endpoints = pgTable('webhook_endpoints', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  collection_pattern: text('collection_pattern'),
  active: boolean('active').notNull().default(true),
  secret: text('secret').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type CollectionRow = typeof collections.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type ChunkRow = typeof chunks.$inferSelect;
export type EmbeddingRow = typeof embeddings.$inferSelect;
export type WebhookEndpointRow = typeof webhook_endpoints.$inferSelect;
export type WebhookDeliveryRow = typeof webhook_deliveries.$inferSelect;
