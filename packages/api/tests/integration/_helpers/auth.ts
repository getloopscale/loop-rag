/**
 * Integration-test auth helper.
 *
 * The PG-backed `/v1/*` routes require authentication since r4
 * (workspace isolation): `createApp({ pool })` wires the api-key verifier, so
 * an unauthenticated request gets 401. The pre-r4 integration suites call the
 * HTTP surface directly and were never updated to authenticate — this helper
 * closes that gap WITHOUT weakening production auth.
 *
 * `createTestApp` (1) injects a test `AuthVerifier` that resolves the seeded
 * `default` workspace owner for any token, and (2) wraps `app.request` to
 * auto-add an `Authorization: Bearer` header when a test does not set one.
 * Import it aliased as `createApp` so existing call sites need no change:
 *
 *   import { createTestApp as createApp } from './_helpers/auth.js';
 */
import { createApp, type CreateAppOptions } from '../../../src/server/app.js';
import {
  DEFAULT_OWNER_USER_ID,
  DEFAULT_WORKSPACE_ID,
  type AuthVerifier,
} from '../../../src/server/auth/auth-verifier.js';

/** Any bearer token the test sends; the verifier accepts all of them. */
export const TEST_BEARER = 'integration-test-key';

/** Resolves the seeded default-workspace owner for any token (test seam only). */
const testAuthVerifier: AuthVerifier = {
  resolvePrincipal: () =>
    Promise.resolve({
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: DEFAULT_OWNER_USER_ID,
      role: 'owner',
      scopes: ['rag:read', 'rag:write', 'rag:delete'],
    }),
  verify: () => Promise.resolve(true),
};

type AppRequest = ReturnType<typeof createApp>['request'];

/**
 * Build an app authenticated as the default-workspace owner. Drop-in for
 * `createApp` in integration tests — `app.request(...)` calls work unchanged
 * (the Authorization header is injected when absent).
 */
export function createTestApp(options: CreateAppOptions = {}): ReturnType<typeof createApp> {
  const app = createApp({ ...options, authVerifier: testAuthVerifier });
  const original = app.request.bind(app) as AppRequest;
  app.request = ((input: Parameters<AppRequest>[0], init?: RequestInit, ...rest: unknown[]) => {
    const headers = new Headers(init?.headers ?? {});
    if (!headers.has('authorization')) headers.set('authorization', `Bearer ${TEST_BEARER}`);
    return (original as (...a: unknown[]) => ReturnType<AppRequest>)(
      input,
      { ...(init ?? {}), headers },
      ...rest,
    );
  }) as AppRequest;
  return app;
}
