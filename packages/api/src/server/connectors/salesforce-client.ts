/**
 * ROADMAP-v4 M3 (T1.2) — the Salesforce raw-fetch client (the concrete `SalesforceClient`).
 *
 * Calls the Salesforce REST/SOQL API via stdlib `fetch` (ADR-2 — no `jsforce` SDK). The
 * client refreshes its OWN access token against `{instanceUrl}/services/oauth2/token`
 * (ADR-1 — the per-instance URL does not fit the shared token service). `fetch` is
 * injectable so refresh + SOQL are unit-tested without a live org (Dropbox precedent).
 * A non-2xx maps to a typed `SalesforceApiError`; a 401 on a query triggers ONE re-refresh.
 */
import { SalesforceApiError, type SalesforceClient, type SalesforceRecordRef } from './salesforce-connector.js';

const API_VERSION = 'v59.0';

/**
 * The client sends the secret of the OAuth application to this address, which comes from the caller. So it
 * has to be of Salesforce.
 */
export function isSalesforceUrl(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, port, username, password } = new URL(address);
  return protocol === 'https:' && hostname.endsWith('.salesforce.com') && port === '' && username === '' && password === '';
}

export interface SalesforceClientDeps {
  readonly refreshToken: string;
  readonly instanceUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly object: string;
  readonly fields: readonly string[];
  readonly fetchImpl?: typeof fetch;
}

interface QueryResponse {
  readonly records?: readonly Record<string, unknown>[];
  readonly done?: boolean;
  /** Where the next 2,000 records are, when `done` is false. */
  readonly nextRecordsUrl?: string;
}

export function createSalesforceClient(deps: SalesforceClientDeps): SalesforceClient {
  // Here too, for a connection made before the API checked it.
  if (!isSalesforceUrl(deps.instanceUrl)) throw new SalesforceApiError('the instance_url is not an address of Salesforce', 0);
  const instanceUrl = new URL(deps.instanceUrl).origin;
  const doFetch = deps.fetchImpl ?? fetch;
  let accessToken: string | undefined;

  async function refresh(): Promise<void> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: deps.refreshToken,
      client_id: deps.clientId,
      client_secret: deps.clientSecret,
    });
    const res = await doFetch(`${instanceUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const text = await res.text();
    // Salesforce answers 400 to a refresh token that was revoked.
    if (!res.ok) throw new SalesforceApiError(`Salesforce token refresh failed: ${res.status}`, res.status === 400 ? 401 : res.status);
    const parsed = JSON.parse(text) as { access_token?: string };
    if (parsed.access_token == null || parsed.access_token === '') {
      throw new SalesforceApiError('Salesforce returned no access_token on refresh', 0);
    }
    accessToken = parsed.access_token;
  }

  const query = (soql: string): Promise<QueryResponse> =>
    getRecords(`/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`);

  const queryMore = (nextRecordsUrl: string | undefined): Promise<QueryResponse> => {
    // Only a path: the token must not go to another address.
    if (nextRecordsUrl?.startsWith('/services/data/') !== true) {
      throw new SalesforceApiError('Salesforce cut the list and did not say where it goes on', 0);
    }
    return getRecords(nextRecordsUrl);
  };

  async function getRecords(path: string): Promise<QueryResponse> {
    if (accessToken === undefined) await refresh();
    const url = `${instanceUrl}${path}`;
    let res = await doFetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401) {
      // The access token expired mid-sync → re-refresh ONCE and retry.
      await refresh();
      res = await doFetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    }
    if (!res.ok) throw new SalesforceApiError(`Salesforce query failed: ${res.status}`, res.status);
    return (await res.json()) as QueryResponse;
  }

  return {
    async queryIds(sinceModstamp: string): Promise<{ records: SalesforceRecordRef[]; maxModstamp: string }> {
      // SOQL datetime literals are UNQUOTED — so validate the cursor is a well-formed ISO-8601
      // datetime before interpolating (defense-in-depth vs SOQL injection). A malformed cursor
      // (or an injection attempt) → omit the WHERE → a full scan (the sha-dedup keeps it cheap).
      const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
      const where = ISO_DATETIME.test(sinceModstamp) ? ` WHERE SystemModstamp > ${sinceModstamp}` : '';
      const soql = `SELECT Id, SystemModstamp FROM ${deps.object}${where} ORDER BY SystemModstamp`;
      const records: SalesforceRecordRef[] = [];
      for (let page = await query(soql); ; page = await queryMore(page.nextRecordsUrl)) {
        if (page.records === undefined) throw new SalesforceApiError('Salesforce sent a list without records', 0);
        for (const record of page.records) {
          records.push({ id: String(record['Id']), modstamp: String(record['SystemModstamp']) });
        }
        if (page.done !== false) break;
      }
      const maxModstamp = records.at(-1)?.modstamp ?? '';
      return { records, maxModstamp };
    },

    async getRecordText(id: string): Promise<string> {
      const soql = `SELECT ${deps.fields.join(', ')} FROM ${deps.object} WHERE Id = '${id}'`;
      const body = await query(soql);
      const record = body.records?.[0];
      if (record === undefined) throw new SalesforceApiError(`Salesforce record ${id} not found`, 404);
      // Compose the configured text fields into a single "Field: value" document. A field
      // value may be a nested object (e.g. a relationship) → JSON.stringify it, not String().
      const render = (v: unknown): string => {
        if (v == null) return '';
        if (typeof v === 'string') return v;
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        return JSON.stringify(v); // nested object (relationship) → JSON, never '[object Object]'
      };
      return deps.fields.map((f) => `${f}: ${render(record[f])}`).join('\n');
    },
  };
}
