import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { elements } from './schema.js';

describe('elements table shape (r4-api-elements T3.1)', () => {
  it('test_elements_table_has_expected_columns', () => {
    const cols = Object.keys(getTableColumns(elements)).sort();
    expect(cols).toEqual(
      // issue #60 — workspace_id store-layer backstop column.
      ['collection_id', 'created_at', 'document_id', 'workspace_id', 'extra', 'id', 'index', 'kind', 'location', 'text'].sort(),
    );
  });

  it('test_elements_id_is_primary_key', () => {
    expect(getTableColumns(elements).id.primary).toBe(true);
  });

  it('test_elements_location_and_kind_are_not_null', () => {
    const cols = getTableColumns(elements);
    expect(cols.location.notNull).toBe(true);
    expect(cols.kind.notNull).toBe(true);
    expect(cols.text.notNull).toBe(false); // nullable (figure has no text)
  });
});
