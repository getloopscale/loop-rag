/**
 * M12 connector-foundation (T3.1) — the googleapis-backed `DriveClient`.
 *
 * Wraps `googleapis` Drive v3 (Rule 9 — official client for files.list / export
 * / changes). Isolated behind the `DriveClient` port so the connector logic
 * stays hermetic-testable. A 429/5xx from Drive is mapped to a typed
 * `DriveApiError` (Unbreakable Rule 8 — never a bare crash).
 */
import { google } from 'googleapis';

import {
  DriveApiError,
  type DriveChange,
  type DriveClient,
  type DriveFile,
} from './google-drive-connector.js';

/** Google Docs export to plain text; other types are fetched as media. */
const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';

function toDriveApiError(err: unknown): DriveApiError {
  const e = err as { code?: number; status?: number; message?: string };
  const status = e.code ?? e.status ?? 0;
  return new DriveApiError(`Google Drive API error (${status}): ${e.message ?? 'unknown'}`, status);
}

/** Retryable = rate-limit or server error. */
function isRetryable(err: unknown): boolean {
  const status = (err as { code?: number; status?: number }).code ?? (err as { status?: number }).status ?? 0;
  return status === 429 || status >= 500;
}

export function createGoogleDriveClient(accessToken: string): DriveClient {
  // Use googleapis' OWN bundled OAuth2 client so the auth types align with the
  // `google.drive({auth})` overload (a top-level google-auth-library version can
  // differ from the one googleapis bundles).
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  const drive = google.drive({ version: 'v3', auth });

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      // Map every Drive failure to a typed error; retryable ones keep their
      // status so the sync worker can back off + leave the cursor intact.
      if (isRetryable(err)) throw toDriveApiError(err);
      throw toDriveApiError(err);
    }
  }

  return {
    async listFiles(): Promise<DriveFile[]> {
      return guarded(async () => {
        const res = await drive.files.list({
          fields: 'files(id,name,mimeType,modifiedTime)',
          pageSize: 1000,
        });
        return (res.data.files ?? []).map((f) => ({
          id: f.id ?? '',
          name: f.name ?? '',
          mimeType: f.mimeType ?? '',
          ...(f.modifiedTime != null ? { modifiedTime: f.modifiedTime } : {}),
        }));
      });
    },

    async getStartPageToken(): Promise<string> {
      return guarded(async () => {
        const res = await drive.changes.getStartPageToken({});
        return res.data.startPageToken ?? '';
      });
    },

    async listChanges(pageToken: string): Promise<{ changes: DriveChange[]; newStartPageToken: string }> {
      return guarded(async () => {
        const res = await drive.changes.list({
          pageToken,
          fields: 'newStartPageToken,changes(fileId,removed,file(id,name,mimeType,modifiedTime))',
        });
        const changes: DriveChange[] = (res.data.changes ?? []).map((c) => ({
          fileId: c.fileId ?? '',
          removed: c.removed ?? false,
          ...(c.file != null
            ? {
                file: {
                  id: c.file.id ?? '',
                  name: c.file.name ?? '',
                  mimeType: c.file.mimeType ?? '',
                  ...(c.file.modifiedTime != null ? { modifiedTime: c.file.modifiedTime } : {}),
                },
              }
            : {}),
        }));
        return { changes, newStartPageToken: res.data.newStartPageToken ?? pageToken };
      });
    },

    async exportText(fileId: string, mimeType: string): Promise<string> {
      return guarded(async () => {
        if (mimeType === GOOGLE_DOC_MIME) {
          const res = await drive.files.export({ fileId, mimeType: 'text/plain' }, { responseType: 'text' });
          return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
        }
        const res = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'text' });
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      });
    },
  };
}
