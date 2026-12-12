/**
 * Open Wiki / OKF (Open Knowledge Format, 2026) — deterministic wikilink parser.
 *
 * Given a wiki page's markdown body, extracts outbound links to OTHER wiki pages as
 * normalized slugs. Supports both `[[target]]` / `[[target|label]]` wikilinks and
 * `[label](path/to/slug.md)` relative markdown links. External (http/https/mailto),
 * anchor (`#...`) and image (`![]`) links are ignored.
 *
 * This is the LINK-graph edge source — the explicit, human/agent-authored cross-links
 * that OKF turns "a directory of markdown files into a graph of relationships". It feeds
 * the same `graph_entities` / `graph_edges` store as the LLM ENTITY-graph extractor
 * (`graph-extractor.ts`), COMPLEMENTARILY: zero LLM, zero dependency, deterministic.
 * The community distinction (link-graph vs entity-graph) is intentional — a wiki page is
 * one authoritative node; a wikilink is one authoritative edge.
 */

/** Normalize a wiki page name or link target into a stable, scope-unique slug. */
export function slugifyWikiName(nameOrTarget: string): string {
  return nameOrTarget
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip diacritics (Café -> Cafe)
    .replace(/\.md$/i, '') // drop the .md extension
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // any run of non-alnum -> single dash
    .replace(/^-+|-+$/g, ''); // trim leading/trailing dashes
}

// The character classes below also exclude the bracket that opens the construct (`[` in a
// target or label, `(` in a link target). When they could cross it, a run of unclosed
// brackets backtracked quadratically on page content (#321): every start scanned to the end.
// `[[target]]` or `[[target|label]]` — the target is the first segment (Obsidian order).
const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g;
// `[label](target)` and `![alt](target)` — group 1 marks images, group 2 is the target.
const MD_LINK_RE = /(!?)\[[^[\]]*\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g;

/**
 * Parse the outbound wiki-page targets from a markdown body — deduped, in first-seen
 * order. A target is a slug (see {@link slugifyWikiName}); resolution to an actual page
 * happens downstream (an unresolved target is still a valid dangling node).
 */
export function parseWikilinks(markdown: string): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string): void => {
    const slug = slugifyWikiName(raw);
    if (slug !== '' && !seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  };

  // `[[target]]` / `[[target|label]]`
  for (const m of markdown.matchAll(WIKILINK_RE)) {
    push(m[1] ?? '');
  }

  // `[label](target)` — only relative `.md` links; skip images, external, anchors
  for (const m of markdown.matchAll(MD_LINK_RE)) {
    if (m[1] === '!') continue; // image
    const target = m[2] ?? '';
    if (/^(https?:|mailto:|#|\/\/)/i.test(target)) continue; // external / anchor / protocol-relative
    if (!/\.md($|[?#])/i.test(target)) continue; // only wiki-page markdown links
    const base = (target.split(/[?#]/)[0] ?? '').split('/').pop() ?? '';
    push(base);
  }

  return out;
}
