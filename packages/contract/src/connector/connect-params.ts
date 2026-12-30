import { z } from 'zod';

/** The connector providers looprag supports (`/v1/connectors/{provider}/connect`).
 *
 * Every member MUST have a registered connect route AND a worker builder — both
 * directions are asserted by `packages/api/tests/contract/connector-registry-parity.contract.test.ts`,
 * and the builder half is additionally a compile error via `ConnectorBuilderSet`.
 * APPEND new members; the order is observable through `z.enum()` error messages and
 * the SDK union, so inserting mid-list churns user-visible text for no reason. */
export const CONNECTOR_PROVIDERS = [
  'google-drive',
  'dropbox',
  'gmail',
  'box',
  'zendesk',
  'salesforce',
  'microsoft-365',
  'notion',
  'github',
  's3',
  'web',
  'slack',
  // M18: the two Atlassian provider_ids, live over HTTP and wired in the worker, but
  // absent from this enum until v9-M0 measured the 14-vs-12 drift (DEL-17).
  'confluence',
  'jira',
] as const;
export type ConnectorProvider = (typeof CONNECTOR_PROVIDERS)[number];

const collectionId = z.string().min(1);

/**
 * Typed per-provider connect parameters (D2 — one discriminated union, not 12 methods).
 * The `provider` discriminant selects the credential shape the server's `ConnectBody`
 * expects for that provider. The SDK routes `provider` into the PATH and sends the rest
 * as the body. Adding a 13th provider is one new arm.
 */
export const ConnectParamsSchema = z.discriminatedUnion('provider', [
  // OAuth2-refresh providers: a long-lived refresh_token (the first sync refreshes it).
  z.object({
    provider: z.literal('google-drive'),
    collection_id: collectionId,
    refresh_token: z.string().min(1),
    /** `source`: only who can read a file in Drive finds it. `workspace`, the default: everybody does. */
    readable_by: z.enum(['workspace', 'source']).optional(),
  }),
  z.object({ provider: z.literal('dropbox'), collection_id: collectionId, refresh_token: z.string().min(1) }),
  z.object({ provider: z.literal('gmail'), collection_id: collectionId, refresh_token: z.string().min(1) }),
  z.object({ provider: z.literal('box'), collection_id: collectionId, refresh_token: z.string().min(1) }),
  z.object({ provider: z.literal('microsoft-365'), collection_id: collectionId, refresh_token: z.string().min(1) }),
  // Salesforce: OAuth refresh_token + the instance URL and the sObject/fields to sync (server ConnectBody).
  z.object({
    provider: z.literal('salesforce'),
    collection_id: collectionId,
    refresh_token: z.string().min(1),
    instance_url: z.string().min(1),
    object: z.string().min(1),
    fields: z.array(z.string().min(1)).min(1),
  }),
  // Zendesk: Basic auth (subdomain + agent email + API token) — NOT OAuth (server ConnectBody).
  z.object({
    provider: z.literal('zendesk'),
    collection_id: collectionId,
    subdomain: z.string().min(1),
    email: z.string().email(),
    api_token: z.string().min(1),
  }),
  // Notion: a long-lived access token (no refresh_token).
  z.object({ provider: z.literal('notion'), collection_id: collectionId, token: z.string().min(1) }),
  // GitHub: a static token + the repo list to sync.
  z.object({
    provider: z.literal('github'),
    collection_id: collectionId,
    token: z.string().min(1),
    repos: z.array(z.string().min(1)).min(1),
  }),
  // Amazon S3: static IAM credentials + bucket config (non-OAuth).
  z.object({
    provider: z.literal('s3'),
    collection_id: collectionId,
    access_key_id: z.string().min(1),
    secret_access_key: z.string().min(1),
    region: z.string().min(1),
    bucket: z.string().min(1),
    prefix: z.string().optional(),
    session_token: z.string().optional(),
  }),
  // Web crawler: a seed URL, no credential.
  z.object({
    provider: z.literal('web'),
    collection_id: collectionId,
    seed_url: z.string().url(),
    max_depth: z.number().int().positive().optional(),
    max_pages: z.number().int().positive().optional(),
  }),
  // Slack: a long-lived bot token (`xoxb-…`).
  z.object({ provider: z.literal('slack'), collection_id: collectionId, bot_token: z.string().min(1) }),
  // Atlassian (confluence + jira): ONE OAuth app, one rotating refresh_token, stored
  // exactly like the Microsoft-365 route — mirrors the live handler body at
  // packages/api/src/server/handlers/connectors.ts (the M18 registration loop),
  // not an invented shape.
  z.object({ provider: z.literal('confluence'), collection_id: collectionId, refresh_token: z.string().min(1) }),
  z.object({ provider: z.literal('jira'), collection_id: collectionId, refresh_token: z.string().min(1) }),
]);
export type ConnectParams = z.infer<typeof ConnectParamsSchema>;
