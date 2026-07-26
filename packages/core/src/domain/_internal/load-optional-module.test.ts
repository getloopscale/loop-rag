import { describe, expect, it, vi } from 'vitest';

import { OptionalDependencyMissingError, loadOptionalModule } from './load-optional-module.js';

/** Shapes a Node module-resolution failure the way the runtime actually reports one. */
function moduleNotFound(specifier: string, code = 'ERR_MODULE_NOT_FOUND'): Error {
  const err = new Error(`Cannot find package '${specifier}' imported from /somewhere/app.js`);
  (err as NodeJS.ErrnoException).code = code;
  return err;
}

describe('loadOptionalModule', () => {
  it('returns the module when the import resolves', async () => {
    // Arrange
    const sentinel = { default: class Sentinel {} };
    const importer = vi.fn().mockResolvedValue(sentinel);

    // Act
    const mod = await loadOptionalModule<typeof sentinel>('openai', 'OpenAI embedder', importer);

    // Assert
    expect(mod).toBe(sentinel);
    expect(importer).toHaveBeenCalledWith('openai');
  });

  it('throws OptionalDependencyMissingError when the module is absent', async () => {
    const importer = vi.fn().mockRejectedValue(moduleNotFound('openai'));

    const error = await loadOptionalModule('openai', 'OpenAI embedder', importer).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OptionalDependencyMissingError);
    expect((error as OptionalDependencyMissingError).specifier).toBe('openai');
    expect((error as OptionalDependencyMissingError).capability).toBe('OpenAI embedder');
    // The remediation must be actionable — a bare ERR_MODULE_NOT_FOUND is not.
    expect((error as Error).message).toContain('pnpm add openai');
  });

  it('recognises the CommonJS MODULE_NOT_FOUND code too', async () => {
    const importer = vi.fn().mockRejectedValue(moduleNotFound('openai', 'MODULE_NOT_FOUND'));

    await expect(loadOptionalModule('openai', 'cap', importer)).rejects.toBeInstanceOf(
      OptionalDependencyMissingError,
    );
  });

  it('rethrows a non-resolution error unchanged, never swallowing it', async () => {
    // A module that EXISTS but throws during its own import is a different failure;
    // wrapping it would send the operator to install a package that is already there.
    const boom = new TypeError('boom');
    const importer = vi.fn().mockRejectedValue(boom);

    const error = await loadOptionalModule('openai', 'cap', importer).catch((e: unknown) => e);

    expect(error).toBe(boom);
    expect(error).not.toBeInstanceOf(OptionalDependencyMissingError);
  });

  it('rethrows when MODULE_NOT_FOUND names a different specifier (EC-7)', async () => {
    // The peer is installed but one of ITS dependencies is not. Misattributing this
    // sends the operator to reinstall a package that is already present.
    const transitive = moduleNotFound('some-transitive-dep');
    const importer = vi.fn().mockRejectedValue(transitive);

    const error = await loadOptionalModule('openai', 'cap', importer).catch((e: unknown) => e);

    expect(error).toBe(transitive);
    expect(error).not.toBeInstanceOf(OptionalDependencyMissingError);
  });

  it('preserves the original error as `cause`', async () => {
    const original = moduleNotFound('openai');
    const importer = vi.fn().mockRejectedValue(original);

    const error = await loadOptionalModule('openai', 'cap', importer).catch((e: unknown) => e);

    expect((error as Error).cause).toBe(original);
  });
});
