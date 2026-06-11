/**
 * r4-api-rate-limiting T1.1 — in-memory sliding-window rate limiter.
 *
 * Per ADR D1: simple Map<key, {count, windowStart}> with 60s window.
 * Per ADR D2: key = Bearer token (when auth enabled) OR client IP.
 */
import type { MiddlewareHandler } from 'hono';

export interface SlidingWindowCounter {
  check(key: string): boolean;
  retryAfterSeconds(key: string): number;
}

interface WindowEntry {
  count: number;
  windowStart: number;
}

const WINDOW_MS = 60_000;

export function createSlidingWindowCounter(rpm: number): SlidingWindowCounter {
  const windows = new Map<string, WindowEntry>();

  function getOrReset(key: string, now: number): WindowEntry {
    const entry = windows.get(key);
    if (entry === undefined || now - entry.windowStart >= WINDOW_MS) {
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

const RATE_EXEMPT_PATHS = new Set(['/v1/healthz', '/v1/openapi.json']);

export interface RateLimitOptions {
  readonly rpm?: number | undefined;
}

function extractRateLimitKey(authHeader: string | undefined, remoteAddr: string | undefined): string {
  if (authHeader !== undefined) {
    const match = /^bearer\s+(.+)$/i.exec(authHeader);
    if (match !== null) return `bearer:${match[1]}`;
  }
  return `ip:${remoteAddr ?? 'anonymous'}`;
}

export function rateLimitMiddleware(opts: RateLimitOptions = {}): MiddlewareHandler {
  const envRpm = Number.parseInt(process.env['LOOPKNOWLEDGE_RATE_LIMIT_RPM'] ?? '60', 10);
  const rpm = opts.rpm ?? (Number.isFinite(envRpm) ? envRpm : 60);
  const counter = createSlidingWindowCounter(rpm);

  return async (c, next): Promise<void | Response> => {
    if (RATE_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    // Use socket remote address by default. Only trust X-Forwarded-For when
    // LOOPKNOWLEDGE_TRUSTED_PROXY is set (code review finding #8 — spoofable header).
    const socketAddr = (c.env as Record<string, unknown>)?.['incoming']
      ? ((c.env as Record<string, { socket?: { remoteAddress?: string } }>)['incoming']?.socket?.remoteAddress)
      : undefined;
    const trustedProxy = process.env['LOOPKNOWLEDGE_TRUSTED_PROXY'];
    const clientIp = trustedProxy !== undefined
      ? (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? socketAddr ?? 'unknown')
      : (socketAddr ?? 'unknown');
    const key = extractRateLimitKey(
      c.req.header('authorization'),
      clientIp,
    );

    if (!counter.check(key)) {
      c.header('Retry-After', String(counter.retryAfterSeconds(key)));
      return c.json({ error: 'rate_limit_exceeded', message: 'Too many requests' }, 429);
    }

    await next();
  };
}
