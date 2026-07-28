/**
 * M7 — LIVE provider-parity proof: the M0 groundedness grader (which M2's
 * eval harness aggregates) runs correctly on the Anthropic provider, proving
 * the LlmProvider abstraction holds across providers.
 *
 * Env-gated by ANTHROPIC_API_KEY (EC-2 — parity is a gated/manual verification,
 * not a deterministic CI gate). Skips when the key is absent.
 */
import { describe, expect, it } from 'vitest';

import { createLlmGrader } from '../../../src/domain/graders/llm-grader.js';
import { createAnthropicLlmProvider } from '../../../src/domain/llm-providers/anthropic-llm-provider.js';
import type { ScoredChunk } from '../../../src/contract/chunk/scored-chunk.js';

const chunk = (text: string): ScoredChunk => ({
  // `content_type` e obrigatorio em `ScoredChunk` e este fixture o omitia — o typecheck
  // nunca viu porque `tests/**` estava fora do programa (#139). `'text'` e o unico valor
  // que a producao emite hoje (16 ocorrencias em src/), entao e o default fiel.
  content_type: 'text',
  id: 'c1',
  text,
  score: 0.9,
  index: 0,
  metadata: {},
  document_id: 'doc-1',
  document_name: 'geo.md',
  document_metadata: {},
  links: {},
});

describe('Provider parity — M0 grader on Anthropic (live)', () => {
  it.skipIf(!process.env['ANTHROPIC_API_KEY'])(
    'gradeGroundedness returns a boolean verdict via the Anthropic provider',
    async () => {
      const provider = createAnthropicLlmProvider({ apiKey: process.env['ANTHROPIC_API_KEY']! });
      const grader = createLlmGrader(provider);

      const grounded = await grader.gradeGroundedness('Paris is the capital of France.', [
        chunk('The capital of France is Paris.'),
      ]);
      const ungrounded = await grader.gradeGroundedness('The capital of France is Berlin.', [
        chunk('The capital of France is Paris.'),
      ]);

      expect(typeof grounded).toBe('boolean');
      expect(grounded).toBe(true);
      expect(ungrounded).toBe(false);
    },
    45_000,
  );
});
