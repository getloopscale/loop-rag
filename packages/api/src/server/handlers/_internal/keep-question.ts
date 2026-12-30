import type { Context } from 'hono';
import type { Answer } from 'looprag-contract/answer';

import { getPrincipal } from '../../middleware/auth.js';
import type { Logger } from '../../shared/logger.js';
import type { AskedQuestions } from '../../store/asked-questions.js';

import { askedBy } from './asked-by.js';

/**
 * Keeps the question before the answer goes out, so that a reader can rate it at once. An answer does
 * not fail for this, and the log says that it was not kept without the text of the question.
 */
export async function keepQuestion(
  { questions, logger }: { readonly questions?: AskedQuestions | undefined; readonly logger?: Logger | undefined },
  c: Context,
  collectionIds: readonly string[],
  asked: string,
  answer: Pick<Answer, 'id' | 'answer' | 'outcome' | 'citations' | 'searched_question'>,
): Promise<void> {
  if (questions === undefined || answer.outcome === undefined) return;
  const { workspaceId } = getPrincipal(c);
  try {
    await questions.keep(workspaceId, {
      id: answer.id,
      // The words of a follow-up say nothing alone.
      question: answer.searched_question ?? asked,
      asked,
      askedBy: askedBy(c),
      collectionIds,
      outcome: answer.outcome,
      answer: answer.answer ?? '',
      documentIds: [...new Set(answer.citations.map((citation) => citation.document_id))],
    });
  } catch (error) {
    logger?.warn({ workspace_id: workspaceId, error_name: error instanceof Error ? error.name : typeof error }, 'question.not_kept');
  }
}
