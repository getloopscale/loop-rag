import type { AnswerOptions } from 'looprag-core/pipeline';

/**
 * The searches that the model asks for name one thing, often by a number or a code. The search by
 * meaning confuses one number with another, so these also match the words. The hybrid search has
 * neither the bias to recent passages nor the limit for each document, and a caller who chose the
 * search by words keeps it.
 *
 * The first search adds the same words to a search by meaning. Not with `corrective`, which judges what
 * the first search found and may put something else in its place.
 */
export function furtherStrategy(request: {
  readonly strategy?: AnswerOptions['strategy'] | undefined;
  readonly recency_bias?: boolean | undefined;
  readonly corrective?: boolean | undefined;
  readonly max_chunks_per_document?: number | undefined;
}): Pick<AnswerOptions, 'further_strategy' | 'first_also_by_words'> {
  const plain = request.recency_bias !== true && request.max_chunks_per_document === undefined;
  if (!plain || request.strategy === 'keyword') return {};
  const byMeaning = request.strategy === undefined || request.strategy === 'vector';
  return { further_strategy: 'hybrid', ...(byMeaning && request.corrective !== true && { first_also_by_words: true }) };
}
