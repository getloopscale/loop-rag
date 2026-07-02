/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.2 — BearerAuthVerifier.
 *
 * Mirrors `loopmem` src/server/auth/bearer-verifier.ts verbatim.
 * Reads `LOOPKNOWLEDGE_API_KEY` from env with fail-closed semantics:
 *   undefined → auth disabled (alpha mode)
 *   empty/whitespace → fail-closed (every request 401)
 *   value → enforce bearer match
 *
 * EC-4 absorbed: length-check BEFORE timingSafeEqual (prevents RangeError).
 */
import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';

import type { AuthVerifier, Principal } from './auth-verifier.js';
import { DEFAULT_OWNER_USER_ID, DEFAULT_WORKSPACE_ID } from './auth-verifier.js';
import { RAG_DATA_SCOPES } from './scope-hierarchy.js';

const LOOPKNOWLEDGE_API_KEY_ENV = 'LOOPKNOWLEDGE_API_KEY';

/**
 * Read the API key from env with fail-closed sentinel semantics.
 * @param env — process.env or override for testing.
 */
export function readApiKey(env: Record<string, string | undefined> = process.env): string | undefined {
  const raw = env[LOOPKNOWLEDGE_API_KEY_ENV];
  if (raw === undefined) return undefined;
  if (raw.trim() === '') return '';
  return raw;
}

export class BearerAuthVerifier implements AuthVerifier {
  readonly #expected: Buffer;
  readonly #failClosed: boolean;

  constructor(expectedToken: string) {
    this.#failClosed = expectedToken === '';
    this.#expected = Buffer.from(expectedToken, 'utf8');
  }

  verify(token: string): Promise<boolean> {
    if (this.#failClosed) return Promise.resolve(false);
    const received = Buffer.from(token, 'utf8');
    // EC-4: length-check before timingSafeEqual to avoid RangeError.
    if (received.length !== this.#expected.length) return Promise.resolve(false);
    return Promise.resolve(timingSafeEqual(received, this.#expected));
  }

  /**
   * r4-api-workspace-isolation: the legacy single `LOOPKNOWLEDGE_API_KEY` maps to the
   * `"default"` workspace (compat bridge). A valid token → default workspace;
   * an invalid token → null (401 upstream).
   */
  async resolvePrincipal(token: string): Promise<Principal | null> {
    // r4-api-workspace-members: the legacy single key acts as the default
    // workspace's seeded owner, so existing deployments can self-manage.
    // M10 (ADR D3): the legacy key keeps role 'owner' (workspace-management axis)
    // AND gets RAG_DATA_SCOPES (data-verb axis) — it does NOT need admin on the
    // scope axis; its admin power comes from the role.
    return (await this.verify(token))
      ? {
          workspaceId: DEFAULT_WORKSPACE_ID,
          userId: DEFAULT_OWNER_USER_ID,
          role: 'owner',
          scopes: [...RAG_DATA_SCOPES],
        }
      : null;
  }
}
