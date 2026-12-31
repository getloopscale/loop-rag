/**
 * ROADMAP-v4 M3 (T1.2) — the Salesforce connector.
 *
 * Implements the domain `Connector` port over the `SalesforceClient` port (DIP, hermetic-
 * testable). Salesforce is the config axis (ADR-1): the credential is a `{refreshToken,
 * instanceUrl, object, fields}` blob and the client refreshes its OWN access token (the
 * per-instance URL does not fit the shared OAuth material). `discover` runs a SOQL query
 * for record ids modified since the `SystemModstamp` cursor; `fetch` queries one record's
 * fields and composes the text. The Salesforce record `Id` is the stable `external_id`.
 */
import type { Connector, DiscoverResult, SourceContent, SourceRef } from 'looprag-core/connectors';

import { SourceUnavailableError } from './connector-sync.js';

export interface SalesforceRecordRef {
  readonly id: string;
  /** The `SystemModstamp` of the record. */
  readonly modstamp: string;
}

/** Narrow port over the Salesforce REST/SOQL API (the DIP boundary; raw-fetch impl in `salesforce-client.ts`). */
export interface SalesforceClient {
  /** The records modified since `sinceModstamp` (empty = all), + the max SystemModstamp seen (new cursor). */
  queryIds(sinceModstamp: string): Promise<{ records: SalesforceRecordRef[]; maxModstamp: string }>;
  /** The configured text fields of one record, composed into a single string. */
  getRecordText(id: string): Promise<string>;
}

/** The parsed Salesforce connection config (the decrypted credential blob). */
export interface SalesforceConnectorConfig {
  readonly refreshToken: string;
  readonly instanceUrl: string;
  readonly object: string;
  readonly fields: readonly string[];
}

/** Raised on a Salesforce API failure (400/401/403/429/5xx) — typed, carries the HTTP status. */
export class SalesforceApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'SalesforceApiError';
    this.status = status;
  }
}

/** Parse + validate the decrypted credential blob (fail-fast; one module owns the contract). */
export function parseSalesforceConfig(json: string): SalesforceConnectorConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new SalesforceApiError('malformed Salesforce credential JSON', 0);
  }
  if (raw === null || typeof raw !== 'object') throw new SalesforceApiError('Salesforce credential is not an object', 0);
  const r = raw as Record<string, unknown>;
  for (const field of ['refreshToken', 'instanceUrl', 'object'] as const) {
    if (typeof r[field] !== 'string' || r[field] === '') throw new SalesforceApiError(`Salesforce credential missing ${field}`, 0);
  }
  if (!Array.isArray(r['fields']) || r['fields'].length === 0 || !r['fields'].every((x) => typeof x === 'string' && x !== '')) {
    throw new SalesforceApiError('Salesforce credential missing a non-empty fields array', 0);
  }
  return {
    refreshToken: r['refreshToken'] as string,
    instanceUrl: r['instanceUrl'] as string,
    object: r['object'] as string,
    fields: r['fields'] as string[],
  };
}

/** Serialize a config to the credential blob (paired with parseSalesforceConfig so they cannot drift). */
export function serializeSalesforceConfig(config: SalesforceConnectorConfig): string {
  return JSON.stringify({ refreshToken: config.refreshToken, instanceUrl: config.instanceUrl, object: config.object, fields: config.fields });
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createSalesforceConnector(
  client: SalesforceClient,
  { instanceUrl, object }: Pick<SalesforceConnectorConfig, 'instanceUrl' | 'object'>,
): Connector {
  return {
    providerId: 'salesforce',

    async discover(cursor?: string): Promise<DiscoverResult> {
      const { records, maxModstamp } = await client.queryIds(cursor ?? '');
      const sources: SourceRef[] = records.map(({ id, modstamp }) => ({
        externalId: id, name: id, mimeType: 'text/plain', version: modstamp, modifiedTime: modstamp,
        origin: { url: `${instanceUrl.replace(/\/$/u, '')}/${id}`, path: object }, removed: false,
      }));
      // Advance the cursor to the newest SystemModstamp seen (empty run keeps the prior cursor).
      return { sources: fromArray(sources), nextCursor: maxModstamp !== '' ? maxModstamp : (cursor ?? ''), isComplete: () => (cursor ?? '') === '' };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      try {
        const text = await client.getRecordText(ref.externalId);
        return { text, mimeType: 'text/plain' };
      } catch (err) {
        if (err instanceof SalesforceApiError && err.status === 404) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
    },
  };
}
