/**
 * r4-api-openapi-public — OpenAPI route definitions for the `/v1/documents`
 * domain, co-located out of `documents.ts` to keep each file within the
 * ≤ 500-line budget (plan T2.1 / Global DoD; rules/architecture.md § 3).
 *
 * Documentation-only (ADR D1): these `createRoute` defs are registered with
 * `app.openAPIRegistry.registerPath(...)` inside `registerDocumentsRoutes`;
 * the live handlers stay plain `app.get/post/...` with their existing status
 * codes and error envelopes. Responses are NOT runtime-validated.
 */
import { createRoute, z as oz } from '@hono/zod-openapi';

const oDoc = oz.object({
  id: oz.string(),
  collection_id: oz.string(),
  name: oz.string(),
  status: oz.string(),
  source_type: oz.string(),
  sha256_hash: oz.string(),
  // M11 ingest-robustness: caller's stable id + monotonic revision counter.
  external_id: oz.string().nullable().optional(),
  version: oz.number().int(),
  metadata: oz.record(oz.string(), oz.unknown()),
  failure: oz.object({ code: oz.string(), message: oz.string() }).nullable().optional(),
  created_at: oz.string(),
}).passthrough();
const oErr = oz.object({ error: oz.string() }).passthrough();
const SEC = [{ bearerAuth: [] }];
const jsonDoc = (description: string) => ({ description, content: { 'application/json': { schema: oDoc } } });
const jsonErr = (description: string) => ({ description, content: { 'application/json': { schema: oErr } } });

export const documentsRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/documents/raw', security: SEC, tags: ['documents'],
    request: { body: { content: { 'application/json': { schema: oz.object({ collection_id: oz.string(), name: oz.string(), content: oz.string(), mode: oz.string().optional(), idempotency_key: oz.string().nullable().optional(), metadata: oz.record(oz.string(), oz.unknown()).optional() }) } } } },
    responses: { 202: jsonDoc('Accepted for async ingest'), 200: jsonDoc('Idempotent cached document'), 422: jsonErr('Validation error'), 413: jsonErr('Content too large'), 503: jsonErr('Queue unavailable') },
  }),
  createRoute({
    method: 'post', path: '/v1/documents/url', security: SEC, tags: ['documents'],
    request: { body: { content: { 'application/json': { schema: oz.object({ collection_id: oz.string(), name: oz.string(), url: oz.string(), mode: oz.string().optional(), idempotency_key: oz.string().nullable().optional(), metadata: oz.record(oz.string(), oz.unknown()).optional() }) } } } },
    responses: { 202: jsonDoc('Accepted for async ingest'), 200: jsonDoc('Idempotent cached document'), 422: jsonErr('Validation error / unsafe URL'), 503: jsonErr('Queue unavailable') },
  }),
  createRoute({
    method: 'post', path: '/v1/documents', security: SEC, tags: ['documents'],
    request: { body: { content: { 'multipart/form-data': { schema: oz.object({ file: oz.any(), collection_id: oz.string(), name: oz.string().optional(), metadata: oz.string().optional(), ingest_mode: oz.string().optional(), video_mode: oz.string().optional() }) } } } },
    responses: { 202: jsonDoc('Accepted for async ingest'), 200: jsonDoc('Idempotent cached document'), 422: jsonErr('Validation error'), 413: jsonErr('File too large'), 503: jsonErr('Queue unavailable') },
  }),
  createRoute({
    method: 'get', path: '/v1/documents', security: SEC, tags: ['documents'],
    request: { query: oz.object({ collection_id: oz.string().optional(), kind: oz.enum(['page', 'file']).optional(), status: oz.enum(['pending', 'processing', 'ready', 'failed', 'deleting']).optional(), updated_since: oz.string().datetime({ offset: true }).optional(), owner_id: oz.string().optional(), verification: oz.enum(['unverified', 'verified', 'review_due']).optional(), limit: oz.string().optional(), offset: oz.string().optional(), cursor: oz.string().optional() }) },
    responses: { 200: { description: 'A page of documents, without their text', content: { 'application/json': { schema: oz.object({ items: oz.array(oDoc), next_cursor: oz.string().nullable() }) } } }, 400: jsonErr('Invalid cursor or filter') },
  }),
  createRoute({
    method: 'get', path: '/v1/documents/{id}', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }) },
    responses: { 200: jsonDoc('Document'), 404: jsonErr('Not found') },
  }),
  createRoute({
    method: 'patch', path: '/v1/documents/{id}', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }), body: { content: { 'application/json': { schema: oz.object({ name: oz.string().optional().openapi({ description: 'A wiki page keeps the links to it: the pages that have them get a new version.' }), metadata: oz.record(oz.string(), oz.unknown()).optional(), owner_id: oz.string().nullable().optional().openapi({ description: 'The person who answers for the document. Null leaves it without one.' }) }) } } } },
    responses: { 200: jsonDoc('Updated document'), 404: jsonErr('Not found'), 422: jsonErr('Validation error') },
  }),
  createRoute({
    method: 'delete', path: '/v1/documents/{id}', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }), query: oz.object({ permanent: oz.enum(['true', 'false']).optional() }) },
    responses: { 204: { description: 'Deleted. A wiki page stays in the trash for 30 days, or is gone at once with permanent=true.' }, 404: jsonErr('Not found') },
  }),
  createRoute({
    method: 'post', path: '/v1/documents/{id}/retry', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }) },
    responses: { 202: jsonDoc('Re-enqueued'), 404: jsonErr('Not found'), 422: jsonErr('Not retryable'), 503: jsonErr('Queue unavailable') },
  }),
  createRoute({
    method: 'put', path: '/v1/documents/{id}/raw', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }), body: { content: { 'application/json': { schema: oz.object({ content: oz.string(), mode: oz.string().optional() }) } } } },
    responses: { 202: jsonDoc('Re-ingested'), 404: jsonErr('Not found'), 422: jsonErr('Validation error'), 413: jsonErr('Content too large'), 503: jsonErr('Queue unavailable') },
  }),
  createRoute({
    method: 'put', path: '/v1/documents/{id}/url', security: SEC, tags: ['documents'],
    request: { params: oz.object({ id: oz.string() }), body: { content: { 'application/json': { schema: oz.object({ url: oz.string() }) } } } },
    responses: { 202: jsonDoc('Re-ingested'), 404: jsonErr('Not found'), 422: jsonErr('Validation error / unsafe URL'), 503: jsonErr('Queue unavailable') },
  }),
];
