/**
 * Optional-peer contract for the three OpenAI-backed providers (v9-M0, T1.3 / ADR D4).
 *
 * The manifest promises `@usetheo/rag` works WITHOUT `openai` installed. Before this
 * milestone that promise was false: three top-level value imports made the module
 * mandatory the moment a public barrel was imported. These tests pin the corrected
 * contract from both directions — laziness (nothing is imported until a capability is
 * actually used) and failure shape (a typed, actionable error, never a raw
 * ERR_MODULE_NOT_FOUND).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOpenAIEmbedder } from '../embedders/openai-embedder.js';
import { createOpenAILlmProvider } from '../llm-providers/openai-llm-provider.js';
import { createOpenAITranscriptionProvider } from '../transcription/openai-transcription-provider.js';

import { OptionalDependencyMissingError } from './load-optional-module.js';

const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** An importer that behaves exactly as Node does when the peer is not installed. */
function absentPeerImporter(): (s: string) => Promise<never> {
  return vi.fn((s: string) => {
    const err = new Error(`Cannot find package '${s}' imported from /app/index.js`);
    (err as NodeJS.ErrnoException).code = 'ERR_MODULE_NOT_FOUND';
    return Promise.reject(err);
  });
}

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env['OPENAI_API_KEY'];
  process.env['OPENAI_API_KEY'] = 'sk-test';
});

afterEach(() => {
  if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
  else process.env['OPENAI_API_KEY'] = previousKey;
});

describe('the factories are lazy — importing a barrel never requires the peer', () => {
  it('constructs the embedder synchronously without importing openai', () => {
    const importer = absentPeerImporter();

    // Act — no await: the factory is synchronous by contract.
    const embedder = createOpenAIEmbedder({ moduleImporter: importer });

    expect(embedder).toBeDefined();
    expect(importer).not.toHaveBeenCalled();
  });

  it('uses an injected client and still never imports openai', async () => {
    const importer = absentPeerImporter();
    const fake = { embeddings: { create: vi.fn().mockResolvedValue({ data: [{ embedding: [0.1, 0.2] }] }) } };

    const embedder = createOpenAIEmbedder({ client: fake, moduleImporter: importer });
    const vectors = await embedder.embedBatch(['hello']);

    expect(vectors).toEqual([[0.1, 0.2]]);
    expect(importer).not.toHaveBeenCalled();
  });
});

describe('an absent peer surfaces a typed, actionable error', () => {
  it('rejects the embedder call with OptionalDependencyMissingError naming openai', async () => {
    const embedder = createOpenAIEmbedder({ moduleImporter: absentPeerImporter(), maxRetries: 1, initialBackoff: 1, maxBackoff: 2 });

    const error = await embedder.embedBatch(['hello']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OptionalDependencyMissingError);
    expect((error as OptionalDependencyMissingError).specifier).toBe('openai');
    expect((error as Error).message).toContain('pnpm add openai');
  });

  it('rejects the LLM provider call with OptionalDependencyMissingError', async () => {
    const provider = createOpenAILlmProvider({
      apiKey: 'sk-test',
      moduleImporter: absentPeerImporter(),
    });

    const error = await provider.generate([{ role: 'user', content: 'hi' }]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OptionalDependencyMissingError);
    expect((error as OptionalDependencyMissingError).specifier).toBe('openai');
  });

  it('rejects the transcription call with OptionalDependencyMissingError', async () => {
    const provider = createOpenAITranscriptionProvider({
      apiKey: 'sk-test',
      moduleImporter: absentPeerImporter(),
      maxRetries: 1,
    });

    const error = await provider.transcribe(Buffer.from('audio')).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OptionalDependencyMissingError);
    expect((error as OptionalDependencyMissingError).specifier).toBe('openai');
  });

  it('loads toFile and the client from ONE lazy module import per instance', async () => {
    // Both values live on the same module object; importing twice would mean the
    // ensureModule memo is broken.
    const create = vi.fn().mockResolvedValue({ text: 'hello' });
    const importer = vi.fn().mockResolvedValue({
      default: class {
        audio = { transcriptions: { create } };
      },
      toFile: vi.fn().mockResolvedValue({ name: 'audio.mp3' }),
    });

    const provider = createOpenAITranscriptionProvider({ apiKey: 'sk-test', moduleImporter: importer });
    await provider.transcribe(Buffer.from('audio'));

    expect(importer).toHaveBeenCalledTimes(1);
  });
});

describe('concurrency — the memoised ensureClient cache slot is raced by design', () => {
  it('gives every one of 20 concurrent first callers a usable client', async () => {
    // Single-threaded TDD cannot observe this interleaving: 20 callers all find the
    // cache slot empty before any import settles. The guaranteed invariant is "no
    // caller sees undefined and none rejects" — NOT "the module is imported exactly
    // once". Node's module cache makes a duplicate import free, and the six existing
    // sibling providers make the same trade, so asserting single-import would pin an
    // implementation detail the codebase deliberately does not promise.
    const create = vi.fn().mockResolvedValue({ data: [{ embedding: [0.5] }] });
    const importer = vi.fn(
      () =>
        new Promise((res) =>
          setTimeout(() => res({ default: class { embeddings = { create }; } }), 10),
        ),
    );
    const embedder = createOpenAIEmbedder({ moduleImporter: importer });

    const results = await Promise.all(Array.from({ length: 20 }, () => embedder.embedBatch(['x'])));

    expect(results).toHaveLength(20);
    for (const vectors of results) expect(vectors).toEqual([[0.5]]);
  });

  it('rejects all 20 concurrent first callers with the typed error when the peer is absent', async () => {
    // Proves a failed load is not cached as a poisoned success, and that no caller
    // escapes with a raw ERR_MODULE_NOT_FOUND.
    const embedder = createOpenAIEmbedder({ moduleImporter: absentPeerImporter(), maxRetries: 1, initialBackoff: 1, maxBackoff: 2 });

    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => embedder.embedBatch(['x']).catch((e: unknown) => e)),
    );

    expect(outcomes).toHaveLength(20);
    for (const outcome of outcomes) expect(outcome).toBeInstanceOf(OptionalDependencyMissingError);
  });
});

describe('the manifest and the shipped source agree that openai is optional', () => {
  interface Manifest {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    optionalDependencies?: Record<string, string>;
  }
  const manifest = JSON.parse(readFileSync(join(CORE_ROOT, 'package.json'), 'utf8')) as Manifest;

  it('declares openai as an optional peer and in no other block', () => {
    // The 238-manifest census: 0 projects use `optionalDependencies` for this shape,
    // 7 use peerDependenciesMeta.optional, and 0 of 18 optional peers ALSO sit in
    // `dependencies`.
    expect(manifest.peerDependencies?.['openai']).toBe('^6.41.0');
    expect(manifest.peerDependenciesMeta?.['openai']?.optional).toBe(true);
    expect(manifest.optionalDependencies?.['openai']).toBeUndefined();
    expect(manifest.dependencies?.['openai']).toBeUndefined();
  });

  it('declares the @types packages its shipped sources bare-import (EC-2)', () => {
    // core ships .ts SOURCE, so a consumer typechecks these files; `hast`, `mdast` and
    // `papaparse` are bare-imported for types only and resolve solely through @types.
    for (const pkg of ['@types/hast', '@types/mdast', '@types/papaparse']) {
      expect(manifest.dependencies?.[pkg]).toBeDefined();
      expect(manifest.devDependencies?.[pkg]).toBeUndefined();
    }
  });

  it('leaves no top-level `from openai` import in any shipped source', () => {
    const providers = [
      'src/domain/embedders/openai-embedder.ts',
      'src/domain/llm-providers/openai-llm-provider.ts',
      'src/domain/transcription/openai-transcription-provider.ts',
    ];

    for (const rel of providers) {
      const text = readFileSync(join(CORE_ROOT, rel), 'utf8');
      // Value OR type — for a source-shipping package both break a consumer without the peer.
      expect(text).not.toMatch(/^\s*import\s[^;]*from\s+'openai'/mu);
    }
  });
});
