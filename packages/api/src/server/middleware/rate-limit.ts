/**
 * Limits the requests of each caller per minute. The count is in Postgres, shared by every API
 * process, and in memory when there is no database.
 *
 * Requests that call a model have a limit of their own, so browsing does not use up the answers
 * and asking does not block the pages.
 */
import { createHash } from 'node:crypto';

import type { Context, MiddlewareHandler } from 'hono';

import { ACT_FOR_USER_SCOPE } from '../auth/scope-hierarchy.js';
import { createJsonLogger, type Logger } from '../shared/logger.js';
import type { RateLimitCounts, RequestKind } from '../store/rate-limit-counts.js';

import { AUTH_EXEMPT_PATHS, getPrincipal, peekPrincipal } from './auth.js';

export interface SlidingWindowCounter {
  check(key: string): boolean;
  retryAfterSeconds(key: string): number;
}

interface WindowEntry {
  count: number;
  windowStart: number;
}

const WINDOW_MS = 60_000;
/** Max entries before oldest are evicted. Prevents unbounded growth under unique-key traffic (finding #210). */
const MAX_BUCKETS = Number(process.env['LOOPRAG_RATE_LIMIT_MAX_BUCKETS'] ?? 10_000);

export function createSlidingWindowCounter(rpm: number, maxBuckets = MAX_BUCKETS): SlidingWindowCounter {
  const windows = new Map<string, WindowEntry>();

  /** Evict expired entries first; if still at cap, drop oldest by insertion order (making room for 1 new entry). */
  function evictIfNeeded(now: number): void {
    if (windows.size < maxBuckets) return;
    // Pass 1: remove expired windows (cheap — O(n) but n is bounded by maxBuckets+1)
    for (const [k, v] of windows) {
      if (now - v.windowStart >= WINDOW_MS) windows.delete(k);
    }
    // Pass 2: if still at/over cap, delete oldest by Map insertion order to make room
    if (windows.size >= maxBuckets) {
      const excess = windows.size - maxBuckets + 1;
      let deleted = 0;
      for (const k of windows.keys()) {
        if (deleted >= excess) break;
        windows.delete(k);
        deleted++;
      }
    }
  }

  function getOrReset(key: string, now: number): WindowEntry {
    const entry = windows.get(key);
    if (entry === undefined || now - entry.windowStart >= WINDOW_MS) {
      evictIfNeeded(now);
      const fresh = { count: 0, windowStart: now };
      windows.set(key, fresh);
      return fresh;
    }
    return entry;
  }

  return {
    check(key: string): boolean {
      const now = Date.now();
      const entry = getOrReset(key, now);
      if (entry.count >= rpm) return false;
      entry.count++;
      return true;
    },
    retryAfterSeconds(key: string): number {
      const now = Date.now();
      const entry = windows.get(key);
      if (entry === undefined) return 0;
      const remaining = WINDOW_MS - (now - entry.windowStart);
      return Math.max(1, Math.ceil(remaining / 1000));
    },
  };
}

const MODEL_CALLS = new Set(['/v1/answers', '/v1/answers/stream', '/v1/retrievals']);
const DEFAULT_RPM = 300;
const DEFAULT_MODEL_RPM = 60;

/** The person a platform credential acts for. The LoopScale edge removes it from client requests. */
export const USER_HEADER = 'x-loopscale-user-id';

export interface RateLimitOptions {
  /** Requests per minute for each caller. Also the limit of model calls when `modelRpm` is not given. */
  readonly rpm?: number | undefined;
  readonly modelRpm?: number | undefined;
  /** Where the counts are kept. In the memory of the process when not given. */
  readonly counts?: RateLimitCounts | undefined;
  readonly logger?: Logger | undefined;
}

function limitFromEnv(name: string): number | undefined {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) ? value : undefined;
}

/** Hashed, because the count is stored and a credential or a user id must not be. */
function callerOf(c: Context): string {
  const user = c.req.header(USER_HEADER)?.trim();
  // Only a credential the platform minted for it may say who it acts for. For any other the
  // header is ignored, or a caller would get a new count with each name it makes up.
  if (user && peekPrincipal(c)?.scopes.includes(ACT_FOR_USER_SCOPE)) return hash(`user:${user}`);
  const token = /^bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
  return hash(token === undefined ? `ip:${clientIp(c)}` : `bearer:${token}`);
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

function clientIp(c: Context): string {
  // Use socket remote address by default. Only trust X-Forwarded-For when
  // LOOPRAG_TRUSTED_PROXY is set (code review finding #8 — spoofable header).
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const socketAddr = env?.incoming?.socket?.remoteAddress ?? 'unknown';
  if (process.env['LOOPRAG_TRUSTED_PROXY'] === undefined) return socketAddr;
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? socketAddr;
}

export function rateLimitMiddleware(opts: RateLimitOptions = {}): MiddlewareHandler {
  const rpm = opts.rpm ?? limitFromEnv('LOOPRAG_RATE_LIMIT_RPM');
  const limits: Record<RequestKind, number> = {
    request: rpm ?? DEFAULT_RPM,
    model_call: opts.modelRpm ?? limitFromEnv('LOOPRAG_RATE_LIMIT_MODEL_RPM') ?? rpm ?? DEFAULT_MODEL_RPM,
  };
  const inMemory = {
    request: createSlidingWindowCounter(limits.request),
    model_call: createSlidingWindowCounter(limits.model_call),
  };
  const logger = opts.logger ?? createJsonLogger();

  /** Seconds to wait, or null when the request may go on. */
  async function refusedFor(workspaceId: string, caller: string, kind: RequestKind): Promise<number | null> {
    if (opts.counts !== undefined) {
      try {
        const { count, secondsLeft } = await opts.counts.add(workspaceId, caller, kind);
        return count > limits[kind] ? secondsLeft : null;
      } catch (err) {
        // A request is not refused because it could not be counted. This process counts it alone.
        logger.error({ error_message: err instanceof Error ? err.message : String(err) }, 'rate_limit_count_failed');
      }
    }
    const key = `${workspaceId}:${caller}`;
    return inMemory[kind].check(key) ? null : inMemory[kind].retryAfterSeconds(key);
  }

  return async (c, next): Promise<void | Response> => {
    if (AUTH_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }
    const kind: RequestKind = MODEL_CALLS.has(c.req.path) ? 'model_call' : 'request';
    const wait = await refusedFor(getPrincipal(c).workspaceId, callerOf(c), kind);
    if (wait !== null) {
      c.header('Retry-After', String(wait));
      return c.json({ error: 'rate_limit_exceeded', message: 'Too many requests' }, 429);
    }
    await next();
  };
}
