/**
 * OKF bundle builder (M26) — materializes the virtual tree into portable `.md` entries.
 *
 * Produces the entry list ({path, content}) for an OKF bundle tarball: each wiki page as a
 * `.md` file at its normalized `path` with re-serialized OKF frontmatter + body, plus a
 * generated `index.md` at the root. EVERY entry path is run through {@link normalizeOkfPath}
 * (defense in depth vs zip-slip: a hostile `path` can never escape the bundle root on the
 * consumer's extract). The tar/gzip streaming lives in the handler; this stays pure + testable.
 */
import { buildOkfIndex } from './okf-index.js';
import { normalizeOkfPath } from './okf-path.js';
import { slugifyWikiName } from './wikilink-parser.js';

export interface OkfBundlePage {
  readonly name: string;
  readonly path?: string;
  readonly type?: string;
  readonly title?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly categories?: readonly string[];
  /** Frontmatter-stripped body. */
  readonly body: string;
}

export interface BundleEntry {
  readonly path: string;
  readonly content: string;
}

/** The safe, `.md`-suffixed relative path an entry lands at (zip-slip-safe). */
export function bundleEntryPath(p: OkfBundlePage): string {
  const norm = normalizeOkfPath(p.path ?? '');
  if (norm !== '') return /\.md$/i.test(norm) ? norm : `${norm}.md`;
  return `${slugifyWikiName(p.name) || 'page'}.md`;
}

function serializeFrontmatter(p: OkfBundlePage): string {
  const lines = ['---', `type: ${p.type ?? 'concept'}`];
  if (p.title !== undefined && p.title !== '') lines.push(`title: ${p.title}`);
  if (p.description !== undefined && p.description !== '') lines.push(`description: ${p.description}`);
  if (p.tags !== undefined && p.tags.length > 0) lines.push(`tags: [${p.tags.join(', ')}]`);
  if (p.categories !== undefined && p.categories.length > 0) lines.push(`categories: [${p.categories.join(', ')}]`);
  const path = bundleEntryPath(p);
  lines.push(`path: ${path}`);
  lines.push('---', '');
  return lines.join('\n');
}

export function buildBundleEntries(pages: readonly OkfBundlePage[]): BundleEntry[] {
  const entries: BundleEntry[] = pages.map((p) => ({
    path: bundleEntryPath(p),
    content: serializeFrontmatter(p) + p.body,
  }));
  const index = buildOkfIndex(
    pages.map((p) => ({
      name: p.name,
      path: bundleEntryPath(p),
      ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.categories !== undefined ? { categories: p.categories } : {}),
    })),
  );
  entries.push({ path: 'index.md', content: index });
  return entries;
}
