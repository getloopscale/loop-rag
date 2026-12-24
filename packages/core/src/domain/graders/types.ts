/**
 * Grader port for `looprag-core/graders` (M0 self-rag-self-check, ADR D1).
 *
 * A `Grader` returns a binary verdict for a critique question. M0 ships the
 * groundedness check (Self-RAG ISSUP): is the generated answer supported by the
 * retrieved chunks? The port is a DIP boundary — the pipeline consumes it; the
 * LLM-backed impl satisfies it; tests inject a stub. M1 (CRAG) reuses this port.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

/** Per-call grader options. */
export interface GradeOptions {
  /** Optional AbortSignal — propagated to the underlying LLM call. */
  signal?: AbortSignal;
  /**
   * v9-M3 review F-wire-3: the tenant this critique call belongs to, propagated to
   * `LlmProvider.generate` so the grader resolves the SAME per-`(provider, workspace)`
   * circuit as the completion it is grading. Without it every grade went out on the
   * shared `openai:__unknown__` circuit, which one noisy tenant can open — denying
   * grading to every other tenant, the counter-example ADR D2 rejects.
   */
  workspaceId?: string;
}

/** Options of the groundedness check. */
export interface GroundednessOptions extends GradeOptions {
  /**
   * What the person asked. An answer may rely on facts of the question, such as a date, and
   * without it the grader rejects them as unsupported.
   */
  question?: string;
}

export interface Grader {
  /**
   * Binary groundedness verdict: is `answer` supported by `chunks`?
   * Empty `chunks` → `false` (cannot be grounded in nothing).
   */
  gradeGroundedness(
    answer: string,
    chunks: readonly ScoredChunk[],
    opts?: GroundednessOptions,
  ): Promise<boolean>;

  /**
   * M1 CRAG relevance gate (set-level): are `chunks` relevant enough to answer
   * `question`? Empty `chunks` → `false` (nothing relevant). One LLM call.
   */
  gradeRelevance(
    question: string,
    chunks: readonly ScoredChunk[],
    opts?: GradeOptions,
  ): Promise<boolean>;

  /**
   * M10 T2.1 — *answer relevancy*: a RESPOSTA é relevante para a PERGUNTA?
   *
   * Distinta de `gradeRelevance`, que compara CONTEXTO-vs-pergunta. Não são a mesma
   * medida, e confundi-las faz o relatório dizer "answer relevancy" enquanto mede outra
   * coisa — o modo de falha mais caro de um harness, porque o número parece certo. O
   * `llama-index` mantém as duas separadas pelo mesmo motivo (`answer_relevancy.py` vs
   * `context_relevancy.py`).
   *
   * OPCIONAL por necessidade, não por conveniência: acrescentar método obrigatório a esta
   * interface é breaking change para todo implementador, e 12 arquivos deste repositório a
   * implementam — sete deles com objetos literais inline em teste. Quem não implementa,
   * simplesmente não mede esta métrica (o evaluator reporta `null`).
   */
  gradeAnswerRelevance?(
    question: string,
    answer: string,
    opts?: GradeOptions,
  ): Promise<boolean>;

  /**
   * M10 T2.1 — *correctness* numa escala de 1 a 5 contra uma resposta de referência.
   *
   * Devolve o NÚMERO, não um booleano, e o corte fica em quem chama. A métrica agregada
   * precisa da média das notas; com booleano essa informação se perde na origem e não
   * volta. A escala e as âncoras seguem `correctness.py:29-41` do llama-index, onde 1 é
   * "não é relevante", 2-3 "relevante mas contém erro" e 4-5 "relevante e correta".
   */
  gradeCorrectness?(
    question: string,
    answer: string,
    reference: string,
    opts?: GradeOptions,
  ): Promise<number>;
}

/** Raised when the grader cannot produce a verdict (e.g. ungradeable LLM reply).
 * Callers treat this fail-soft (leave confidence unset) per ADR D3. */
export class GraderError extends Error {
  override readonly name = 'GraderError';
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}
