/**
 * Open Knowledge Format (OKF v0.1) frontmatter parser — theo-rag M24.
 *
 * Splits a wiki page's markdown into (a) the parsed OKF frontmatter and (b) the
 * frontmatter-stripped body. Convention (OKF / Jekyll / Obsidian): a `---` YAML fence is
 * frontmatter ONLY when it opens the first non-whitespace bytes of the document; a `---`
 * anywhere else is a body horizontal rule. `type` is the only required OKF field (default
 * `concept`). Parsing is SAFE by construction, not by convention: it routes through
 * `parseYamlSafely`, the repository's only sanctioned YAML entrypoint, whose signature has
 * no `schema` parameter to get wrong (issue #128, ADR D3). This module owns the
 * fail-closed policy the facade deliberately does not: any malformed / oversized / unsafe
 * frontmatter degrades to `{ type: 'concept' }` with the ORIGINAL body preserved, never a
 * throw. Zero LLM.
 */
import { parseYamlSafely } from '../yaml/safe-yaml.js';

import { normalizeOkfPath } from './okf-path.js';

export interface OkfFrontmatter {
  /** The only required OKF field; defaults to `concept`. */
  type: string;
  title?: string;
  description?: string;
  tags?: string[];
  timestamp?: string;
  /** M26 — virtual-tree location (normalized, traversal-safe). */
  path?: string;
  categories?: string[];
}

export interface ParsedOkf {
  readonly okf: OkfFrontmatter;
  /** The body with the frontmatter fence stripped (what gets chunked/embedded). */
  readonly content: string;
}

const DEFAULT_TYPE = 'concept';
/** Frontmatter block byte cap — a parser-DoS guard on untrusted tenant input. */
const MAX_FRONTMATTER_BYTES = 16 * 1024;

export function parseOkfFrontmatter(body: string): ParsedOkf {
  const fallback: ParsedOkf = { okf: { type: DEFAULT_TYPE }, content: body };

  // Frontmatter only when the first non-whitespace bytes open a `---` fence.
  const lead = body.match(/^\s*/)?.[0].length ?? 0;
  if (!body.startsWith('---', lead)) return fallback;
  const afterOpen = lead + 3;
  // The opening `---` must be its own line (followed by a newline).
  if (body[afterOpen] !== '\n' && body.slice(afterOpen, afterOpen + 2) !== '\r\n') return fallback;

  const rest = body.slice(afterOpen).replace(/^\r?\n/, '');
  // Closing fence: a line that is exactly `---` (optional trailing spaces).
  const close = rest.match(/\r?\n---[ \t]*(\r?\n|$)/);
  if (close === null || close.index === undefined) return fallback;

  const fmText = rest.slice(0, close.index);
  if (Buffer.byteLength(fmText, 'utf8') > MAX_FRONTMATTER_BYTES) return fallback;
  const content = rest.slice(close.index + close[0].length);

  let parsed: unknown;
  try {
    parsed = parseYamlSafely(fmText);
  } catch {
    return fallback;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;

  const m = parsed as Record<string, unknown>;
  const okf: OkfFrontmatter = {
    type:
      typeof m['type'] === 'string' && m['type'].trim() !== ''
        ? m['type']
        : DEFAULT_TYPE,
  };
  if (typeof m['title'] === 'string') okf.title = m['title'];
  if (typeof m['description'] === 'string') okf.description = m['description'];
  if (typeof m['timestamp'] === 'string') okf.timestamp = m['timestamp'];
  const tags = m['tags'];
  if (Array.isArray(tags)) {
    const clean = tags.filter((t): t is string => typeof t === 'string');
    if (clean.length > 0) okf.tags = clean;
  }
  // M26 — virtual-tree location. Path is normalized traversal-safe at parse time (defense in depth).
  if (typeof m['path'] === 'string') {
    const np = normalizeOkfPath(m['path']);
    if (np !== '') okf.path = np;
  }
  const cats = m['categories'];
  if (Array.isArray(cats)) {
    const cc = cats.filter((t): t is string => typeof t === 'string');
    if (cc.length > 0) okf.categories = cc;
  }

  return { okf, content };
}
