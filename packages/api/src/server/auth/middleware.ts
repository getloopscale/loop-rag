/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.3 — bearerAuth middleware.
 *
 * Mirrors `loopmem` src/server/auth/middleware.ts. Hono
 * MiddlewareHandler that enforces Bearer auth per RFC 6750 § 2.1.
 *
 * Mount order matters: auth-exempt routes (healthz) MUST be registered
 * BEFORE this middleware in Hono's middleware chain.
 */
import type { MiddlewareHandler } from 'hono';

import type { AuthVerifier } from './auth-verifier.js';
import { BearerAuthVerifier, readApiKey } from './bearer-verifier.js';

const BEARER_RE = /^bearer\s+(.+)$/i;

/** Paths under /v1/* that are auth-exempt (healthz, openapi spec). */
const AUTH_EXEMPT_PATHS = new Set(['/v1/healthz', '/v1/openapi.json']);

/**
 * Build the bearer-auth middleware.
 *
 * @param verifier — optional override for testing or future auth impls.
 *   When omitted, constructs a BearerAuthVerifier from LOOPKNOWLEDGE_API_KEY env.
 *   When LOOPKNOWLEDGE_API_KEY is undefined → middleware passes through (auth disabled).
 */
export function bearerAuth(verifier?: AuthVerifier): MiddlewareHandler {
  return async (c, next): Promise<void | Response> => {
    // Auth-exempt paths skip auth even when enabled.
    if (AUTH_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    // Resolve verifier: explicit > env-derived > disabled.
    const apiKey = readApiKey();
    if (verifier === undefined && apiKey === undefined) {
      // Auth disabled — dev/alpha mode.
      await next();
      return;
    }
    const effectiveVerifier = verifier ?? new BearerAuthVerifier(apiKey!);

    const authHeader = c.req.header('authorization');
    if (authHeader === undefined) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Missing Authorization header' }, 401);
    }

    const match = BEARER_RE.exec(authHeader);
    if (match === null) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Invalid Authorization scheme (expected Bearer)' }, 401);
    }

    const token = match[1]!;
    const ok = await effectiveVerifier.verify(token);
    if (!ok) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Invalid API key' }, 401);
    }

    await next();
  };
}
