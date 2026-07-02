import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { api_keys } from './schema.js';

describe('api_keys.scopes schema (M10 edge-scopes-foundation)', () => {
  const cols = getTableColumns(api_keys);

  it('has the scopes column', () => {
    expect(Object.keys(cols)).toContain('scopes');
  });

  it('scopes is nullable + has no default (non-destructive; resolve-time backfill)', () => {
    // A nullable column with no DB default keeps the migration additive: existing
    // rows stay NULL and the verifier supplies RAG_DATA_SCOPES at read time.
    expect(cols.scopes.notNull).toBe(false);
    expect(cols.scopes.hasDefault).toBe(false);
  });

  it('scopes is a jsonb column', () => {
    expect(cols.scopes.columnType).toBe('PgJsonb');
  });
});
