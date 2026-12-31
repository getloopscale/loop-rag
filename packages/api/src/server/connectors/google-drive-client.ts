/** `DriveClient` over the official client of the Drive API. A failure is a `DriveApiError` with its status. */
import { auth as googleAuth, drive as googleDrive } from '@googleapis/drive';

import {
  DriveApiError,
  type DriveChange,
  type DriveClient,
  type DriveFile,
  type DrivePermission,
} from './google-drive-connector.js';

const FILE = 'id,name,mimeType,modifiedTime,createdTime,webViewLink,owners(displayName),size,trashed';
const PERMISSIONS = 'permissions(type,emailAddress,domain,allowFileDiscovery,expirationTime,deleted,view)';
/** Drive says that it was asked too much with 403, which for a file means that it cannot be read. */
const ASKED_TOO_MUCH = /rateLimitExceeded|userRateLimitExceeded/i;

function toDriveApiError(err: unknown): DriveApiError {
  const e = err as { code?: number | string; status?: number; message?: string; response?: { data?: unknown } };
  const status = e.status ?? (Number(e.code) || 0);
  // The body is bytes when a file was asked for.
  const data = e.response?.data;
  const body = data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : (JSON.stringify(data) ?? '');
  const real = status === 403 && ASKED_TOO_MUCH.test(body) ? 429 : status;
  return new DriveApiError(`Google Drive API error (${real}): ${e.message ?? 'unknown'}`, real);
}

interface RawFile {
  readonly id?: string | null;
  readonly name?: string | null;
  readonly mimeType?: string | null;
  readonly modifiedTime?: string | null;
  readonly createdTime?: string | null;
  readonly webViewLink?: string | null;
  readonly owners?: readonly { displayName?: string | null }[] | null;
  readonly size?: string | null;
  readonly trashed?: boolean | null;
  readonly permissions?: readonly object[] | null;
}

/** Drive leaves out what does not apply, or sends it as null. */
const toPermission = (raw: object): DrivePermission =>
  Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null)) as unknown as DrivePermission;

function toDriveFile(f: RawFile): DriveFile {
  return {
    id: f.id ?? '',
    name: f.name ?? '',
    mimeType: f.mimeType ?? '',
    trashed: f.trashed === true,
    origin: { url: f.webViewLink ?? undefined, author: f.owners?.[0]?.displayName ?? undefined, createdAt: f.createdTime ?? undefined },
    ...(f.modifiedTime == null ? {} : { modifiedTime: f.modifiedTime }),
    ...(f.size == null ? {} : { size: Number(f.size) }),
    ...(f.permissions == null ? {} : { permissions: f.permissions.map(toPermission) }),
  };
}

export function createGoogleDriveClient(accessToken: string, rootUrl?: string): DriveClient {
  // Use the OAuth2 client bundled with @googleapis/drive so the auth types align with the
  // `drive({auth})` overload (a top-level google-auth-library version can differ from the
  // one the client bundles). The per-API package replaces the `googleapis` umbrella, whose
  // type surface for every Google API made the api TypeScript program 3.6M declaration
  // lines and the type-aware lint exceed a 2 GB heap (#317).
  const auth = new googleAuth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  const drive = googleDrive({ version: 'v3', auth, ...(rootUrl === undefined ? {} : { rootUrl }) });

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw toDriveApiError(err);
    }
  }

  return {
    listFiles: () =>
      guarded(async () => {
        const files: DriveFile[] = [];
        let pageToken: string | undefined;
        do {
          const { data } = await drive.files.list({
            fields: `nextPageToken,files(${FILE},${PERMISSIONS})`,
            pageSize: 1000,
            ...(pageToken === undefined ? {} : { pageToken }),
          });
          files.push(...(data.files ?? []).map(toDriveFile));
          pageToken = data.nextPageToken ?? undefined;
        } while (pageToken !== undefined);
        return files;
      }),

    accountEmail: () =>
      guarded(async () => {
        const { data } = await drive.about.get({ fields: 'user(emailAddress)' });
        if (!data.user?.emailAddress) throw new Error('no address of the account');
        return data.user.emailAddress;
      }),

    getStartPageToken: () =>
      guarded(async () => {
        const { data } = await drive.changes.getStartPageToken({});
        if (!data.startPageToken) throw new Error('no start page token');
        return data.startPageToken;
      }),

    listChanges: (from) =>
      guarded(async () => {
        const changes: DriveChange[] = [];
        let pageToken = from;
        for (;;) {
          const { data } = await drive.changes.list({
            pageToken,
            pageSize: 1000,
            fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE}))`,
          });
          for (const { fileId, removed, file } of data.changes ?? []) {
            if (!fileId) continue; // a change of a shared drive, and not of a file
            changes.push({ fileId, removed: removed ?? false, ...(file == null ? {} : { file: toDriveFile(file) }) });
          }
          // Only the last page says where the next run starts.
          if (data.nextPageToken == null) return { changes, newStartPageToken: data.newStartPageToken ?? pageToken };
          pageToken = data.nextPageToken;
        }
      }),

    download: (fileId) =>
      guarded(async () => {
        const { data } = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
        return Buffer.from(data as unknown as ArrayBuffer);
      }),

    export: (fileId, mimeType) =>
      guarded(async () => {
        const { data } = await drive.files.export({ fileId, mimeType }, { responseType: 'arraybuffer' });
        return Buffer.from(data as ArrayBuffer);
      }),
  };
}
