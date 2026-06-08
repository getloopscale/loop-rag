/**
 * R4.1.5 T1.1 — regression-pin test for the `@usetheo/rag/contract/answer`
 * subpath export.
 *
 * Plan: knowledge-base/plans/r4-api-answers-plan.md v1.2 (SHA 5eb54183...)
 *
 * Why this test exists: T1.1 reduces to a regression pin because T0.1
 * inventory verified `./contract/answer` is already registered in
 * packages/rag/package.json (subpath exports map points to
 * src/core/answer/index.ts). Without this test, a future refactor that
 * removes the subpath registration would silently break `handlers/answers.ts`
 * (T3.1) at api build time without any rag-side failure to warn first.
 *
 * The test uses the SELF-IMPORT pattern (same as
 * tests/integration/pipeline/e2e.test.ts:25-28) so the contract is
 * exercised end-to-end through package.json exports — NOT via the
 * relative './answer.js' path which would bypass the subpath registration.
 */
import { describe, expect, it } from 'vitest';

import {
  AnswerSchema,
  AnswerStatusSchema,
  CitationSchema,
  ConfidenceSchema,
  type Answer,
  type AnswerStatus,
  type Citation,
} from '@usetheo/rag/contract/answer';

describe('@usetheo/rag/contract/answer subpath (R4.1.5 T1.1)', () => {
  it('exports AnswerSchema as a Zod schema', () => {
    expect(AnswerSchema).toBeDefined();
    expect(typeof AnswerSchema.parse).toBe('function');
  });

  it('exports CitationSchema as a Zod schema', () => {
    expect(CitationSchema).toBeDefined();
    expect(typeof CitationSchema.parse).toBe('function');
  });

  it('exports AnswerStatusSchema (4-state enum)', () => {
    expect(AnswerStatusSchema).toBeDefined();
    expect(AnswerStatusSchema.safeParse('completed').success).toBe(true);
    expect(AnswerStatusSchema.safeParse('pending').success).toBe(true);
    expect(AnswerStatusSchema.safeParse('in_progress').success).toBe(true);
    expect(AnswerStatusSchema.safeParse('failed').success).toBe(true);
    expect(AnswerStatusSchema.safeParse('bogus').success).toBe(false);
  });

  it('exports ConfidenceSchema', () => {
    expect(ConfidenceSchema).toBeDefined();
    expect(ConfidenceSchema.safeParse('high').success).toBe(true);
  });

  it('exported type aliases are usable as TypeScript types (compile-time check)', () => {
    // This test exists to prove the type exports resolve via the subpath at TS
    // typecheck time. The body uses type annotations in a no-op shape — the
    // actual schema-shape validation is owned by answer.test.ts (R0.1
    // contract tests). Here we only assert the imports don't fail.
    const status: AnswerStatus = 'completed';
    const citations: Citation[] = [];
    expect(status).toBe('completed');
    expect(citations).toEqual([]);
    // Mark Answer type as used to satisfy noUnusedLocals at strict mode.
    const _typecheckOnlyMarker: Answer | undefined = undefined;
    expect(_typecheckOnlyMarker).toBeUndefined();
  });
});
