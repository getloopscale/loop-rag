/**
 * Binds an MCP session to the tenant of its validated access token
 * (getloopscale/loop-runtime#477 step 6).
 *
 * The session's tools run through a RagClient whose transport is the looprag API
 * app IN THIS PROCESS (`app.fetch`) and whose credential is a per-session handle from
 * {@link SessionHandleRegistry} — never the caller's token. The handle resolves to a
 * Principal for the token's `tenant_id` with the data verbs only: role `member` (no key
 * or member management) and `rag:read`/`rag:write`/`rag:delete` (no `rag:admin`).
 */
import { RagClient } from 'looprag';
import type { TenantBinding, TokenIdentity } from 'looprag-mcp/http';

import type { Principal } from '../auth/auth-verifier.js';
import { RAG_DATA_SCOPES } from '../auth/scope-hierarchy.js';

import type { SessionHandleRegistry } from './session-handles.js';

/** Never resolved on a network: every request is handed to `app.fetch` in-process. */
const IN_PROCESS_BASE_URL = 'http://looprag.in-process';

/** The part of the Hono app the binder needs. */
export interface InProcessApp {
  fetch(request: Request): Response | Promise<Response>;
}

export interface McpTenantBinderDeps {
  readonly app: InProcessApp;
  readonly registry: SessionHandleRegistry;
  /** Ensures the tenant's workspace row exists before its first statement (FK parent of every table). */
  readonly ensureWorkspace: (tenantId: string) => Promise<void>;
}

export function createMcpTenantBinder(deps: McpTenantBinderDeps): (identity: TokenIdentity) => Promise<TenantBinding> {
  const fetchInProcess = async (input: string, init?: RequestInit): Promise<Response> =>
    deps.app.fetch(new Request(input, init));

  return async (identity: TokenIdentity): Promise<TenantBinding> => {
    await deps.ensureWorkspace(identity.tenantId);
    const principal: Principal = {
      workspaceId: identity.tenantId,
      userId: null,
      role: 'member',
      scopes: [...RAG_DATA_SCOPES],
      agentId: identity.subject,
    };
    const handle = deps.registry.issue(principal);
    return {
      client: new RagClient({ apiKey: handle, baseURL: IN_PROCESS_BASE_URL, fetch: fetchInProcess }),
      release: () => deps.registry.revoke(handle),
    };
  };
}
