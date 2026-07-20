/**
 * Build + version info probe — `GET /v1/version`. Auth-exempt (like /v1/healthz),
 * so ops can curl it to confirm exactly which commit is deployed without a key.
 *
 * The fields come from env injected at deploy time (see the deploy-dev job in
 * .github/workflows/publish.yml + docker-compose.deploy.yml): `LOOPKNOWLEDGE_GIT_SHA`,
 * `LOOPKNOWLEDGE_VERSION`, `LOOPKNOWLEDGE_BUILD_TIME`. Unset → sane fallbacks (never throws).
 */
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';

/** Build metadata surfaced by GET /v1/version. */
export interface BuildInfo {
  readonly name: string;
  readonly version: string;
  readonly git_sha: string;
  readonly built_at: string;
  readonly node: string;
}

/** Read build metadata from the environment (injected at deploy). Pure, never throws. */
export function readBuildInfo(env: NodeJS.ProcessEnv = process.env): BuildInfo {
  return {
    name: 'looprag-api',
    version: env['LOOPKNOWLEDGE_VERSION'] ?? 'dev',
    git_sha: env['LOOPKNOWLEDGE_GIT_SHA'] ?? 'unknown',
    built_at: env['LOOPKNOWLEDGE_BUILD_TIME'] ?? 'unknown',
    node: process.version,
  };
}

const versionSchema = z.object({
  name: z.string(),
  version: z.string(),
  git_sha: z.string(),
  built_at: z.string(),
  node: z.string(),
});

const versionRoute = createRoute({
  method: 'get',
  path: '/v1/version',
  responses: {
    200: {
      content: { 'application/json': { schema: versionSchema } },
      description: 'Build + version info (git sha, version, build time) of the running service',
    },
  },
  tags: ['health'],
});

/**
 * Register GET /v1/version. `info` is captured once at registration (build metadata is
 * fixed for a process); tests inject it directly instead of mutating the environment.
 */
export function registerVersionRoute(app: OpenAPIHono, info: BuildInfo = readBuildInfo()): void {
  app.openapi(versionRoute, (c) => c.json(info, 200));
}
