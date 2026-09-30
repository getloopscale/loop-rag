/**
 * `looprag-mcp` streamable-HTTP transport — an OAuth 2.1 resource server
 * (LoopScale MCP contract, getloopscale/loop-runtime#477 step 6).
 *
 * Every request except the RFC 9728 metadata documents carries
 * `Authorization: Bearer <access token>`, and every one is validated here — the
 * gateway in front validates too, but this server never trusts it alone. A token
 * in the query string is ignored. API keys are not a credential on this surface.
 *
 * NO TOKEN PASSTHROUGH. The validated token is for this resource only and never
 * leaves this process. What the session receives is a RagClient produced by the
 * injected `bindTenant` from the token's IDENTITY (tenant, subject), so how the
 * server reaches looprag's data — and with which credential of its own — is the
 * composition root's decision, not the caller's token.
 *
 * Sessions are bound to the tenant and subject that opened them: a later request
 * on the same `Mcp-Session-Id` with a token for anyone else is answered 404, as
 * if the session did not exist.
 */
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { RagClient } from 'looprag-sdk';

import {
  protectedResourceMetadata,
  resourceMetadataPaths,
  resourceMetadataUrl,
  type OAuthResourceConfig,
} from '../auth/oauth-config.js';
import {
  InvalidTokenError,
  TokenVerifierUnavailableError,
  type TokenIdentity,
  type TokenVerifier,
} from '../auth/token-verifier.js';
import { createServer } from '../server.js';

/** Hosts treated as localhost for the non-localhost-without-TLS guard (network hygiene). */
const LOCALHOST_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

const SESSION_HEADER = 'mcp-session-id';

/** Max request-body bytes accepted (MCP JSON-RPC frames are small). Guards against a
 *  memory-exhaustion DoS — a large body is rejected 413 before parsing. */
const MAX_BODY_BYTES = 256 * 1024;

/** Max concurrent MCP sessions — bounds listener memory (each holds a client + server). */
const MAX_SESSIONS = 1024;

/** Raised by readJsonBody when the request body exceeds MAX_BODY_BYTES. */
class BodyTooLargeError extends Error {}

/** What a session runs its tools against, and how to let it go. */
export interface TenantBinding {
  readonly client: RagClient;
  release?(): void | Promise<void>;
}

/** Structured operator log. Never receives a token. */
export type TransportLog = (event: string, fields: Record<string, unknown>) => void;

export interface StreamableHttpOptions {
  readonly port: number;
  readonly host: string;
  /** TLS material — PEM strings; when present the listener binds via https. */
  readonly tls?: { readonly cert: string; readonly key: string };
  readonly oauth: OAuthResourceConfig;
  readonly verifier: TokenVerifier;
  /** Produces the tenant-scoped RagClient a session's tools call. Receives the identity, never the token. */
  readonly bindTenant: (identity: TokenIdentity) => TenantBinding | Promise<TenantBinding>;
  readonly log?: TransportLog;
}

export interface StreamableHttpHandle {
  readonly host: string;
  readonly port: number;
  address(): AddressInfo | string | null;
  close(): Promise<void>;
}

/**
 * Refuse to start on a non-localhost host without TLS (fail-fast), unless TLS is
 * terminated upstream by the gateway or mesh (`LOOPMCP_TLS_TERMINATED_UPSTREAM=true`).
 */
export function assertTransportSecurity(
  host: string,
  opts: { readonly tls: boolean; readonly tlsTerminatedUpstream: boolean },
): void {
  if (LOCALHOST_HOSTS.has(host) || opts.tls || opts.tlsTerminatedUpstream) return;
  throw new Error(
    `connectStreamableHttp: refusing to start on non-localhost host "${host}" without TLS. ` +
      `Pass tls: { cert, key }, bind to localhost, or set LOOPMCP_TLS_TERMINATED_UPSTREAM=true ` +
      `when a gateway or mesh terminates TLS in front of this server.`,
  );
}

/** The bearer from the Authorization header only; undefined when absent or not a Bearer. */
function bearerFrom(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return m?.[1];
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      // Stop accumulating and surface a 413; do NOT destroy the socket before it flushes.
      throw new BodyTooLargeError(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
}

interface Session {
  readonly transport: StreamableHTTPServerTransport;
  readonly tenantId: string;
  readonly subject: string;
  close(): Promise<void>;
}

const defaultLog: TransportLog = (event, fields) => {
  process.stderr.write(`${JSON.stringify({ level: 'warn', component: 'looprag-mcp', event, ...fields })}\n`);
};

/**
 * Boots an http/https server and serves the rag MCP over a stateful streamable-HTTP
 * transport as an OAuth 2.1 resource server. Returns a handle for graceful shutdown.
 */
export async function connectStreamableHttp(options: StreamableHttpOptions): Promise<StreamableHttpHandle> {
  const { oauth, verifier, bindTenant } = options;
  assertTransportSecurity(options.host, { tls: options.tls !== undefined, tlsTerminatedUpstream: oauth.tlsTerminatedUpstream });

  const log = options.log ?? defaultLog;
  const metadataPaths = new Set(resourceMetadataPaths(oauth.resource));
  const metadataBody = JSON.stringify(protectedResourceMetadata(oauth));
  const metadataUrl = resourceMetadataUrl(oauth.resource);
  const invalidTokenChallenge = `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`;
  const sessions = new Map<string, Session>();

  /** Validates the request's token; writes the error response and returns undefined when it fails. */
  const authenticate = async (req: IncomingMessage, res: ServerResponse): Promise<TokenIdentity | undefined> => {
    const token = bearerFrom(req.headers.authorization);
    if (token === undefined) {
      log('mcp_auth_rejected', { reason: 'missing bearer token in Authorization header', path: req.url?.split('?')[0] });
      jsonRpcError(res, 401, -32001, 'Unauthorized', { 'WWW-Authenticate': invalidTokenChallenge });
      return undefined;
    }
    let identity: TokenIdentity;
    try {
      identity = await verifier.verify(token);
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        log('mcp_auth_rejected', { reason: err.reason });
        jsonRpcError(res, 401, -32001, 'Unauthorized', { 'WWW-Authenticate': invalidTokenChallenge });
        return undefined;
      }
      if (err instanceof TokenVerifierUnavailableError) {
        log('mcp_auth_unavailable', { reason: err.reason });
        jsonRpcError(res, 503, -32003, 'Service Unavailable: token verification is unavailable');
        return undefined;
      }
      throw err;
    }
    const missing = oauth.requiredScopes.filter((s) => !identity.scopes.includes(s));
    if (missing.length > 0) {
      log('mcp_auth_forbidden', { reason: 'insufficient_scope', missing, tenant_id: identity.tenantId, sub: identity.subject });
      jsonRpcError(res, 403, -32001, 'Forbidden: insufficient scope', {
        'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${oauth.requiredScopes.join(' ')}", resource_metadata="${metadataUrl}"`,
      });
      return undefined;
    }
    return identity;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (req.method === 'GET' && metadataPaths.has(path)) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' });
      res.end(metadataBody);
      return;
    }

    const sessionId = req.headers[SESSION_HEADER];
    if (typeof sessionId === 'string' && sessions.has(sessionId)) {
      const identity = await authenticate(req, res);
      if (identity === undefined) return;
      const session = sessions.get(sessionId)!;
      if (session.tenantId !== identity.tenantId || session.subject !== identity.subject) {
        log('mcp_session_mismatch', { tenant_id: identity.tenantId, sub: identity.subject });
        jsonRpcError(res, 404, -32001, 'Session not found');
        return;
      }
      await session.transport.handleRequest(req, res);
      return;
    }

    // Bound the session table BEFORE buffering a new-session body (resource cap).
    if (sessions.size >= MAX_SESSIONS) {
      jsonRpcError(res, 503, -32003, 'Service Unavailable: session limit reached');
      return;
    }

    const body = await readJsonBody(req);
    const identity = await authenticate(req, res);
    if (identity === undefined) return;

    if (!isInitializeRequest(body)) {
      jsonRpcError(res, 400, -32000, 'Bad Request: no valid session id');
      return;
    }

    const binding = await bindTenant(identity);
    const server = createServer(binding.client);
    const release = async (): Promise<void> => {
      await server.close();
      await binding.release?.();
    };
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid: string): void => {
        sessions.set(sid, { transport, tenantId: identity.tenantId, subject: identity.subject, close: release });
      },
    });
    transport.onclose = (): void => {
      if (transport.sessionId !== undefined) {
        const s = sessions.get(transport.sessionId);
        sessions.delete(transport.sessionId);
        void s?.close();
      }
    };
    // The SDK's StreamableHTTPServerTransport declares onclose as
    // `(() => void) | undefined`, which does not satisfy the Transport interface's
    // `onclose?: () => void` under our `exactOptionalPropertyTypes`. Structural cast
    // at this SDK-interop boundary only (our own types stay strict).
    await server.connect(transport as unknown as Parameters<typeof server.connect>[0]);
    await transport.handleRequest(req, res, body);
  };

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    handle(req, res).catch((err: unknown) => {
      if (err instanceof BodyTooLargeError) {
        if (!res.headersSent) jsonRpcError(res, 413, -32002, 'Payload Too Large');
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      log('mcp_transport_error', { error: message });
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error\n');
      }
    });
  };

  const httpServer: HttpServer | HttpsServer =
    options.tls !== undefined
      ? createHttpsServer({ cert: options.tls.cert, key: options.tls.key }, handler)
      : createHttpServer(handler);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port, options.host, () => {
      httpServer.removeListener('error', reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const resolvedPort = typeof addr === 'object' && addr !== null ? addr.port : options.port;

  return {
    host: options.host,
    port: resolvedPort,
    address: () => httpServer.address(),
    close: async (): Promise<void> => {
      const open = [...sessions.values()];
      sessions.clear();
      for (const s of open) await s.close();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
