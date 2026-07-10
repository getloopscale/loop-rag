import { describe, expect, it } from 'vitest';

import type { DoclingDocument } from './docling-types.js';
import { mapDoclingToChunks, tableToGrid } from './docling-map.js';

describe('mapDoclingToChunks (M4)', () => {
  it('test_map_text_items_to_text_chunks', () => {
    const doc: DoclingDocument = {
      texts: [
        { text: 'A section heading', label: 'section_header' },
        { text: 'a paragraph of body', label: 'text' },
      ],
    };
    const chunks = mapDoclingToChunks(doc);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.text).toBe('A section heading');
    expect(chunks[0]!.meta.contentType).toBeUndefined(); // plain text → no contentType
    expect(chunks[1]!.text).toBe('a paragraph of body');
  });

  it('test_drop_page_header_footer', () => {
    const doc: DoclingDocument = {
      texts: [
        { text: 'CONFIDENTIAL', label: 'page_header' },
        { text: 'real body', label: 'text' },
        { text: 'page 3', label: 'page_footer' },
      ],
    };
    const flat = mapDoclingToChunks(doc).map((c) => c.text);
    expect(flat).toEqual(['real body']); // furniture (header/footer) dropped
  });

  it('test_map_table_to_content_type_table', () => {
    const doc: DoclingDocument = {
      tables: [
        {
          data: {
            num_rows: 2,
            num_cols: 2,
            table_cells: [
              { text: 'H1', column_header: true, start_row_offset_idx: 0, start_col_offset_idx: 0 },
              { text: 'H2', column_header: true, start_row_offset_idx: 0, start_col_offset_idx: 1 },
              { text: 'a', start_row_offset_idx: 1, start_col_offset_idx: 0 },
              { text: 'b', start_row_offset_idx: 1, start_col_offset_idx: 1 },
            ],
          },
        },
      ],
    };
    const chunks = mapDoclingToChunks(doc);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.meta.contentType).toBe('table');
    expect(chunks[0]!.meta.table!.rows).toEqual([['H1', 'H2'], ['a', 'b']]);
    expect(chunks[0]!.meta.table!.columns).toEqual(['H1', 'H2']); // column_header cells
    expect(chunks[0]!.text.length).toBeGreaterThan(0); // markdown rendered into text
  });

  it('test_flatten_spanned_cell', () => {
    const doc: DoclingDocument = {
      tables: [
        {
          data: {
            num_rows: 1,
            num_cols: 2,
            table_cells: [{ text: 'Wide', col_span: 2, start_row_offset_idx: 0, start_col_offset_idx: 0 }],
          },
        },
      ],
    };
    expect(mapDoclingToChunks(doc)[0]!.meta.table!.rows).toEqual([['Wide', 'Wide']]); // span repeated
  });

  it('test_map_picture_to_image_chunk', () => {
    const doc: DoclingDocument = { pictures: [{ caption: 'Figure 1: a chart' }] };
    const chunks = mapDoclingToChunks(doc);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.meta.contentType).toBe('image');
    expect(chunks[0]!.text).toBe('Figure 1: a chart');
  });

  it('test_empty_doc_is_empty', () => {
    expect(mapDoclingToChunks({})).toEqual([]);
  });
});

describe('tableToGrid (M4)', () => {
  it('test_grid_places_cells_by_offset', () => {
    const grid = tableToGrid({
      num_rows: 2,
      num_cols: 2,
      table_cells: [
        { text: 'x', start_row_offset_idx: 1, start_col_offset_idx: 1 },
      ],
    });
    expect(grid).toEqual([['', ''], ['', 'x']]);
  });
});
