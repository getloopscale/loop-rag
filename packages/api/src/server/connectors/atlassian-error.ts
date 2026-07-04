/**
 * M18 — the shared Atlassian typed-error taxonomy + injected-fetch port.
 *
 * Both the Confluence and Jira clients (and the cloudId resolver) speak Atlassian Cloud
 * REST, so the error classification is defined ONCE here (DRY / blueprint § 4). Atlassian
 * surfaces failures as HTTP status codes (unlike Slack's `{ok:false}`-on-200): 401/403 =
 * fatal (token dead / permission lost → fail-closed), 404 = skippable (page/issue gone →
 * skip one source), 429/5xx = retryable (throttle / outage → bounded retry with Retry-After).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4
 */

/** Injected fetch for hermetic tests (defaults to the platform `fetch`). */
export type AtlassianFetch = (
  url: string,
  init: { method: string; headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

const DEFAULT_RETRY_AFTER_S = 1;
/** Upper bound on an honored `Retry-After` — a hostile/buggy upstream cannot wedge the worker for days. */
const MAX_RETRY_AFTER_S = 60;

/** Raised on an Atlassian REST failure — typed, classified, never a bare crash. */
export class AtlassianApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly fatal: boolean;
  readonly skippable: boolean;
  readonly retryable: boolean;
  readonly retryAfter: number;
  constructor(args: { status: number; detail: string; fatal: boolean; skippable: boolean; retryable: boolean; retryAfter: number }) {
    super(`Atlassian API error (HTTP ${args.status}): ${args.detail}`);
    this.name = 'AtlassianApiError';
    this.status = args.status;
    this.detail = args.detail;
    this.fatal = args.fatal;
    this.skippable = args.skippable;
    this.retryable = args.retryable;
    this.retryAfter = args.retryAfter;
  }
}

export function parseRetryAfter(headers: { get(name: string): string | null }): number {
  const raw = headers.get('Retry-After');
  if (raw === null) return DEFAULT_RETRY_AFTER_S;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n <= 0) return DEFAULT_RETRY_AFTER_S;
  return Math.min(n, MAX_RETRY_AFTER_S);
}

/** Classify an HTTP status into a typed Atlassian error (fatal / skippable / retryable). */
export function atlassianError(status: number, detail: string, headers: { get(name: string): string | null }): AtlassianApiError {
  return new AtlassianApiError({
    status,
    detail,
    fatal: status === 401 || status === 403, // token dead / permission lost → fail closed
    skippable: status === 404, // page/issue gone → skip ONE source
    retryable: status === 429 || status >= 500, // throttle / outage → bounded retry
    retryAfter: parseRetryAfter(headers),
  });
}
