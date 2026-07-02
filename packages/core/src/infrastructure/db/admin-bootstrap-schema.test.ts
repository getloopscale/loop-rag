import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { admin_bootstrap } from './schema.js';

describe('admin_bootstrap schema (M12 edge-admin-mint)', () => {
  const cols = getTableColumns(admin_bootstrap);

  it('has id, consumed, consumed_at', () => {
    for (const c of ['id', 'consumed', 'consumed_at']) {
      expect(Object.keys(cols)).toContain(c);
    }
  });

  it('consumed is notNull with a default (false); consumed_at is nullable', () => {
    expect(cols.consumed.notNull).toBe(true);
    expect(cols.consumed.hasDefault).toBe(true);
    expect(cols.consumed_at.notNull).toBe(false);
  });
});
