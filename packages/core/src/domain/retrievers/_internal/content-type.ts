/**
 * M10 (ADR D3) — resolve a chunk's `content_type` for the response. A chunk is
 * `text` today; the M13/M14 multimodal milestones write `metadata.content_type`
 * (`audio`/`image`/`table`/`video`). Shared by the vector + keyword retrievers so
 * the same chunk yields the same content_type regardless of retrieval strategy.
 */
export function extractContentType(metadata: unknown): string {
  if (metadata !== null && typeof metadata === 'object') {
    const ct = (metadata as Record<string, unknown>)['content_type'];
    if (typeof ct === 'string' && ct.length > 0) return ct;
  }
  return 'text';
}
