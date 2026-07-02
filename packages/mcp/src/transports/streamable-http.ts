/**
 * `@usetheo/rag-mcp` streamable-HTTP + dev-TLS transport (M16, ADR D3).
 *
 * The rag-mcp server is fronted by the Theo MCP Gateway (Model B): the gateway
 * validates the consumer key, mints a PER-TENANT `rag_live_*` key, and injects it
 * downstream as `Authorization: Bearer <minted-key>`. This listener therefore binds
 * a SEPARATE RagClient PER MCP SESSION from that request's bearer, so each tenant's
 * tool calls hit theo-rag's REST API with ITS OWN minted key (tenant isolation).
 *
 * Session lifecycle (SDK-canonical stateful pattern): `initialize` (no session id)
 * → read the bearer → build a per-session RagClient + McpServer + transport (UUID
 * session id) → store it; subsequent requests route by `Mcp-Session-Id` to the stored
 * transport; the session is dropped on close.
 *
 * Mirrors theo-memory's transport shape (Rule 9) but keys the client per session
 * (theo-memory binds workspace via async scope on a singleton client; theo-rag binds
 * the whole client because the SDK client is constructed with a fixed key).
 */
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { RagClient } from '@usetheo/rag-sdk';

import { createServer } from '../server.js';

/** Hosts treated as localhost for the non-localhost-without-TLS guard (network hygiene). */
const LOCALHOST_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

const SESSION_HEADER = 'mcp-session-id';

/** Max request-body bytes accepted before auth (MCP JSON-RPC frames are small). Guards
 *  against a pre-auth memory-exhaustion DoS — a large body is rejected 413 before parsing. */
const MAX_BODY_BYTES = 256 * 1024;

/** Max concurrent MCP sessions — bounds listener memory (each holds a client + server). */
const MAX_SESSIONS = 1024;

/** Raised by readJsonBody when the request body exceeds MAX_BODY_BYTES. */
class BodyTooLargeError extends Error {}

export interface StreamableHttpOptions {
  readonly port: number;
  readonly host: string;
  /** theo-rag REST base URL for the per-session RagClient (default: SDK default). */
  readonly baseURL?: string;
  /** TLS material — PEM strings; when present the listener binds via https. Required off-localhost. */
  readonly tls?: { readonly cert: string; readonly key: string };
  /**
   * Per-session RagClient factory (DIP — overridable in tests). Default builds a real
   * `@usetheo/rag-sdk` client bound to the request's minted bearer + baseURL.
   */
  readonly buildClient?: (apiKey: string) => RagClient;
}

export interface StreamableHttpHandle {
  readonly host: string;
  readonly port: number;
  address(): AddressInfo | string | null;
  close(): Promise<void>;
}

/** Refuse to start on a non-localhost host without TLS (fail-fast, Unbreakable Rule 8). */
export function assertNonLocalhostHasTls(host: string, hasTls: boolean): void {
  if (LOCALHOST_HOSTS.has(host) || hasTls) return;
  throw new Error(
    `connectStreamableHttp: refusing to start on non-localhost host "${host}" without TLS. ` +
      `Pass tls: { cert, key } or bind to localhost.`,
  );
}

/** Extract the Bearer token from an Authorization header, or undefined when absent/malformed. */
export function bearerFrom(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const m = /^Bearer\s+(.+)$/.exec(header.trim());
  const tok = m?.[1];
  return tok !== undefined && tok.length > 0 ? tok : undefined;
}

/**
 * Read the full request body (bounded) and JSON-parse it; returns undefined on
 * empty/unparseable body. Throws BodyTooLargeError once the accumulated bytes exceed
 * MAX_BODY_BYTES — the cap is enforced INCREMENTALLY (before buffering the whole body)
 * so an oversized pre-auth POST cannot exhaust memory (CWE-400).
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      // Stop accumulating and surface a 413 (the caller writes the response). Do NOT
      // destroy the socket here — that would reset the connection before the 413 flushes.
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

interface Session {
  readonly transport: StreamableHTTPServerTransport;
  close(): Promise<void>;
}

/**
 * Boots an http/https server and serves the rag-mcp over a stateful streamable-HTTP
 * transport, binding one RagClient per session from the request bearer. Returns a
 * handle for graceful shutdown.
 */
export async function connectStreamableHttp(options: StreamableHttpOptions): Promise<StreamableHttpHandle> {
  assertNonLocalhostHasTls(options.host, options.tls !== undefined);

  const buildClient =
    options.buildClient ??
    ((apiKey: string): RagClient =>
      new RagClient(
        options.baseURL !== undefined && options.baseURL.length > 0 ? { apiKey, baseURL: options.baseURL } : { apiKey },
      ));

  const sessions = new Map<string, Session>();

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    void (async (): Promise<void> => {
      try {
        const sessionId = req.headers[SESSION_HEADER];
        if (typeof sessionId === 'string' && sessions.has(sessionId)) {
          await sessions.get(sessionId)!.transport.handleRequest(req, res);
          return;
        }

        // Bound the session table BEFORE buffering a new-session body (resource cap).
        if (sessions.size >= MAX_SESSIONS) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'Service Unavailable: session limit reached' }, id: null }));
          return;
        }

        const body = await readJsonBody(req);
        if (!isInitializeRequest(body)) {
          // No session and not an initialize → the SDK contract is violated.
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: no valid session id' }, id: null }));
          return;
        }

        // initialize — bind this session to the request's minted per-tenant key.
        const apiKey = bearerFrom(req.headers.authorization);
        if (apiKey === undefined) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: missing bearer' }, id: null }));
          return;
        }

        const server = createServer(buildClient(apiKey));
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid: string): void => {
            sessions.set(sid, {
              transport,
              close: async (): Promise<void> => {
                await server.close();
              },
            });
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
      } catch (err: unknown) {
        if (err instanceof BodyTooLargeError) {
          if (!res.headersSent) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32002, message: 'Payload Too Large' }, id: null }));
          }
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[theo-rag-mcp] transport error: ${message}\n`);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Internal Server Error\n');
        }
      }
    })();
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
      for (const s of sessions.values()) await s.close();
      sessions.clear();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
