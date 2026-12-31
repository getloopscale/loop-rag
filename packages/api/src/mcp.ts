/**
 * looprag MCP server — the image's third role (getloopscale/loop-runtime#477 step 6).
 *
 * An OAuth 2.1 resource server over streamable HTTP: every request carries a Hydra
 * access token (RS256, audience = `LOOPRAG_MCP_RESOURCE`), validated here even though
 * the gateway in front validates it too. The tools run against the looprag API IN
 * THIS PROCESS (`createApp` + `app.fetch`, no HTTP hop), authenticated by a
 * per-session handle bound to the token's `tenant_id` — the caller's token is never
 * forwarded anywhere. The database is reached exactly as the API server reaches it:
 * as the request role, through the tenant-scoped pool, under row level security.
 *
 * Run from the image, overriding the command (never the entrypoint):
 *   ["node_modules/.bin/tsx", "src/mcp.ts", "--host", "0.0.0.0", "--port", "18093"]
 *
 * Environment:
 *   LOOPRAG_MCP_RESOURCE                 required — this server's canonical URI, no trailing slash
 *   LOOPRAG_MCP_OAUTH_ISSUER                 required — matched exactly against `iss`
 *   LOOPRAG_MCP_OAUTH_JWKS_URI               optional — default `<issuer>.well-known/jwks.json`
 *   LOOPRAG_MCP_SCOPES_SUPPORTED         optional — advertised in the metadata document
 *   LOOPRAG_MCP_REQUIRED_SCOPES          optional — scopes every token must carry (else 403)
 *   LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM  "true" to bind plain HTTP off localhost behind a
 *                                     gateway or mesh that terminates TLS
 *   LOOPRAG_PG_URI                    required — the request role (`rag_app`), as for the API
 *   The former names (LOOPMCP_*, LOOPSCALE_OAUTH_*) still work for one release, with a warning.
 *   plus the provider variables the API server reads (embeddings, answer model, storage).
 */
import { tenantScopedPool } from 'looprag-core/tenant-isolation';
import {
  assertTransportSecurity,
  CliError,
  connectStreamableHttp,
  createTokenVerifier,
  loadOAuthConfig,
  parseArgs,
  type HttpConfig,
  type OAuthResourceConfig,
} from 'looprag-mcp/http';
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { createApp } from './server/app.js';
import { SessionHandleRegistry } from './server/mcp/session-handles.js';
import { createMcpTenantBinder } from './server/mcp/tenant-binder.js';
import { createWorkspaceProvisioner } from './server/mcp/workspace-provisioner.js';
import { setupGracefulDrain } from './server/queue/graceful-drain.js';
import { ensureQueues, resolveQueue } from './server/queue/queue.js';
import { DatabaseRoleRefusal, assertRequestRoleContained } from './server/shared/db-role-guard.js';
import { endProcess } from './server/shared/end-process.js';
import { BootConfigError, validateBootEnvironment } from './server/shared/env-guard.js';
import { createJsonLogger } from './server/shared/logger.js';
import { redactUri, resolvePool } from './server.js';

const SHUTDOWN_DEADLINE_MS = 30_000;

export interface McpBootConfig {
  readonly http: HttpConfig;
  readonly oauth: OAuthResourceConfig;
}

/**
 * Everything the MCP role needs from argv and env, validated before any pool or
 * queue exists: a missing resource or issuer, stdio, or plain HTTP off localhost
 * without `LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM=true` refuses the boot.
 */
export function resolveMcpBootConfig(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  readFile?: (path: string) => string,
  onFormerName?: (former: string, name: string) => void,
): McpBootConfig {
  const args = argv.includes('--transport') ? argv : ['--transport', 'streamable-http', ...argv];
  const cli = readFile === undefined ? parseArgs(args) : parseArgs(args, readFile);
  if (cli.transport !== 'streamable-http') {
    throw new CliError('the MCP server role serves --transport streamable-http only (stdio has no OAuth boundary)');
  }
  const oauth = loadOAuthConfig(env, onFormerName);
  assertTransportSecurity(cli.host, { tls: cli.tls !== undefined, tlsTerminatedUpstream: oauth.tlsTerminatedUpstream });
  return { http: cli, oauth };
}

/* eslint-disable no-console */
async function bootMcp(): Promise<void> {
  const logger = createJsonLogger();
  const warn = (msg: string): void => logger.warn({ component: 'mcp-boot' }, msg);
  const { http, oauth } = resolveMcpBootConfig(process.argv.slice(2), process.env, undefined, (former, name) =>
    warn(`${former} is a former name and stops working in the next release: set ${name}`),
  );
  const bootEnv = validateBootEnvironment(process.env);

  const rawPool = resolvePool({
    env: process.env,
    ...(bootEnv.mode === 'persistent' ? { uri: bootEnv.pgUri } : {}),
    warn,
  });
  if (bootEnv.mode === 'persistent' && rawPool !== undefined) {
    try {
      const posture = await assertRequestRoleContained(rawPool);
      logger.info({ component: 'mcp-boot', role: posture.role }, 'request connection is bound by row level security');
    } catch (err) {
      await rawPool.end().catch(() => undefined);
      throw err;
    }
  }
  const pool: Pool | undefined = rawPool === undefined ? undefined : tenantScopedPool(rawPool);
  const queue: PgBoss | undefined = resolveQueue({ env: process.env, warn });
  if (queue !== undefined) {
    // Producers only: ingest jobs are consumed by the worker role.
    await queue.start();
    await ensureQueues(queue);
  }

  // The in-process API is authenticated by the session handles ALONE — no API key
  // resolves here — and it is never bound to a socket.
  const registry = new SessionHandleRegistry();
  const app = createApp({
    authVerifier: registry,
    ephemeral: bootEnv.mode === 'ephemeral',
    ...(pool !== undefined ? { pool } : {}),
    ...(rawPool !== undefined ? { rawPool } : {}),
    ...(queue !== undefined ? { queue } : {}),
  });

  const handle = await connectStreamableHttp({
    host: http.host,
    port: http.port,
    ...(http.tls !== undefined ? { tls: http.tls } : {}),
    oauth,
    verifier: createTokenVerifier(oauth),
    bindTenant: createMcpTenantBinder({ app, registry, ensureWorkspace: createWorkspaceProvisioner(pool) }),
    log: (event, fields) => logger.warn({ component: 'mcp', event, ...fields }, event),
  });
  logger.info(
    {
      component: 'mcp-boot',
      resource: oauth.resource,
      issuer: oauth.issuer,
      scheme: http.tls !== undefined ? 'https' : 'http',
      tls_terminated_upstream: oauth.tlsTerminatedUpstream,
      host: handle.host,
      port: handle.port,
    },
    'looprag MCP resource server listening',
  );

  const drainables: (() => Promise<void>)[] = [() => handle.close()];
  if (queue !== undefined) {
    drainables.push(async () => {
      try {
        await queue.stop();
      } catch (err) {
        console.error('[looprag-api mcp] queue.stop() failed during shutdown:', redactUri(String(err)));
      }
    });
  }
  if (pool !== undefined) {
    drainables.push(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('[looprag-api mcp] pool.end() failed during shutdown:', redactUri(String(err)));
      }
    });
  }
  setupGracefulDrain({
    drainables,
    timeoutMs: SHUTDOWN_DEADLINE_MS,
    logger: {
      info: (obj, msg) => console.log(`[looprag-api mcp] ${msg}`, obj),
      error: (obj, msg) => console.error(`[looprag-api mcp] ${msg}`, obj),
    },
  });
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  bootMcp().catch((error: unknown) => {
    const logger = createJsonLogger();
    if (error instanceof BootConfigError) {
      logger.error({ variable: error.variable }, error.message);
    } else if (error instanceof DatabaseRoleRefusal) {
      logger.error({ role: error.role }, error.message);
    } else {
      const detail = error instanceof Error ? error.message : `non-Error throw: ${typeof error}`;
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      logger.error({ err: redactUri(detail), stack: redactUri(stack) }, 'mcp boot failed');
    }
    endProcess(1);
  });
}
/* eslint-enable no-console */
