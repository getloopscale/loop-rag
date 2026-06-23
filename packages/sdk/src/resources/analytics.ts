/** Analytics resource (`GET /v1/analytics`) — M5 privacy-first query analytics. */
import { APIResource } from '../resource.js';
import type { AnalyticsQuery, AnalyticsSummary } from '../types.js';

export class Analytics extends APIResource {
  /** Live aggregate query metrics for the caller workspace (admin-only).
   * Optional `since` (ISO-8601) bounds the window; defaults server-side to 7d. */
  summary(query?: AnalyticsQuery): Promise<AnalyticsSummary> {
    const opts = query?.since !== undefined ? { query: { since: query.since } } : {};
    return this.client.get<AnalyticsSummary>('/v1/analytics', opts);
  }
}
