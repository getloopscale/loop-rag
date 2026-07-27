/**
 * The single answer to "what does this external failure mean?" (v9-M3 T1.1, ADR D7).
 *
 * ONE pure function feeds BOTH the retry decision and the circuit breaker's
 * failure-counting predicate, so the two policies cannot drift apart. Every breaker in
 * the v9-M3 reference corpus counts non-retryable failures toward tripping — one of them
 * declares 3xx/4xx permanently non-retryable in one function and counts them in another,
 * inside a single file. The consequence is concrete: a tenant returning a steady 401
 * opens a circuit the code has already decided is pointless to retry, denying service for
 * a condition retrying would never have fixed. `error-handling.md § 2` requires
 * recoverable and unrecoverable to be distinguished, so inheriting the prior art here
 * would violate a project rule.
 *
 * ZERO imports, by contract. Two independent reasons:
 *   - This module lives in the domain layer of a PUBLISHED package (`architecture.md § 1`).
 *   - The vendor SDKs are `peerDependencies` / `optionalDependencies` in
 *     `packages/core/package.json` and cannot be imported eagerly, so classification is
 *     STRUCTURAL (shape) rather than nominal (`instanceof`).
 *
 * ── Why this is not the two-line `err.status` matcher ────────────────────────────────
 * The shapes below were MEASURED against the installed SDKs, not assumed. Three of them
 * defeat a `err.status`-only matcher outright, and each cost is the same: the failure is
 * classified `terminal`, so it is neither retried NOR counted toward the breaker — i.e.
 * a real provider brownout becomes invisible to the very mechanism built to shed it.
 *
 *   | SDK                | HTTP status field | connection failure                      |
 *   |--------------------|-------------------|-----------------------------------------|
 *   | openai             | `status`          | `status: undefined`, code in `cause.code`|
 *   | @anthropic-ai/sdk  | `status`          | `status: undefined`, code in `cause.code`|
 *   | cohere-ai          | **`statusCode`**  | `CohereTimeoutError`, no status, no code |
 *
 * Also measured: `err.name` is the literal string `"Error"` on EVERY openai/anthropic
 * error object — the class identity survives only on `constructor.name`. An abort check
 * written against `err.name === 'AbortError'` alone therefore misses `APIUserAbortError`.
 *
 * `classify-failure.test.ts` pins each of these against the real vendor classes, plus a
 * drift guard that fails loudly if an SDK upgrade moves a field.
 */

/** Two-valued by design: a third value would let a caller invent a third policy. */
export type FailureClass = 'retryable' | 'terminal';

/** Node/undici socket-level codes that mean "the network hiccuped", not "you are wrong". */
const RETRYABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'ENOTFOUND',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/**
 * Class identities that mean "transient" without carrying a status or a code.
 * Matched on `name` OR `constructor.name` because the vendors disagree about which
 * one they populate (measured — see the module docstring).
 */
const RETRYABLE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'TimeoutError', // DOMException from AbortSignal.timeout / undici
  'CohereTimeoutError', // cohere-ai
  'APIConnectionError', // openai + @anthropic-ai/sdk
  'APIConnectionTimeoutError', // openai + @anthropic-ai/sdk
  'RetryableError', // @anthropic-ai/sdk — the vendor asks for a retry outright
]);

/**
 * Cancellation. ALWAYS terminal — this is the invariant that stops T0.2's request
 * deadline from being retried, and (more importantly) from counting toward opening a
 * circuit. Without it a slow-but-healthy provider trips its own breaker via OUR
 * deadline: a self-inflicted outage.
 */
const ABORT_ERROR_NAMES: ReadonlySet<string> = new Set([
  'AbortError',
  'APIUserAbortError', // openai + @anthropic-ai/sdk (their `.name` is just "Error")
  'RagUserAbortError',
]);

/** Depth ceiling for the `cause` walk — a self-referential chain must not hang a
 * request that is already failing. */
const MAX_CAUSE_DEPTH = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Both the `name` field and the class identity, since vendors populate different ones. */
function identitiesOf(err: unknown): string[] {
  if (!isRecord(err)) return [];
  const names: string[] = [];
  if (typeof err['name'] === 'string') names.push(err['name']);
  const ctor = (err as { constructor?: { name?: unknown } }).constructor;
  if (ctor !== undefined && typeof ctor.name === 'string') names.push(ctor.name);
  return names;
}

/** First numeric HTTP status found across the shapes the vendors actually use. */
function statusOf(err: unknown): number | undefined {
  if (!isRecord(err)) return undefined;
  const candidates: unknown[] = [
    err['status'],
    err['statusCode'], // cohere-ai — there is no `status` on CohereError at all
    isRecord(err['response']) ? err['response']['status'] : undefined, // axios-shaped
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return undefined;
}

/** Walk the `cause` chain: openai/anthropic connection errors carry the Node code there. */
function hasRetryableNetworkCode(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (!isRecord(current)) return false;
    const code = current['code'];
    if (typeof code === 'string' && RETRYABLE_NETWORK_CODES.has(code)) return true;
    const next: unknown = current['cause'];
    if (next === undefined || next === current) return false;
    current = next;
  }
  return false;
}

/**
 * Classify an external-call failure.
 *
 * The breaker's predicate is `classifyExternalFailure(err) === 'retryable'`, and the
 * retry policy asks the same function — that identity IS ADR D7's guarantee.
 *
 * The default is `terminal`, chosen deliberately: an unrecognised error must never trip
 * a circuit on a mystery. Fail-closed on CLASSIFICATION is fail-open on AVAILABILITY,
 * which is the safer direction here. That default is also a genuine blind spot — for an
 * unmatched shape it suppresses retry too — so T1.2 counts the default branch as a
 * distinct `unclassified` outcome rather than letting it be silent (EC-3).
 */
export function classifyExternalFailure(err: unknown): FailureClass {
  const identities = identitiesOf(err);

  // 1. Cancellation first: an abort can also carry a status-less connection shape, and
  //    misreading it as transient is the self-inflicted-outage bug.
  if (identities.some((n) => ABORT_ERROR_NAMES.has(n))) return 'terminal';

  // 2. An explicit HTTP status is the strongest signal available.
  const status = statusOf(err);
  if (status !== undefined) {
    return status === 408 || status === 429 || status >= 500 ? 'retryable' : 'terminal';
  }

  // 3. Socket-level failure, possibly one level down the cause chain.
  if (hasRetryableNetworkCode(err)) return 'retryable';

  // 4. Status-less, code-less transients the vendors express only as a class.
  if (identities.some((n) => RETRYABLE_ERROR_NAMES.has(n))) return 'retryable';

  return 'terminal';
}
