/** Deterministic stub query rewriter (M1) — for CI/dev + unit tests. */
import type { QueryRewriter } from './types.js';

export interface StubQueryRewriterOptions {
  /** The rewritten question to return. Default: the input prefixed for visibility. */
  readonly rewritten?: string;
}

export function createStubQueryRewriter(opts: StubQueryRewriterOptions = {}): QueryRewriter {
  return {
    rewrite(question: string): Promise<string> {
      return Promise.resolve(opts.rewritten ?? `rewritten: ${question}`);
    },
  };
}
