import type { AnswerOptions } from 'looprag-core/pipeline';

/**
 * The searches that the model asks for name one thing, often by a number or a code. The search by
 * meaning confuses one number with another, so these also match the words. The hybrid search has
 * neither the bias to recent passages nor the limit for each document, and a caller who chose the
 * search by words keeps it.
 */
export function furtherStrategy(request: {
  readonly strategy?: AnswerOptions['strategy'] | undefined;
  readonly recency_bias?: boolean | undefined;
  readonly max_chunks_per_document?: number | undefined;
}): Pick<AnswerOptions, 'further_strategy'> {
  const plain = request.recency_bias !== true && request.max_chunks_per_document === undefined;
  return plain && request.strategy !== 'keyword' ? { further_strategy: 'hybrid' } : {};
}
