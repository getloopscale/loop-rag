/**
 * M3 crag-web-fallback T2.1 — shared WebSearch selection helper.
 * Mirrors `query-rewriter-selection.ts` / `grader-selection.ts` at the role level.
 *
 * Selection rule (ADR D5 — fail-closed):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else: a Tavily-backed web search when `LOOPKNOWLEDGE_TAVILY_API_KEY` is set.
 *   3. Else: `undefined` — the pipeline's web fallback is a no-op (fail-closed to corpus).
 *
 * Pure selection, no side-effects. The Tavily adapter uses native `fetch`
 * (zero new deps, ADR D2).
 */
import { createTavilyWebSearch } from 'looprag/web-search';
import type { WebSearch, WebSearchLogger } from 'looprag/web-search';

import type { Logger } from '../shared/logger.js';

export interface SelectWebSearchOptions {
  /** Explicit WebSearch injection (test seam). Wins over the default. */
  readonly explicit?: WebSearch;
  /** Environment carrying `LOOPKNOWLEDGE_TAVILY_API_KEY` (+ optional base URL). */
  readonly env?: Record<string, string | undefined>;
  /** App logger — adapted so a web-fallback outage is logged (ADR D4). */
  readonly logger?: Logger;
}

/** Adapt the api `Logger` (obj-first) to the core `WebSearchLogger` (msg-first). */
function toWebSearchLogger(logger: Logger): WebSearchLogger {
  return { warn: (message, meta) => logger.warn(meta ?? {}, message) };
}

export function selectWebSearch(opts: SelectWebSearchOptions = {}): WebSearch | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? {};
  const apiKey = env['LOOPKNOWLEDGE_TAVILY_API_KEY'];
  if (apiKey === undefined || apiKey === '') return undefined;
  const baseUrl = env['LOOPKNOWLEDGE_TAVILY_BASE_URL'];
  const logger = opts.logger !== undefined ? toWebSearchLogger(opts.logger) : undefined;
  return createTavilyWebSearch({
    apiKey,
    ...(baseUrl !== undefined && baseUrl !== '' ? { baseUrl } : {}),
    ...(logger !== undefined ? { logger } : {}),
  });
}
