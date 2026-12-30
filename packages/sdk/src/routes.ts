/**
 * Route manifest for `looprag` (plan r4-sdk-typescript T2.2, ADR D1).
 *
 * Single source of truth listing every `/v1` route the SDK implements, paired
 * with the resource method that covers it. The T4.1 contract test reconciles
 * this against the live `GET /v1/openapi.json` spec to catch API↔SDK drift.
 *
 * Path templates use the OpenAPI `{param}` style to match `spec.paths` keys.
 * `/v1/healthz` and `/v1/openapi.json` are intentionally absent (auth-exempt
 * infra routes, excluded by the contract test).
 */

export interface RouteEntry {
  readonly method: string;
  readonly path: string;
  readonly handler: string;
}

export const ROUTES: readonly RouteEntry[] = [
  // collections (5)
  { method: 'post', path: '/v1/collections', handler: 'collections.create' },
  { method: 'get', path: '/v1/collections', handler: 'collections.list' },
  { method: 'get', path: '/v1/collections/{id}', handler: 'collections.retrieve' },
  { method: 'patch', path: '/v1/collections/{id}', handler: 'collections.update' },
  { method: 'delete', path: '/v1/collections/{id}', handler: 'collections.del' },
  // documents (10)
  { method: 'post', path: '/v1/documents/raw', handler: 'documents.createRaw' },
  { method: 'post', path: '/v1/documents/url', handler: 'documents.createFromUrl' },
  { method: 'post', path: '/v1/documents', handler: 'documents.createFromFile' },
  { method: 'get', path: '/v1/documents', handler: 'documents.list' },
  { method: 'get', path: '/v1/documents/{id}', handler: 'documents.retrieve' },
  { method: 'patch', path: '/v1/documents/{id}', handler: 'documents.updateMetadata' },
  { method: 'delete', path: '/v1/documents/{id}', handler: 'documents.del' },
  { method: 'post', path: '/v1/documents/{id}/retry', handler: 'documents.retry' },
  { method: 'get', path: '/v1/documents/{id}/original', handler: 'documents.original' },
  { method: 'post', path: '/v1/documents/{id}/reprocess', handler: 'documents.reprocess' },
  { method: 'put', path: '/v1/documents/{id}/raw', handler: 'documents.updateRaw' },
  { method: 'put', path: '/v1/documents/{id}/url', handler: 'documents.updateFromUrl' },
  // documents-content (3)
  { method: 'get', path: '/v1/documents/{id}/content', handler: 'documents.content' },
  { method: 'get', path: '/v1/documents/{id}/summary', handler: 'documents.summary' },
  { method: 'put', path: '/v1/documents/{id}/file', handler: 'documents.updateFile' },
  // chunks (2)
  { method: 'get', path: '/v1/documents/{doc_id}/chunks', handler: 'chunks.listByDocument' },
  { method: 'get', path: '/v1/chunks/{id}', handler: 'chunks.retrieve' },
  // elements (2)
  { method: 'get', path: '/v1/documents/{doc_id}/elements', handler: 'elements.listByDocument' },
  { method: 'get', path: '/v1/elements/{id}', handler: 'elements.retrieve' },
  // retrievals (1)
  { method: 'post', path: '/v1/retrievals', handler: 'retrievals.create' },
  // answers (2)
  { method: 'post', path: '/v1/answers', handler: 'answers.create' },
  { method: 'post', path: '/v1/answers/stream', handler: 'answers.stream' },
  // webhooks (6)
  { method: 'post', path: '/v1/webhook_endpoints', handler: 'webhookEndpoints.create' },
  { method: 'get', path: '/v1/webhook_endpoints', handler: 'webhookEndpoints.list' },
  { method: 'get', path: '/v1/webhook_endpoints/{id}', handler: 'webhookEndpoints.retrieve' },
  { method: 'patch', path: '/v1/webhook_endpoints/{id}', handler: 'webhookEndpoints.update' },
  { method: 'delete', path: '/v1/webhook_endpoints/{id}', handler: 'webhookEndpoints.del' },
  { method: 'get', path: '/v1/webhook_deliveries', handler: 'webhookEndpoints.listDeliveries' },
  // api_keys (3)
  { method: 'post', path: '/v1/api_keys', handler: 'apiKeys.create' },
  { method: 'get', path: '/v1/api_keys', handler: 'apiKeys.list' },
  { method: 'delete', path: '/v1/api_keys/{id}', handler: 'apiKeys.del' },
  // members (4)
  { method: 'get', path: '/v1/members', handler: 'members.list' },
  { method: 'post', path: '/v1/members', handler: 'members.add' },
  { method: 'patch', path: '/v1/members/{user_id}', handler: 'members.update' },
  { method: 'delete', path: '/v1/members/{user_id}', handler: 'members.remove' },
  // analytics (1) — M5
  { method: 'get', path: '/v1/analytics', handler: 'analytics.summary' },
  // wiki: the history of a page (4)
  { method: 'get', path: '/v1/wiki/pages/{id}/versions', handler: 'wiki.versions' },
  { method: 'get', path: '/v1/wiki/pages/{id}/versions/{version}', handler: 'wiki.version' },
  { method: 'get', path: '/v1/wiki/pages/{id}/diff', handler: 'wiki.diff' },
  { method: 'get', path: '/v1/wiki/pages/{id}/backlinks', handler: 'wiki.backlinks' },
  { method: 'put', path: '/v1/documents/{id}/verification', handler: 'documents.verify' },
  { method: 'delete', path: '/v1/documents/{id}/verification', handler: 'documents.unverify' },
  { method: 'post', path: '/v1/wiki/pages/{id}/restore', handler: 'wiki.restore' },
  // trash (3)
  { method: 'get', path: '/v1/trash', handler: 'trash.list' },
  { method: 'post', path: '/v1/trash/{id}/restore', handler: 'trash.restore' },
  { method: 'delete', path: '/v1/trash/{id}', handler: 'trash.del' },
  { method: 'get', path: '/v1/usage', handler: 'usage.retrieve' },
  // the questions that a workspace keeps (5)
  { method: 'get', path: '/v1/questions/unanswered', handler: 'questions.unanswered' },
  { method: 'get', path: '/v1/questions/rated', handler: 'questions.rated' },
  { method: 'get', path: '/v1/questions/settings', handler: 'questions.settings' },
  { method: 'put', path: '/v1/questions/settings', handler: 'questions.updateSettings' },
  { method: 'post', path: '/v1/answers/{id}/feedback', handler: 'answers.rate' },
];

/**
 * Routes excluded from SDK coverage (auth-exempt infra probes). These are operated by
 * ops/orchestrators — a liveness, readiness or build-info probe is not an SDK call — so
 * they are deliberately absent from the client surface.
 */
export const EXEMPT_PATHS: ReadonlySet<string> = new Set([
  '/v1/healthz',
  '/v1/healthz/ready',
  // The ecosystem-canonical aliases added in c30c9362, sharing the SAME handlers
  // as the two above. They were added to the server and not here, which left this
  // contract red on `workspace`: a probe is not an SDK call whatever it is named.
  '/v1/health',
  '/v1/health/ready',
  '/v1/version',
  '/v1/openapi.json',
]);
