/**
 * Which page each link of a wiki leads to. The map of links and `/v1/wiki/drift` read it, and the
 * console applies the same rules when a page is open.
 */
import { normalizeOkfPath } from './okf-path.js';
import { slugifyWikiName, type WikiLink } from './wikilink-parser.js';

export interface LinkedPage {
  readonly id: string;
  /** The path of the page in its collection, such as `policies/holidays.md`. */
  readonly name: string;
  /** As the page writes them, from `parseWikilinks`. */
  readonly links: readonly WikiLink[];
}

export interface ResolvedWikiLinks {
  /** One per pair of pages and direction, by id. */
  readonly links: readonly { readonly from: string; readonly to: string }[];
  /** The links that lead to no page, with the slug of the page that would answer them. */
  readonly missing: readonly { readonly from: string; readonly target: string }[];
}

const folderOf = (name: string): string => name.slice(0, name.lastIndexOf('/') + 1);

/** The places a link can mean, from the first to try to the last. */
function placesOf(link: WikiLink, page: string): string[] {
  const fromRoot = normalizeOkfPath(link.target);
  if (link.target.startsWith('/')) {
    // An OKF bundle keeps its pages in `/pages/`, and here they are at the root.
    return [fromRoot, fromRoot.replace(/^pages\//, '')].map(slugifyWikiName);
  }
  return [normalizeOkfPath(folderOf(page) + link.target), fromRoot].map(slugifyWikiName);
}

/** Keeps the first page of each slug, so the answer does not depend on how many there are. */
function index(pages: readonly LinkedPage[], nameOf: (page: LinkedPage) => string): Map<string, string> {
  const bySlug = new Map<string, string>();
  for (const page of pages) {
    const slug = slugifyWikiName(nameOf(page));
    if (slug !== '' && !bySlug.has(slug)) bySlug.set(slug, page.id);
  }
  return bySlug;
}

export function resolveWikiLinks(pages: readonly LinkedPage[]): ResolvedWikiLinks {
  const byPath = index(pages, (page) => page.name);
  const byLeaf = index(pages, (page) => page.name.slice(folderOf(page.name).length));

  const links: { from: string; to: string }[] = [];
  const missing: { from: string; target: string }[] = [];
  for (const page of pages) {
    const reached = new Set<string>();
    const absent = new Set<string>();
    for (const link of page.links) {
      const places = placesOf(link, page.name);
      const found = places.find((place) => byPath.has(place));
      const to =
        found !== undefined
          ? byPath.get(found)
          : link.kind === 'name'
            ? byLeaf.get(slugifyWikiName(link.target))
            : undefined;
      if (to === page.id) continue;
      if (to !== undefined) {
        reached.add(to);
        continue;
      }
      // A name has no folder, and a path does.
      const target = link.kind === 'name' ? slugifyWikiName(link.target) : places[0];
      if (target !== undefined && target !== '') absent.add(target);
    }
    for (const to of reached) links.push({ from: page.id, to });
    for (const target of absent) missing.push({ from: page.id, target });
  }
  return { links, missing };
}
