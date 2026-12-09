/**
 * #103 — image-only (scanned) PDF detection at ingest.
 *
 * A PDF whose extractable text is far below what its page count implies is almost
 * certainly image-only (no text layer) — `unpdf.extractText` yields only the title.
 * We surface that as an observable `ocr_gap` signal (D2) instead of a silent title-only
 * success. The metric is chars-per-page against a conservative, env-overridable threshold
 * (D1). Detection is FAIL-SOFT: any error (e.g. a malformed PDF that cannot be parsed for
 * a page count) resolves to `false` and never fails the ingest (`rules/error-handling.md`).
 *
 * `pdfPageCount` lives in core (`looprag-core/loaders`) because `unpdf` is a core-only
 * dependency; the proxy is injectable so this module unit-tests without a real PDF.
 */
import { pdfPageCount, type PdfProxyLoader } from 'looprag-core/loaders';

// Empirically calibrated: the real image-only graphrag PDF extracts ~137 chars/page
// (body not extracted), while every text-layer PDF in the corpus is > 1000 chars/page
// (lyft 10-K ≈ 3600). 300 sits with a ~2x margin below the image-only signal and well
// below any real text document — env-overridable for tuning (D1).
const DEFAULT_CHARS_PER_PAGE = 300;

/** Conservative chars-per-page threshold; below it a PDF is treated as image-only. */
function charsPerPageThreshold(): number {
  const raw = Number.parseFloat(process.env['LOOPRAG_OCR_GAP_CHARS_PER_PAGE'] ?? '');
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CHARS_PER_PAGE;
}

export interface OcrGapInput {
  /** Uploaded file mime — only `application/pdf` is ever flagged. */
  readonly mime: string;
  /** The raw PDF bytes (used to derive the page count when not injected). */
  readonly buf: Buffer;
  /** The text extracted from the document by the loader. */
  readonly text: string;
  /** Test seam: inject the page count to skip a real PDF parse. */
  readonly pageCount?: number;
  /** Test seam: inject the unpdf page-count proxy (forwarded to `pdfPageCount`). */
  readonly getProxy?: PdfProxyLoader;
}

/**
 * `true` when `input` is a PDF whose chars-per-page is below the threshold — i.e. an
 * image-only / scanned PDF whose body was not extracted. Fail-soft: returns `false` on
 * any error and never throws, so it can never fail an ingest.
 */
export async function detectPdfOcrGap(input: OcrGapInput): Promise<boolean> {
  if (input.mime !== 'application/pdf') return false;
  try {
    const pages = input.pageCount ?? (await pdfPageCount(input.buf, input.getProxy));
    if (pages <= 0) return false;
    return input.text.trim().length / pages < charsPerPageThreshold();
  } catch {
    // Fail-soft (D2): a page-count parse failure must never fail the ingest.
    return false;
  }
}
