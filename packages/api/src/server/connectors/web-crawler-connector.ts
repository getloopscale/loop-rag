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
} from '@usetheo/rag/connectors';
import type { Root, RootContent } from 'hast';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

import { fileToText } from '../ingest/file-to-text.js';

import { SourceUnavailableError } from './connector-sync.js';
import { SsrfBlockedError } from './ssrf-guard.js';
import type { PageFetcher, RobotsChecker } from './web-page-fetcher.js';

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
  return {
    seedUrl: r['seedUrl'],
    maxDepth: typeof r['maxDepth'] === 'number' ? r['maxDepth'] : 2,
    maxPages: typeof r['maxPages'] === 'number' ? r['maxPages'] : 50,
  };
}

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

/** Extract in-document anchor hrefs from HTML (reuses the rehype/hast parse). */
function extractLinks(html: string): string[] {
  let tree: Root;
  try {
    tree = unified().use(rehypeParse, { fragment: false }).parse(html);
  } catch {
    return []; // an unparseable page yields no links (its text still ingests)
  }
  const hrefs: string[] = [];
  visit(tree, 'element', (node: RootContent) => {
    if (node.type === 'element' && node.tagName === 'a') {
      const href = node.properties?.['href'];
      if (typeof href === 'string' && href !== '') hrefs.push(href);
    }
  });
  return hrefs;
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

  async function* crawl(): AsyncIterable<SourceRef> {
    // Fetch + parse the origin's robots.txt once at the start of the sweep.
    const robots = await deps.robotsFor(new URL(seedNorm).origin);
    const frontier: { url: string; depth: number }[] = [{ url: seedNorm, depth: 0 }];
    const visited = new Set<string>([seedNorm]);

    while (frontier.length > 0) {
      const { url, depth } = frontier.shift()!;

      // robots.txt gate (skip a disallowed URL — not an error).
      if (!robots.isAllowed(url)) continue;

      let page;
      try {
        page = await deps.fetcher.fetchPage(url);
      } catch (err) {
        // A per-page failure (404 / timeout / SSRF-blocked link / oversized) → skip.
        if (err instanceof SourceUnavailableError || err instanceof SsrfBlockedError) continue;
        throw err; // connection-scoped failure → fail-closed at the sync layer
      }
      if (page === null || page.status < 200 || page.status >= 300) continue; // non-HTML / non-2xx → skip

      const text = await fileToText(Buffer.from(page.body, 'utf-8'), 'text/html', url);
      pageCache.set(url, text);
      yield {
        externalId: url,
        name: titleOf(page.body, url),
        mimeType: 'text/html',
        ...(page.lastModified !== undefined ? { modifiedTime: page.lastModified } : {}),
        removed: false,
      };

      // Enqueue same-host, in-budget, not-yet-visited links (marked at enqueue).
      if (depth + 1 <= config.maxDepth) {
        for (const href of extractLinks(page.body)) {
          if (visited.size >= config.maxPages) break;
          let norm: string;
          try {
            norm = normalizeUrl(href, url);
          } catch {
            continue; // malformed href
          }
          if (new URL(norm).hostname !== seedHost) continue; // off-host
          if (visited.has(norm)) continue;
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
      return Promise.resolve({ sources: crawl(), nextCursor: '' });
    },

    fetch(ref: SourceRef): Promise<SourceContent> {
      const cached = pageCache.get(ref.externalId);
      if (cached === undefined) {
        // The page was not in this sweep's cache (should not happen in the streaming
        // discover→fetch interleave) — surface a typed skip rather than a silent empty.
        throw new SourceUnavailableError(ref.externalId);
      }
      return Promise.resolve({ text: cached, mimeType: 'text/html' });
    },
  };
}
