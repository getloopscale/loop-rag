import { makeId } from '../../../src/contract/_shared/id.js';
import { stubEmbed, STUB_DIM } from './stub-embedder.js';

const isoNow = (): string => new Date().toISOString();

export function makeCollectionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: makeId('col'),
    name: `coll-${Math.random().toString(36).slice(2, 8)}`,
    description: null,
    is_default: false,
    context_aware: false,
    metadata_schema: null,
    pages_hosted_limit_monthly: null,
    pages_processed_limit_monthly: null,
    pages_hosted_limit_max: null,
    pages_processed_limit_max: null,
    limit_exceeded_at: null,
    ...overrides,
  };
}

export function makeDocumentRow(
  collection_id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: makeId('doc'),
    collection_id,
    status: 'ready',
    current_step: null,
    name: 'sample.txt',
    external_id: null,
    source_type: 'raw',
    source_uri: null,
    size_bytes: 0,
    page_count: null,
    chunk_count: null,
    metadata: {},
    errors: [],
    ...overrides,
  };
}

export function makeChunkRow(
  document_id: string,
  collection_id: string,
  index: number,
  text: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: makeId('chk'),
    document_id,
    collection_id,
    index,
    text,
    metadata: {},
    token_count: null,
    page_number: null,
    section_title: null,
    ...overrides,
  };
}

export function makeEmbeddingRow(
  chunk_id: string,
  text: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const v = stubEmbed(text);
  return {
    id: makeId('emb'),
    chunk_id,
    provider: 'stub',
    model: 'stub-1536',
    dimensions: STUB_DIM,
    // pgvector wants [a,b,c] literal — pg driver would otherwise serialize
    // a JS array as Postgres array {a,b,c} which is wrong type.
    vector: `[${v.join(',')}]`,
    ...overrides,
  };
}

export function makeWebhookEndpointRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: makeId('wh'),
    name: 'test-endpoint',
    url: 'https://example.com/hook',
    collection_pattern: null,
    active: true,
    secret: 'sha256_secret_xxx',
    ...overrides,
  };
}
