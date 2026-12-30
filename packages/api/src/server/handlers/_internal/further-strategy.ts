import type { AnswerOptions } from 'looprag-core/pipeline';

/**
 * The searches that the model asks for name one thing, often by a number or a code. The search by
 * meaning confuses one number with another, so these also match the words. A caller who chose the
 * search by words keeps it.
 */
export function furtherStrategy(request: {
  readonly strategy?: AnswerOptions['strategy'] | undefined;
}): Pick<AnswerOptions, 'further_strategy'> {
  return request.strategy === 'keyword' ? {} : { further_strategy: 'hybrid' };
}
