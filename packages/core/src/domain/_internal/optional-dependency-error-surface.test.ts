/**
 * ADR 0007 promises a TYPED failure for a missing optional dependency: callers
 * should `catch (e) { if (e instanceof OptionalDependencyMissingError) … }`.
 *
 * That promise is only real if the class is reachable from the public surface.
 * It lives in `domain/_internal/`, which is NOT in the package `exports` map, so
 * a consumer could only string-match the message — the exact failure mode the
 * ADR exists to remove.
 *
 * Each barrel that can THROW it must also EXPORT it, so a consumer of
 * `@usetheo/rag/embedders` never has to import from `/llm-providers` to catch
 * the error `/embedders` raised. This mirrors `EmbedderError`, already exported
 * from the embedders barrel.
 */
import { describe, expect, it } from 'vitest';

import * as embedders from './../embedders/index.js';
import * as llmProviders from './../llm-providers/index.js';
import * as transcription from './../transcription/index.js';
import { OptionalDependencyMissingError } from './load-optional-module.js';

describe('OptionalDependencyMissingError public reachability (ADR 0007)', () => {
  it.each([
    ['embedders', embedders],
    ['llm-providers', llmProviders],
    ['transcription', transcription],
  ])('is exported from the %s barrel, which can throw it', (_name, barrel) => {
    const exported = (barrel as Record<string, unknown>)['OptionalDependencyMissingError'];

    expect(exported).toBeDefined();
    // Identity, not merely presence: a re-declared look-alike would break
    // `instanceof` for a consumer catching across two subpaths.
    expect(exported).toBe(OptionalDependencyMissingError);
  });

  it('supports the instanceof contract the ADR promises', () => {
    const err = new OptionalDependencyMissingError('openai', 'pnpm add openai');

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(OptionalDependencyMissingError);
    expect(err.name).toBe('OptionalDependencyMissingError');
  });
});

describe('OpenAI embedder client types are exported like their Cohere sibling', () => {
  it('exports the structural client type so a caller can inject a real client', async () => {
    // Type-only symbols are erased at runtime, so assert on the emitted source
    // of the barrel instead — the same disk-derived technique the connector
    // parity test uses, rather than a hand-maintained list.
    const { readFile } = await import('node:fs/promises');
    const barrel = await readFile(
      new URL('./../embedders/index.ts', import.meta.url),
      'utf8',
    );

    expect(barrel).toContain('OpenAIEmbedClient');
    expect(barrel).toContain('OpenAIClientOptions');
  });
});
