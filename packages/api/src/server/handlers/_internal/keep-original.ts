import type { Context } from 'hono';

import { OriginalStorageError, type Originals, type UploadedFile } from '../../originals/originals.js';
import { createJsonLogger } from '../../shared/logger.js';

const log = createJsonLogger();

/** The id of the stored file, nothing when the service keeps no files, or the answer to a storage that failed. */
export async function keepOriginal(
  c: Context,
  originals: Originals | undefined,
  workspaceId: string,
  file: UploadedFile,
): Promise<string | undefined | Response> {
  if (originals === undefined) return undefined;
  try {
    return await originals.keep(workspaceId, file);
  } catch (error) {
    if (error instanceof OriginalStorageError) return storageUnavailable(c, error);
    throw error;
  }
}

/** The caller can send the request again. The reason stays in the log: it can name the bucket. */
export function storageUnavailable(c: Context, error: OriginalStorageError): Response {
  log.error({ error: error.message }, 'originals.storage_failed');
  return c.json({ error: 'storage_unavailable', detail: 'the storage of the original files did not answer' }, 503);
}
