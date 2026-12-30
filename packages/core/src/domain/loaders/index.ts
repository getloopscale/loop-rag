export { createHtmlMarkdownLoader, htmlToMarkdown, linksInHtml } from './html-to-markdown.js';
export { createRehypeHtmlLoader } from './rehype-html-loader.js';
export { createRemarkMdLoader } from './remark-md-loader.js';
export { createTxtLoader } from './txt-loader.js';
export { createUnpdfLoader } from './unpdf-loader.js';
// M8 document format breadth
export { createOfficeLoader } from './office-loader.js';
export type { OfficeLoaderOptions } from './office-loader.js';
export { createCsvLoader } from './csv-loader.js';
export { createOcrLoader } from './ocr-loader.js';
export { ocrEngineLimit } from './picture-reader.js';
export type { OcrLoaderOptions } from './ocr-loader.js';
export { createAudioLoader } from './audio-loader.js';
export type { AudioLoaderOptions } from './audio-loader.js';
export { createVideoLoader } from './video-loader.js';
export type { VideoLoaderOptions } from './video-loader.js';
// ROADMAP-v2 M3 — replays serialized LoadedChunks so upload-path per-chunk modality survives the worker.
export { createReplayLoader } from './replay-loader.js';
// ROADMAP-v3 M4 — optional docling hi_res PDF backend (weak-coupled: injectable convert, stdlib fetch).
export { createDoclingLoader, createDoclingConvert } from './docling-loader.js';
export type { DoclingConvert, DoclingLoaderOptions, DoclingConvertOptions } from './docling-loader.js';
export { mapDoclingToChunks } from './docling-map.js';
export type { DoclingDocument } from './docling-types.js';
// #103 ocr-gap — page count for image-only PDF detection (unpdf lives in core).
export { pdfPageCount, scannedPages } from './pdf-images.js';
export type { PdfProxyLoader } from './pdf-images.js';
export type {
  LoadOptions,
  LoadedChunk,
  LoadedChunkMeta,
  Loader,
} from './types.js';
export { LoaderError } from './types.js';
