/**
 * The in-process credential an MCP session uses to reach looprag's own API.
 *
 * WHY THIS EXISTS (getloopscale/loop-runtime#477 step 6, "no token passthrough"): the MCP host
 * validates the caller's OAuth access token and must then run the tools as the
 * token's tenant WITHOUT forwarding that token. The tools speak the REST API through
 * `looprag-sdk`, so the host runs that API in the same process (`app.fetch`, no
 * network hop) and authenticates it with a handle minted here, per session:
 *
 *   - 32 random bytes, held only in this process's memory and never persisted — no
 *     long-lived secret exists to rotate or leak;
 *   - bound to the Principal derived from the validated token, so the API scopes every
 *     statement to that workspace exactly as it does for an API key (RLS included);
 *   - revoked when the session ends.
 *
 * The in-process app is authenticated by this registry ALONE: API keys resolve to
 * nothing there, and the app is never bound to a socket.
 */
import { randomBytes } from 'node:crypto';

import type { AuthVerifier, Principal } from '../auth/auth-verifier.js';

const HANDLE_PREFIX = 'mcp_session_';

export class SessionHandleRegistry implements AuthVerifier {
  readonly #principals = new Map<string, Principal>();

  /** Mints a new handle for `principal`. */
  issue(principal: Principal): string {
    const handle = `${HANDLE_PREFIX}${randomBytes(32).toString('base64url')}`;
    this.#principals.set(handle, principal);
    return handle;
  }

  /** Forgets `handle`; later requests carrying it are unauthenticated. */
  revoke(handle: string): void {
    this.#principals.delete(handle);
  }

  /** Live handles — one per open MCP session. */
  size(): number {
    return this.#principals.size;
  }

  resolvePrincipal(token: string): Promise<Principal | null> {
    return Promise.resolve(this.#principals.get(token) ?? null);
  }

  verify(token: string): Promise<boolean> {
    return Promise.resolve(this.#principals.has(token));
  }
}
