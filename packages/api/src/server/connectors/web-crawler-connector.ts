/**
 * M16 connector (T3.1) — the Web-crawler connector (the no-auth axis).
 *
 * Implements the domain `Connector` port over the `PageFetcher` + `RobotsChecker`
 * ports (DIP, hermetic-testable). The crawl happens INSIDE `discover()` (a page's
 * HTML must be fetched to find its links): a bounded FIFO-BFS from the seed within
 * the same host (`maxDepth` + `maxPages`), caching each page's extracted text so
 * `fetch(ref)` is a single-shot cache hit. `external_id = normalized URL`. Change
 * detection is delegated to the `resolveIngest` sha256 dedup (`nextCursor=''`, a full
 * bounded re-crawl — ADR-2, s3-connector precedent). Object-scoped failures (a 404 /
 * non-HTML / robots-disallowed / SSRF-blocked link) are per-source skips
 * (`SourceUnavailableError`) — one bad page never poisons the sweep.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md § 1
 */
import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';
import { htmlToMarkdown, linksInHtml } from 'looprag-core/loaders';

import { FileParseError } from '../ingest/file-to-text.js';

import { SourceUnavailableError } from './connector-sync.js';
import { SsrfBlockedError } from './ssrf-guard.js';
import { PageTooLargeError, TooManyRedirectsError, type PageFetcher, type RobotsChecker } from './web-page-fetcher.js';

/** Per-connection crawl config (parsed from the plaintext credential blob). */
export interface WebCrawlConfig {
  readonly seedUrl: string;
  readonly maxDepth: number;
  readonly maxPages: number;
}

export interface WebCrawlerDeps {
  readonly fetcher: PageFetcher;
  /**
   * Build the robots.txt policy for an origin — async because it fetches
   * `/robots.txt` (through the SSRF-guarded fetcher). Resolved once at discover-time.
   */
  readonly robotsFor: (origin: string) => Promise<RobotsChecker>;
  /**
   * Optional structured-log hook for skip events (an SSRF-blocked link, a robots
   * disallow, an unavailable/oversized page) — the load-bearing SSRF control must be
   * auditable. Defaults to a no-op.
   */
  readonly onSkip?: (event: { reason: string; url: string }) => void;
}

/** An object-scoped fetch failure that skips ONE page (the sweep continues). */
/** The site answered, and not with the page. */
class PageStatusError extends Error {
  override readonly name = 'PageStatusError';
  constructor(url: string, readonly status: number) {
    super(`${url} answered ${String(status)}`);
  }
}

const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

function isPerSourceSkip(err: unknown): boolean {
  return (
    err instanceof SourceUnavailableError ||
    err instanceof SsrfBlockedError ||
    err instanceof PageTooLargeError ||
    err instanceof TooManyRedirectsError ||
    // a DNS-resolution failure of a discovered link (assertPublicUrl → resolver reject)
    // or a per-request timeout (AbortError) is a per-page skip, not a whole-run failure.
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError' ||
      (typeof (err as { code?: unknown }).code === 'string')))
  );
}

/** Parse + validate the plaintext crawl config stored on a `web` connection. */
export function parseWebConfig(json: string): WebCrawlConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('malformed web crawl config JSON');
  }
  if (raw === null || typeof raw !== 'object') {
    throw new Error('web crawl config is not an object');
  }
  const r = raw as Record<string, unknown>;
  if (typeof r['seedUrl'] !== 'string' || r['seedUrl'] === '') {
    throw new Error('web crawl config missing seedUrl');
  }
  // Re-clamp the bounds at the AUTHORITATIVE sync-time boundary (belt-and-suspenders —
  // the connect route already clamps, but a future write path / manual DB edit must
  // not produce an unbounded crawl). SEC-04.
  const clamp = (v: unknown, def: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.min(max, Math.floor(v))) : def;
  return {
    seedUrl: r['seedUrl'],
    maxDepth: clamp(r['maxDepth'], 2, WEB_MAX_DEPTH_CAP),
    maxPages: clamp(r['maxPages'], 50, WEB_MAX_PAGES_CAP),
  };
}

/** Hard ceilings on the crawl bounds (mirror the connect-route clamps). */
const WEB_MAX_DEPTH_CAP = 5;
const WEB_MAX_PAGES_CAP = 500;

/**
 * Normalize a URL for the visited-set key + `external_id`: lowercase host, strip the
 * fragment, drop a default port, and collapse a trailing slash on a non-root path.
 * (Aggressive query-param dedup is a documented follow-up.)
 */
export function normalizeUrl(raw: string, base?: string): string {
  const u = base !== undefined ? new URL(raw, base) : new URL(raw);
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
    u.port = '';
  }
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.slice(0, -1);
  }
  return u.href;
}

function titleOf(html: string, fallbackUrl: string): string {
  const m = /<title>([^<]*)<\/title>/i.exec(html);
  const t = m?.[1]?.trim();
  return t !== undefined && t !== '' ? t : fallbackUrl;
}

export function createWebCrawlerConnector(config: WebCrawlConfig, deps: WebCrawlerDeps): Connector {
  const seedNorm = normalizeUrl(config.seedUrl);
  const seedHost = new URL(seedNorm).hostname;
  // Cache each crawled page's extracted text so `fetch(ref)` is a single-shot hit.
  const pageCache = new Map<string, string>();
  let reachedLimit = false;

  const onSkip = deps.onSkip ?? ((): void => undefined);

  async function* crawl(): AsyncIterable<SourceRef> {
    // Fetch + parse the origin's robots.txt once at the start of the sweep.
    const robots = await deps.robotsFor(new URL(seedNorm).origin);
    const frontier: { url: string; depth: number }[] = [{ url: seedNorm, depth: 0 }];
    const visited = new Set<string>([seedNorm]);

    while (frontier.length > 0) {
      const { url, depth } = frontier.shift()!;
      const isSeed = depth === 0;

      // robots.txt gate. A disallowed LINK is skipped; a disallowed SEED fails the run
      // fail-closed (the connection has nothing it may crawl).
      if (!robots.isAllowed(url)) {
        onSkip({ reason: 'robots_disallowed', url });
        if (isSeed) throw new Error(`web crawl seed disallowed by robots.txt: ${url}`);
        continue;
      }

      let page;
      try {
        page = await deps.fetcher.fetchPage(url);
      } catch (err) {
        // An object-scoped failure (404 / timeout / SSRF-blocked link / oversized /
        // too-many-redirects / DNS failure) skips ONE page — UNLESS it is the seed,
        // which fails the whole run fail-closed (the cursor is not advanced).
        if (isPerSourceSkip(err)) {
          const reason = err instanceof SsrfBlockedError ? 'ssrf_blocked' : 'page_unavailable';
          onSkip({ reason, url });
          if (isSeed) throw err; // seed failure → fail-closed at the sync layer
          // A link to a private address is not a page of the site.
          if (!(err instanceof SsrfBlockedError)) yield { externalId: url, name: url, mimeType: 'text/html', error: toError(err) };
          continue;
        }
        throw err; // connection-scoped failure → fail-closed at the sync layer
      }
      if (page === null || page.status < 200 || page.status >= 300) {
        onSkip({ reason: page === null ? 'non_html' : `http_${page.status}`, url });
        if (isSeed) throw new SourceUnavailableError(url); // seed unavailable → fail-closed
        if (page?.status === 404 || page?.status === 410) yield { externalId: url, name: url, mimeType: 'text/html', removed: true };
        else if (page !== null) yield { externalId: url, name: url, mimeType: 'text/html', error: new PageStatusError(url, page.status) };
        continue;
      }

      let text: string;
      try {
        text = htmlToMarkdown(page.body, { page: true });
      } catch (err) {
        // HTML nested so deep that the parser gives up on it. One such page does not stop the crawl.
        onSkip({ reason: 'page_unreadable', url });
        if (isSeed) throw err;
        yield { externalId: url, name: url, mimeType: 'text/html', error: new FileParseError('the page is nested too deep', err) };
        continue;
      }
      pageCache.set(url, text);
      yield {
        externalId: url,
        name: titleOf(page.body, url),
        mimeType: 'text/html',
        origin: { url },
        ...(page.lastModified !== undefined ? { modifiedTime: page.lastModified } : {}),
        removed: false,
      };

      // Enqueue same-host, in-budget, not-yet-visited links (marked at enqueue).
      if (depth + 1 <= config.maxDepth) {
        for (const href of linksInHtml(page.body)) {
          let norm: string;
          try {
            norm = normalizeUrl(href, url);
          } catch {
            continue; // malformed href
          }
          if (new URL(norm).hostname !== seedHost) continue; // off-host
          if (visited.has(norm)) continue;
          if (visited.size >= config.maxPages) {
            reachedLimit = true;
            break;
          }
          visited.add(norm);
          frontier.push({ url: norm, depth: depth + 1 });
        }
      }
    }
  }

  return {
    providerId: 'web',

    discover(): Promise<DiscoverResult> {
      // A fresh crawl per run (cursor ignored — full bounded re-crawl); sha-dedup
      // makes unchanged pages cheap (ADR-2).
      pageCache.clear();
      reachedLimit = false;
      // Past the limit there can be pages that the crawl did not get to.
      return Promise.resolve({ sources: crawl(), nextCursor: '', isComplete: () => !reachedLimit });
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const cached = pageCache.get(ref.externalId);
      if (cached === undefined) {
        // Not in this crawl: an item that failed before, or one that the crawl no longer finds.
        const page = await deps.fetcher.fetchPage(ref.externalId);
        if (page === null) throw new SourceUnavailableError(ref.externalId);
        if (page.status < 200 || page.status >= 300) throw new PageStatusError(ref.externalId, page.status);
        return { text: htmlToMarkdown(page.body, { page: true }), mimeType: 'text/html' };
      }
      // Evict on read: the streaming discover→fetch interleave consumes each page
      // exactly once, so steady-state memory is O(1) page, not O(maxPages) (ARCH-01).
      pageCache.delete(ref.externalId);
      return { text: cached, mimeType: 'text/html' };
    },
  };
}
