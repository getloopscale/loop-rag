/**
 * Open Wiki — the Wiki Agent OKF PRODUCER (theo-rag M25). The principal feature.
 *
 * A per-tenant, bounded, DETERMINISTIC producer that materializes an extracted knowledge
 * graph (from the shipped zero-LLM heuristic extractor) into cross-linked **OKF concept
 * pages**. Each top-N entity becomes one `type: concept` wiki page; each co-occurrence edge
 * becomes a `[[wikilink]]` between the drafted pages — which the shipped `wikiLinkStage`
 * then feeds into the `wiki_link` graph. So the wiki grows itself AND enriches the graph.
 *
 * Design choices (per the M25 blueprint + the OKF community caveats):
 *  - DETERMINISTIC (no LLM in the loop) — sidesteps the "frozen mistakes / nondeterminism"
 *    caveat; the graph was already extracted upstream, this materializes it.
 *  - BOUNDED — top-N entities by mention count (a fixed-policy run, not open-ended).
 *  - INJECTION-SAFE — entity text is DATA: {@link sanitizeConceptName} strips wikilink /
 *    markdown / control metacharacters so a hostile entity name can never break the fence
 *    or forge a wikilink. No untrusted text is ever interpreted as an instruction.
 *  - NO DANGLING — a concept only cross-links to OTHER concepts that are themselves drafted
 *    in this run (culled entities are never linked).
 */
import type { Extraction } from '../extraction/graph-extractor.js';

export interface WikiPageDraft {
  readonly name: string;
  /** Full page markdown: OKF frontmatter + body with wikilinks + a source note. */
  readonly content: string;
}

export interface ProducerOptions {
  /** Top-N entities by mention count (default 20). */
  readonly limit?: number;
  /** Human label for the source, used in the description/source note. */
  readonly sourceLabel?: string;
}

const DEFAULT_LIMIT = 20;
// Control chars (incl. newlines/tabs) and DEL.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;
// Wikilink / markdown / template metacharacters.
const MARKDOWN_META = /[[\]#|`{}]/g;

/**
 * Make an entity name safe to embed as a wiki page name AND inside markdown / `[[wikilinks]]`.
 * Strips brackets, `#`, `|`, backticks, braces, control chars, and collapses whitespace — an
 * injection payload in an extracted name can never break the fence or forge a link.
 */
export function sanitizeConceptName(raw: string): string {
  return raw
    .replace(CONTROL_CHARS, ' ')
    .replace(MARKDOWN_META, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Deterministically materialize an extracted graph into cross-linked OKF concept pages. */
export function buildOkfWikiPages(extraction: Extraction, opts: ProducerOptions = {}): WikiPageDraft[] {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const source = sanitizeConceptName(opts.sourceLabel ?? 'the corpus') || 'the corpus';

  // Top-N by mention count (stable: mentionCount desc, then normalizedName asc).
  const selected = [...extraction.entities]
    .sort((a, b) => b.mentionCount - a.mentionCount || a.normalizedName.localeCompare(b.normalizedName))
    .slice(0, Math.max(0, limit));
  const selectedNorms = new Set(selected.map((e) => e.normalizedName));

  // Adjacency: for each selected entity, the co-occurring selected neighbours (as slugs).
  const neighbours = new Map<string, string[]>();
  for (const e of selected) neighbours.set(e.normalizedName, []);
  for (const edge of extraction.edges) {
    const { srcNormalizedName: s, dstNormalizedName: d } = edge;
    if (!selectedNorms.has(s) || !selectedNorms.has(d) || s === d) continue;
    neighbours.get(s)?.push(d);
    neighbours.get(d)?.push(s);
  }

  return selected.map((e) => {
    const name = sanitizeConceptName(e.name) || e.normalizedName;
    const type = sanitizeConceptName(e.type ?? 'concept') || 'concept';
    const links = [...new Set(neighbours.get(e.normalizedName) ?? [])].sort();
    const related =
      links.length > 0 ? `Related concepts: ${links.map((n) => `[[${n}]]`).join(', ')}.` : 'No related concepts yet.';
    const content = [
      '---',
      'type: concept',
      `tags: [${type}]`,
      `description: Auto-drafted concept from ${source}.`,
      '---',
      `# ${name}`,
      '',
      `Mentioned ${e.mentionCount} time(s) in ${source}. ${related}`,
      '',
      `_Source: ${source} (auto-drafted by the Wiki Agent)._`,
      '',
    ].join('\n');
    return { name, content };
  });
}
