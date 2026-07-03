/**
 * Tavily web-search adapter (M3 crag-web-fallback, ADR D2/D4/D6).
 *
 * Satisfies the `WebSearch` port using the Tavily search API via NATIVE `fetch`
 * (Node ≥20) — ZERO new runtime dependency (ADR D2, Unbreakable Rule 9). Maps
 * each `{content,url}` result to a `ScoredChunk` (ADR D6) and FAILS SOFT to `[]`
 * on every failure path (timeout / 5xx / rate-limit / bad-json / empty /
 * pre-aborted), borrowing r2r's production posture (ADR D4). The HTTP client is
 * injectable (`fetchImpl`) so tests never touch the network.
 */
import { z } from 'zod';

import { makeId } from '../../contract/_shared/id.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import type { WebSearch, WebSearchOptions } from './types.js';

/** Cap on a single web result's text — mirrors r2r's 100k truncation. */
const MAX_CONTENT_CHARS = 100_000;
/** Default request timeout (ms) — bounded well under typical answer SLAs (Q1). */
const DEFAULT_TIMEOUT_MS = 8_000;
/** Default number of results to request. */
const DEFAULT_MAX_RESULTS = 6;

/** Minimal structural logger (DIP — the api boundary passes its own logger;
 * core carries no logger dependency). A missing logger means silent fail-soft. */
export interface WebSearchLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

/** Config for the Tavily adapter. `fetchImpl` defaults to the global `fetch`. */
export interface TavilyWebSearchConfig {
  readonly apiKey: string;
  /** Tavily REST root. Default: `https://api.tavily.com`. */
  readonly baseUrl?: string;
  /** Per-request timeout in ms. Default: 8000. */
  readonly timeoutMs?: number;
  /** Injectable fetch (DIP for the HTTP boundary; tests pass a fake). */
  readonly fetchImpl?: typeof fetch;
  /** Optional logger so a web-fallback OUTAGE is observable (ADR D4) — distinct
   * from a benign corpus-hit. The API key is NEVER included in the log payload. */
  readonly logger?: WebSearchLogger;
}

/** One Tavily search result we consume — extra fields are ignored. */
const ResultSchema = z.object({ content: z.string(), url: z.string() });

/** Map a valid result to a ScoredChunk (ADR D6). `rank` yields a descending
 * synthetic score so earlier results sort first. */
function toScoredChunk(result: { content: string; url: string }, rank: number): ScoredChunk {
  const text =
    result.content.length > MAX_CONTENT_CHARS
      ? `${result.content.slice(0, MAX_CONTENT_CHARS)}...FURTHER CONTENT TRUNCATED...`
      : result.content;
  return {
    id: makeId('chk'),
    text,
    score: Math.max(0, 1 - rank * 0.01),
    index: -1,
    metadata: { source: 'web', url: result.url },
    document_id: 'web',
    document_name: result.url,
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

/** Merge a caller AbortSignal with a timeout signal (whichever fires first). */
function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (signal !== undefined) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const clear = (): void => {
    clearTimeout(timer);
    if (signal !== undefined) signal.removeEventListener('abort', onAbort);
  };
  return { signal: controller.signal, clear };
}

/**
 * Build a `WebSearch` backed by Tavily. NEVER throws from `search` — every
 * failure path resolves to `[]` (ADR D4).
 */
export function createTavilyWebSearch(config: TavilyWebSearchConfig): WebSearch {
  const baseUrl = (config.baseUrl ?? 'https://api.tavily.com').replace(/\/+$/, '');
  const doFetch = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async search(query: string, opts?: WebSearchOptions): Promise<ScoredChunk[]> {
      // EC/negative: a pre-aborted caller signal → no request, fail-soft.
      if (opts?.signal?.aborted === true) return [];

      const { signal, clear } = withTimeout(opts?.signal, timeoutMs);
      try {
        const response = await doFetch(`${baseUrl}/search`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            api_key: config.apiKey,
            query,
            max_results: opts?.maxResults ?? DEFAULT_MAX_RESULTS,
            search_depth: opts?.searchDepth ?? 'advanced',
          }),
          signal,
        });

        // 5xx / 429 / any non-2xx → fail-soft (never leak the key in the log).
        // Logged so a Tavily OUTAGE is distinguishable from a benign corpus-hit
        // (ADR D4); the branch still degrades to corpus.
        if (!response.ok) {
          config.logger?.warn('tavily web search: upstream non-2xx — falling back to corpus', {
            status: response.status,
          });
          return [];
        }

        const body: unknown = await response.json();
        const results = (body as { results?: unknown }).results;
        if (!Array.isArray(results)) {
          config.logger?.warn('tavily web search: response missing results array — falling back to corpus');
          return [];
        }

        // EC-3: validate PER-RESULT and keep the valid ones; one malformed
        // result must NOT drop the whole batch.
        const chunks: ScoredChunk[] = [];
        for (const raw of results) {
          const parsed = ResultSchema.safeParse(raw);
          if (parsed.success) chunks.push(toScoredChunk(parsed.data, chunks.length));
        }
        return chunks;
      } catch (err) {
        // timeout / network / abort / non-JSON → fail-soft to corpus. Logged so
        // an outage is visible (ADR D4); the message never carries the key.
        config.logger?.warn('tavily web search: request failed — falling back to corpus', {
          error: err instanceof Error ? err.message : String(err),
        });
        return [];
      } finally {
        clear();
      }
    },
  };
}
