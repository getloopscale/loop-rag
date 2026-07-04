/**
 * M18 (T1.3) — shared Atlassian cloudId resolver.
 *
 * Atlassian Cloud REST is addressed per-site as `https://api.atlassian.com/ex/{jira|
 * confluence}/{cloudId}/…`. The cloudId is NOT known at connect time (the connect route
 * stores only a refresh_token) — it is resolved at SYNC time from the resolved access
 * token via `GET /oauth/token/accessible-resources` → `[0]` (blueprint ADR-5). Both the
 * Confluence and Jira clients share this resolver and cache the result per instance.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4 (ADR-5)
 * @see references/nango/packages/server/lib/hooks/connection/providers/jira/post-connection.ts:18-72
 */
import { atlassianError, type AtlassianFetch } from './atlassian-error.js';

const ACCESSIBLE_RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';

/** A resolved Atlassian site: the cloudId (for `/ex/…` paths) + the human site base URL. */
export interface AtlassianSite {
  readonly cloudId: string;
  readonly baseUrl: string;
}

interface AccessibleResource {
  readonly id?: string;
  readonly url?: string;
}

/** Raised when the token grants access to zero Atlassian sites (nothing to sync). */
export class AtlassianNoResourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AtlassianNoResourceError';
  }
}

/**
 * Resolve the primary Atlassian site (cloudId + base URL) for an access token. Multi-site
 * accounts take `[0]` (documented; a subdomain selector is a deferred follow-up).
 */
export async function resolveCloudId(doFetch: AtlassianFetch, accessToken: string): Promise<AtlassianSite> {
  const res = await doFetch(ACCESSIBLE_RESOURCES_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  // A non-2xx at the FIRST call of every sync must join the shared typed taxonomy so the
  // failure classifies correctly downstream: a 401 → fatal (fail-closed→revoked), a 429/5xx
  // → retryable (bounded retry), a 404 → skippable. AtlassianNoResourceError is reserved ONLY
  // for the genuine empty-list case below (a 2xx that grants access to no site).
  if (res.status < 200 || res.status >= 300) {
    throw atlassianError(res.status, 'GET /oauth/token/accessible-resources', res.headers);
  }
  const body = await res.json();
  const sites: AccessibleResource[] = Array.isArray(body) ? (body as AccessibleResource[]) : [];
  const first = sites[0];
  if (first === undefined || typeof first.id !== 'string' || first.id === '') {
    throw new AtlassianNoResourceError('the Atlassian token grants access to no site (empty accessible-resources)');
  }
  return { cloudId: first.id, baseUrl: typeof first.url === 'string' ? first.url : '' };
}
