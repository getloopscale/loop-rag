import { describe, expect, it } from 'vitest';

import {
  LoaderError,
  createRehypeHtmlLoader,
  createRemarkMdLoader,
  createTxtLoader,
  createUnpdfLoader,
} from '../index.js';

describe('@usetheo/rag/loaders barrel (T3.1)', () => {
  it('exports all four factories as callables', () => {
    expect(typeof createTxtLoader).toBe('function');
    expect(typeof createUnpdfLoader).toBe('function');
    expect(typeof createRemarkMdLoader).toBe('function');
    expect(typeof createRehypeHtmlLoader).toBe('function');
  });

  it('every factory returns an object with a load method', () => {
    for (const make of [
      createTxtLoader,
      createUnpdfLoader,
      createRemarkMdLoader,
      createRehypeHtmlLoader,
    ]) {
      const loader = make();
      expect(typeof loader.load).toBe('function');
    }
  });

  it('re-exports LoaderError as a constructible class', () => {
    const err = new LoaderError('via barrel');
    expect(err).toBeInstanceOf(LoaderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('LoaderError');
  });
});
