/**
 * Minimal structural types for the fields we consume from a DoclingDocument
 * (ROADMAP-v3 M4). Owned by OUR domain — we do NOT import docling / docling-core
 * (DIP): the async client maps docling-serve's JSON onto these at the boundary,
 * so the mapping logic (`docling-map.ts`) stays pure + deterministically testable
 * and swapping the extraction backend touches one adapter, not the domain.
 */

/** A positioned table cell (docling `TableCell`), only the fields the grid needs. */
export interface DoclingTableCell {
  readonly text: string;
  readonly row_span?: number;
  readonly col_span?: number;
  readonly column_header?: boolean;
  readonly start_row_offset_idx?: number;
  readonly start_col_offset_idx?: number;
}

/** docling `TableData` — grid dimensions + cells. */
export interface DoclingTableData {
  readonly num_rows: number;
  readonly num_cols: number;
  readonly table_cells: readonly DoclingTableCell[];
}

/** A table item; `markdown` (docling's `export_to_markdown`) is preferred for `chunk.text`. */
export interface DoclingTable {
  readonly data: DoclingTableData;
  readonly markdown?: string;
}

/** A text item; `label` is the docling `DocItemLabel` (e.g. `text`, `section_header`, `page_header`). */
export interface DoclingTextItem {
  readonly text: string;
  readonly label: string;
}

/** A picture item; `caption`/`text` are docling's caption or picture OCR text if any. */
export interface DoclingPicture {
  readonly caption?: string;
  readonly text?: string;
}

/** The subset of DoclingDocument we map (texts / tables / pictures). */
export interface DoclingDocument {
  readonly texts?: readonly DoclingTextItem[];
  readonly tables?: readonly DoclingTable[];
  readonly pictures?: readonly DoclingPicture[];
}
