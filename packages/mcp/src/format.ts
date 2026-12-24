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
  readonly confidence?: 'high' | 'medium' | 'low' | undefined;
}

/** One citation: the name of the document and the cited text, or only the ids when the answer has no text. */
function citationLine(c: Citation, n: number, passages: readonly ScoredChunk[]): string {
  const passage = passages.find((p) => p.id === c.chunk_id);
  if (passage !== undefined) {
    return `[${n}] ${passage.document_name} (document ${c.document_id}, chunk ${c.chunk_id})\n    ${excerpt(passage.text)}`;
  }
  const src = c.source !== undefined ? ` — ${c.source}` : '';
  return `[${n}] document ${c.document_id} (chunk ${c.chunk_id})${src}`;
}

/**
 * Format an answer for LLM consumption (plan T2.1, ADR D4 — text result):
 * the answer text, a "Sources:" citation list, and the M0/M1 `confidence`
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
    lines.push(`    ${excerpt(r.text)}`);
  });
  return lines.join('\n');
}
