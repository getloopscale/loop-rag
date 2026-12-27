import type { MiddlewareHandler } from 'hono';

import type { WorkspaceUsageRepository } from '../store/workspace-usage.js';

import { getPrincipal } from './auth.js';

const QUESTIONS = new Set(['/v1/answers', '/v1/answers/stream']);

/** Counts the questions of each workspace, and refuses them over the limit of the month (#424). */
export function questionQuota(usage: Pick<WorkspaceUsageRepository, 'addQuestion'>): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'POST' && QUESTIONS.has(c.req.path)) await usage.addQuestion(getPrincipal(c).workspaceId);
    await next();
  };
}
