/**
 * r4-api-elements T4.1 — element-ingest orchestrator (the sole writer).
 *
 * Thin glue at the document-creation boundary (ADR D4): runs the native element
 * extractor over the document's content and persists the result via
 * `ElementsRepository.insertMany`. Best-effort — a failure NEVER fails the
 * document create (mirrors the webhook-emit posture in collections.ts); it only
 * bumps `elementMetrics.extract_failed_total`. Empty content → 0 elements, NOT
 * a failure (EC-2).
 */
import type { Element } from '@usetheo/rag/contract/element';
import { createNativeExtractElements, type ElementExtractorInput } from '@usetheo/rag/elements';


import type { ElementsRepository } from '../store/elements-store.js';

/** Runtime counters (wiring triad pillar c). Observed in integration tests. */
export const elementMetrics = {
  extracted_total: 0,
  extract_failed_total: 0,
};

export type ElementFormat = ElementExtractorInput['format'];

/** D6 — derive the extractor format from a MIME type. */
export function formatFromMime(mime: string | undefined | null): ElementFormat {
  if (mime == null) return 'text';
  const m = mime.toLowerCase();
  if (m.includes('markdown')) return 'markdown';
  if (m.includes('html')) return 'html';
  if (m.includes('pdf')) return 'pdf';
  return 'text';
}

export interface ElementIngestDeps {
  readonly repository: ElementsRepository;
  /** Test seam — defaults to the native (zero-external-service) dispatch. */
  readonly extract?: (input: ElementExtractorInput) => Promise<Element[]>;
  readonly logger?: Pick<Console, 'warn'>;
}

export interface ElementIngestParams {
  readonly documentId: string;
  /** issue #60 — the workspace the document belongs to; stamped onto every element row. */
  readonly workspaceId: string;
  readonly collectionId: string;
  readonly content: string | Uint8Array;
  readonly format: ElementFormat;
}

/**
 * Extract + persist elements for a freshly-created document. Returns the number
 * of elements persisted (0 on empty content OR on a swallowed failure).
 */
export async function ingestElements(
  deps: ElementIngestDeps,
  params: ElementIngestParams,
): Promise<number> {
  const extract = deps.extract ?? createNativeExtractElements();
  try {
    const els = await extract({
      content: params.content,
      documentId: params.documentId,
      format: params.format,
    });
    const n = await deps.repository.insertMany(params.workspaceId, params.collectionId, els);
    elementMetrics.extracted_total += n;
    return n;
  } catch (err) {
    // D4 best-effort: never fail the document create on extraction trouble.
    elementMetrics.extract_failed_total += 1;
    deps.logger?.warn?.(
      `[element-ingest] extraction failed for document ${params.documentId}: ${String(err)}`,
    );
    return 0;
  }
}
