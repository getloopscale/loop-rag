/** The questions without an answer, the answers that readers rated, and for how long both are kept (#377). */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';

import { getPrincipal, requireRole, requireScopeOnPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { AskedQuestions, QuestionsQuery } from '../store/asked-questions.js';

import { askedBy } from './_internal/asked-by.js';
import { readJsonBody } from './_internal/helpers.js';

const DEFAULT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RETENTION_DAYS = 365;

const Settings = z.object({ retention_days: z.number().int().min(0).max(MAX_RETENTION_DAYS) }).strict();
const Feedback = z.object({ helpful: z.boolean() }).strict();
const Query = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  helpful: z.enum(['true', 'false']).optional(),
});
const Unanswered = z.object({
  question: z.string(), times_asked: z.number().int(), people: z.number().int(),
  first_asked_at: z.string(), last_asked_at: z.string(), collection_ids: z.array(z.string()),
});
const Rated = z.object({
  answer_id: z.string(), question: z.string(), answer: z.string(), helpful: z.boolean(),
  document_ids: z.array(z.string()), asked_at: z.string(), rated_at: z.string(),
});

const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { 'application/json': { schema } } });
const refused = json('The request is not valid', z.object({ error: z.string() }));
const secured = { security: [{ bearerAuth: [] }], tags: ['questions'] };
const window = { since: z.string().optional().openapi({ description: `ISO-8601. The last ${String(DEFAULT_DAYS)} days when absent.` }), limit: z.string().optional() };

const routes = [
  createRoute({
    ...secured, method: 'get', path: '/v1/questions/unanswered', request: { query: z.object(window) },
    responses: { 200: json('The questions that the documents did not answer. Those with the same words are one, and the ones that most people asked come first.', z.object({ items: z.array(Unanswered) })), 422: refused },
  }),
  createRoute({
    ...secured, method: 'get', path: '/v1/questions/rated', request: { query: z.object({ ...window, helpful: z.enum(['true', 'false']).optional() }) },
    responses: { 200: json('The answers that a reader rated, with the documents that they cite.', z.object({ items: z.array(Rated) })), 422: refused },
  }),
  createRoute({
    ...secured, method: 'get', path: '/v1/questions/settings',
    responses: { 200: json('For how many days the questions are kept. 0, the default, keeps none.', Settings) },
  }),
  createRoute({
    ...secured, method: 'put', path: '/v1/questions/settings', request: { body: { content: { 'application/json': { schema: Settings } } } },
    responses: { 200: json('The new setting. What is older than it was removed.', Settings), 422: refused },
  }),
  createRoute({
    ...secured, method: 'post', path: '/v1/answers/{id}/feedback', request: { params: z.object({ id: z.string() }), body: { content: { 'application/json': { schema: Feedback } } } },
    responses: { 204: { description: 'Kept' }, 404: json('Not an answer to this person, or it was not kept', z.object({ error: z.string() })), 422: refused },
  }),
];

export function registerQuestionsRoutes(app: OpenAPIHono, questions: AskedQuestions | undefined): void {
  for (const route of routes) app.openAPIRegistry.registerPath(route);
  if (questions === undefined) return;

  const list = async (
    c: Context,
    read: (workspaceId: string, query: QuestionsQuery, helpful: boolean | undefined) => Promise<readonly unknown[]>,
  ): Promise<Response> => {
    const parsed = Query.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return jsonErr(c, 422, { error: 'invalid_request', detail: issue?.message ?? 'validation failed', path: issue?.path.join('.') ?? '' });
    }
    const { since, limit, helpful } = parsed.data;
    const from = since === undefined ? new Date(Date.now() - DEFAULT_DAYS * DAY_MS) : new Date(since);
    return c.json({ items: await read(getPrincipal(c).workspaceId, { since: from, limit }, helpful === undefined ? undefined : helpful === 'true') });
  };

  // What the others asked is for the people in charge.
  app.get('/v1/questions/unanswered', requireScopeOnPrincipal('rag:read'), requireRole('admin'), (c) =>
    list(c, (workspaceId, query) => questions.unanswered(workspaceId, query)));
  app.get('/v1/questions/rated', requireScopeOnPrincipal('rag:read'), requireRole('admin'), (c) =>
    list(c, (workspaceId, query, helpful) => questions.rated(workspaceId, helpful, query)));

  app.get('/v1/questions/settings', requireScopeOnPrincipal('rag:read'), async (c) =>
    c.json({ retention_days: await questions.retentionDays(getPrincipal(c).workspaceId) }));
  app.put('/v1/questions/settings', requireScopeOnPrincipal('rag:write'), requireRole('admin'), async (c) => {
    const parsed = Settings.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return jsonErr(c, 422, { error: 'invalid_settings', message: `retention_days is a whole number from 0 to ${String(MAX_RETENTION_DAYS)}` });
    }
    await questions.setRetentionDays(getPrincipal(c).workspaceId, parsed.data.retention_days);
    return c.json(parsed.data);
  });

  app.post('/v1/answers/:id/feedback', requireScopeOnPrincipal('rag:read'), async (c) => {
    const parsed = Feedback.safeParse(await readJsonBody(c));
    if (!parsed.success) return jsonErr(c, 422, { error: 'invalid_feedback', message: 'helpful is true or false' });
    const principal = getPrincipal(c);
    const kept = await questions.rate(principal.workspaceId, askedBy(principal), c.req.param('id'), parsed.data.helpful);
    return kept ? c.body(null, 204) : jsonErr(c, 404, { error: 'answer_not_found' });
  });
}
