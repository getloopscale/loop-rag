import type { Citation, RetrievalResponse, ScoredChunk } from 'looprag';

/**
 * Structural view of the SDK `Answer` (the `answers.create` return shape). Kept
 * local so `format.ts` stays a pure module depending only on the SDK's exported
 * `Citation` type — not on `looprag` core (plan ADR D2 boundary).
 */
export interface AnswerLike {
  readonly answer: string | null;
  readonly citations: readonly Citation[];
  /** The passages the search found, cited or not. A citation has only the id of its passage. */
  readonly retrieved_chunks?: readonly ScoredChunk[] | undefined;
  /** `no_evidence`: the documents have no answer to the question. */
  readonly outcome?: 'answered' | 'no_evidence' | undefined;
  readonly confidence?: 'high' | 'medium' | 'low' | undefined;
}

/** Of a PDF: `, page 3` or `, pages 3-4`. */
function pagesOf({ page, last_page: last }: Citation): string {
  if (page === undefined) return '';
  return last === undefined ? `, page ${page}` : `, pages ${page}-${last}`;
}

/** How many of the other places of a text are named. The rest is counted. */
const PLACES_NAMED = 5;

/** The other documents with the same text, on a line of their own. */
function otherPlaces(places: Citation['also_in']): string {
  if (places === undefined || places.length === 0) return '';
  const named = places.slice(0, PLACES_NAMED).map(({ document_id: id, name }) => `${name} (document ${id})`);
  const more = places.length - named.length;
  return `\n    Same text in: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** One citation: the name of the document and the cited text, or only the ids when the answer has no text. */
function citationLine(c: Citation, n: number, passages: readonly ScoredChunk[]): string {
  const passage = passages.find((p) => p.id === c.chunk_id);
  if (passage !== undefined) {
    return `[${n}] ${passage.document_name}${pagesOf(c)} (document ${c.document_id}, chunk ${c.chunk_id})\n    ${excerpt(passage.text)}${otherPlaces(c.also_in)}`;
  }
  const src = c.source !== undefined ? ` — ${c.source}` : '';
  return `[${n}] document ${c.document_id} (chunk ${c.chunk_id})${src}${otherPlaces(c.also_in)}`;
}

/**
 * Format an answer for LLM consumption (plan T2.1, ADR D4 — text result):
 * the answer text, a "Sources:" citation list, the closest passages when the documents have no answer, and the M0/M1 `confidence`
 * verdict when present. Pure; no I/O.
 */
export function formatAnswer(answer: AnswerLike): string {
  const parts: string[] = [];
  parts.push(answer.answer ?? '(no answer generated — the retrieval may have been empty)');

  if (answer.citations.length > 0) {
    parts.push('');
    parts.push('Sources:');
    answer.citations.forEach((c, i) => parts.push(citationLine(c, i + 1, answer.retrieved_chunks ?? [])));
  }

  if (answer.outcome === 'no_evidence') {
    parts.push('');
    parts.push('Outcome: no_evidence. The documents have no answer to this question.');
    const closest = answer.retrieved_chunks ?? [];
    if (closest.length > 0) parts.push('Closest passages, which do not answer it:');
    closest.forEach((p, i) => parts.push(`[${i + 1}] ${p.document_name} (document ${p.document_id}, chunk ${p.id})\n    ${excerpt(p.text)}`));
  }

  if (answer.confidence !== undefined) {
    parts.push('');
    parts.push(`Confidence: ${answer.confidence}`);
  }

  return parts.join('\n');
}

/** Truncate a chunk excerpt to keep result blocks readable. */
function excerpt(text: string, max = 280): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

/**
 * Format a retrieval response for LLM consumption (plan T2.1): one numbered
 * block per result with its document name, score, and a text excerpt. Pure.
 */
export function formatRetrieval(resp: RetrievalResponse): string {
  if (resp.results.length === 0) {
    return `No results (trace ${resp.trace_id}).`;
  }
  const lines: string[] = [`${resp.results.length} result(s) (trace ${resp.trace_id}):`];
  resp.results.forEach((r, i) => {
    const score = typeof r.score === 'number' ? r.score.toFixed(3) : 'n/a';
    lines.push('');
    lines.push(`[${i + 1}] ${r.document_name} (document ${r.document_id}) — score ${score}`);
    lines.push(`    ${excerpt(r.text)}${otherPlaces(r.also_in)}`);
  });
  return lines.join('\n');
}
