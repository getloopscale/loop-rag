/** Documents resource (`/v1/documents*`) — plan r4-sdk-typescript T2.2. */
import type {
  CreateDocumentFromUrlParams,
  CreateDocumentRawParams,
  Document,
  PatchDocumentMetadataParams,
  UpdateDocumentFromUrlParams,
  UpdateDocumentRawParams,
} from 'looprag-contract/document';

import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { DeleteOptions, DocumentContent, DocumentOriginal, DocumentSummary, ListDocumentsQuery, ReprocessParams } from '../types.js';


export class Documents extends APIResource {
  /** Ingest raw inline content. Async (202) — retryable (idempotent create). */
  createRaw(params: CreateDocumentRawParams): Promise<Document> {
    return this.client.post<Document>('/v1/documents/raw', { body: params, idempotent: true });
  }
  /** Ingest from a URL. Async (202) — retryable. */
  createFromUrl(params: CreateDocumentFromUrlParams): Promise<Document> {
    return this.client.post<Document>('/v1/documents/url', { body: params, idempotent: true });
  }
  /**
   * Ingest from a file upload (multipart). Async (202) — retryable.
   *
   * Append an optional `ingest_mode` form field to select the tier (ROADMAP-v2 M4):
   * `fast` (default — text-only, low latency) or `hi_res` (extract tables + images
   * from office/pdf). AV uploads are unaffected by the tier (use `video_mode`).
   */
  createFromFile(form: FormData): Promise<Document> {
    return this.client.post<Document>('/v1/documents', { body: form, idempotent: true });
  }
  list(query?: ListDocumentsQuery): Promise<CursorPage<Document>> {
    return this.client.getPage<Document>('/v1/documents', query);
  }
  retrieve(id: string): Promise<Document> {
    return this.client.get<Document>(`/v1/documents/${id}`);
  }
  updateMetadata(id: string, params: PatchDocumentMetadataParams): Promise<Document> {
    return this.client.patch<Document>(`/v1/documents/${id}`, { body: params });
  }
  /** Say that the text of a version is right, until a date. A new text takes it away. */
  verify(id: string, params: { readonly version: number; readonly until: string }): Promise<Document> {
    return this.client.put<Document>(`/v1/documents/${id}/verification`, { body: params });
  }
  unverify(id: string): Promise<Document> {
    return this.client.delete<Document>(`/v1/documents/${id}/verification`);
  }
  /** A wiki page stays in the trash for 30 days, and any other document is removed at once. `permanent` removes it at once. */
  del(id: string, options?: DeleteOptions): Promise<void> {
    return this.client.delete<void>(`/v1/documents/${id}`, options ? { query: { permanent: options.permanent } } : {});
  }
  /** Re-run ingest for a failed document. */
  retry(id: string): Promise<Document> {
    return this.client.post<Document>(`/v1/documents/${id}/retry`, { idempotent: true });
  }
  updateRaw(id: string, params: UpdateDocumentRawParams): Promise<Document> {
    return this.client.request<Document>('PUT', `/v1/documents/${id}/raw`, { body: params, idempotent: true });
  }
  updateFromUrl(id: string, params: UpdateDocumentFromUrlParams): Promise<Document> {
    return this.client.request<Document>('PUT', `/v1/documents/${id}/url`, { body: params, idempotent: true });
  }
  updateFile(id: string, form: FormData): Promise<Document> {
    return this.client.request<Document>('PUT', `/v1/documents/${id}/file`, { body: form, idempotent: true });
  }
  /** The file as it was uploaded. 404 when the service keeps no files, or the text came from elsewhere. */
  original(id: string): Promise<DocumentOriginal> {
    return this.client.get<DocumentOriginal>(`/v1/documents/${id}/original`);
  }
  /** Reads the text again from the uploaded file, and indexes it. */
  reprocess(id: string, params: ReprocessParams = {}): Promise<Document> {
    return this.client.post<Document>(`/v1/documents/${id}/reprocess`, { body: params, idempotent: true });
  }
  content(id: string): Promise<DocumentContent> {
    return this.client.get<DocumentContent>(`/v1/documents/${id}/content`);
  }
  summary(id: string): Promise<DocumentSummary> {
    return this.client.get<DocumentSummary>(`/v1/documents/${id}/summary`);
  }
}
