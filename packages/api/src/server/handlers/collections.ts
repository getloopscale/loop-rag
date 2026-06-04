/**
 * Collections handler — slice mínimo placeholder.
 *
 * The real `POST /v1/collections` implementation lands in R4.1 T3.x.
 * This file exists to keep `createApp()` wireable in the scaffold
 * commit without breaking imports.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';

export function registerCollectionsRoutes(_app: OpenAPIHono): void {
  // No-op until T3.x (commit 4). Intentionally empty.
}
