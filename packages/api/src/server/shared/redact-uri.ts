/**
 * v9-M1 EC-12 — replace the userinfo of any postgres URI with `***` before it reaches a
 * log sink. A dependency's own bootstrap error can embed the connection configuration,
 * and this entrypoint deliberately makes stdout a durable, scraped sink — which would
 * turn a transient stderr trace nobody ingests into a password in the log store.
 */
/**
 * Credential shapes a connection string can take. Table-driven because the v9-M1
 * /review defeated a single-pattern version 6 times out of 10: it assumed the
 * userinfo held no `@`, stopped at whitespace, and knew only the URI form — so an
 * unencoded `@`, a space in the password, `?password=`, a libpq DSN and a
 * `PGPASSWORD=` prefix all reached the sink intact.
 *
 * EC-12 makes this load-bearing: this milestone routes boot failures through the
 * DURABLE structured logger, so a leak here is a password in the log store, not a
 * transient stderr line nobody ingests.
 */
const CREDENTIAL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // URI userinfo. Anchored on the HOST DELIMITER, not on greed: everything between the
  // scheme and the LAST `@` that is still followed by a host is userinfo, so an
  // unencoded `@`, `/` or space inside the password cannot terminate the match early —
  // while `[^\r\n]` plus the host lookahead keep it from spanning newlines or swallowing
  // the hostname when a later `@` appears elsewhere on the line (re-review M-7: the
  // previous `[^/]*@` ate `hostA` out of a two-URI stack frame and collapsed traces).
  // `[\w+.-]+` covers `postgresql+psycopg2://` and friends.
  [/([\w+.-]+:\/\/)[^\r\n]*?@(?=[\w.[][^\s@]*(?:[\s/:)\]]|$))/gi, '$1***@'],
  // `?password=` / `&password=` query parameter.
  [/([?&]password=)[^&\s]+/gi, '$1***'],
  // libpq DSN keyword form: `password=secret` outside a URI. No idempotence guard —
  // `(?!\*\*\*)` was itself a bypass, leaving any value that merely STARTS with `***`
  // untouched (re-review M-6). Re-redacting an already-redacted value is harmless.
  [/(\bpassword=)[^\s&]+/gi, '$1***'],
  // `PGPASSWORD=secret` as an env assignment.
  [/(\bPGPASSWORD=)[^\s]+/gi, '$1***'],
];

export const redactUri = (text: string): string =>
  CREDENTIAL_PATTERNS.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), text);
