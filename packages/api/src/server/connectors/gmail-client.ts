/**
 * ROADMAP-v4 M1 (T1.2) — the googleapis-backed `GmailClient`.
 *
 * Wraps `@googleapis/gmail` v1 (Rule 9 — the official client knows Gmail's base64url
 * body encoding + history semantics; it shares googleapis-common with the Drive client,
 * ADR-1). Isolated behind the `GmailClient` port so the connector logic
 * stays hermetic-testable with a fake. A 429/5xx is mapped to a typed `GmailApiError`
 * (Rule 8 — never a bare crash).
 */
import { auth as googleAuth, gmail as googleGmail, type gmail_v1 } from '@googleapis/gmail';

import { GmailApiError, GmailHistoryExpiredError, type GmailClient, type GmailMessageContent } from './gmail-connector.js';

function toGmailApiError(err: unknown): GmailApiError {
  const e = err as { code?: number; status?: number; message?: string };
  const status = e.code ?? e.status ?? 0;
  return new GmailApiError(`Gmail API error (${status}): ${e.message ?? 'unknown'}`, status);
}

/** Decode a Gmail base64url body part to a UTF-8 string. */
function decodeBody(data: string | null | undefined): string {
  if (data == null || data === '') return '';
  return Buffer.from(data, 'base64url').toString('utf8');
}

/** Recursively find the first part of `mime` with a body anywhere in the (possibly nested) MIME tree. */
function findPart(payload: gmail_v1.Schema$MessagePart, mime: string): gmail_v1.Schema$MessagePart | undefined {
  if (payload.mimeType === mime && payload.body?.data != null) return payload;
  for (const p of payload.parts ?? []) {
    const found = findPart(p, mime);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Extract the message body — prefer text/plain, else text/html, searching the WHOLE MIME
 * tree (review: a `multipart/mixed[multipart/alternative[...], attachment]` message hides the
 * text parts one level down; a non-recursive search returned an empty body). Falls back to a
 * single-part payload body.
 */
export function extractBody(payload: gmail_v1.Schema$MessagePart | undefined): { body: string; bodyIsHtml: boolean } {
  if (payload === undefined) return { body: '', bodyIsHtml: false };
  const plain = findPart(payload, 'text/plain');
  if (plain?.body?.data != null) return { body: decodeBody(plain.body.data), bodyIsHtml: false };
  const html = findPart(payload, 'text/html');
  if (html?.body?.data != null) return { body: decodeBody(html.body.data), bodyIsHtml: true };
  // Single-part message: the body hangs directly off the payload.
  if (payload.body?.data != null) return { body: decodeBody(payload.body.data), bodyIsHtml: payload.mimeType === 'text/html' };
  return { body: '', bodyIsHtml: false };
}

function header(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

export function createGmailClient(accessToken: string): GmailClient {
  const auth = new googleAuth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  const gmail = googleGmail({ version: 'v1', auth });

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw toGmailApiError(err);
    }
  }

  return {
    async listMessageIds(): Promise<string[]> {
      return guarded(async () => {
        const ids: string[] = [];
        let pageToken: string | undefined;
        do {
          const res = await gmail.users.messages.list({ userId: 'me', maxResults: 500, ...(pageToken !== undefined ? { pageToken } : {}) });
          for (const m of res.data.messages ?? []) if (m.id != null) ids.push(m.id);
          pageToken = res.data.nextPageToken ?? undefined;
        } while (pageToken !== undefined);
        return ids;
      });
    },

    async getLatestHistoryId(): Promise<string> {
      return guarded(async () => {
        const res = await gmail.users.getProfile({ userId: 'me' });
        return res.data.historyId ?? '';
      });
    },

    async listHistory(startHistoryId: string): Promise<{ addedIds: string[]; deletedIds: string[]; newHistoryId: string }> {
      try {
        const addedIds = new Set<string>();
        const deletedIds = new Set<string>();
        let newHistoryId = startHistoryId;
        let pageToken: string | undefined;
        do {
          const res = await gmail.users.history.list({ userId: 'me', startHistoryId, ...(pageToken !== undefined ? { pageToken } : {}) });
          if (res.data.historyId != null) newHistoryId = res.data.historyId;
          for (const h of res.data.history ?? []) {
            for (const a of h.messagesAdded ?? []) if (a.message?.id != null) addedIds.add(a.message.id);
            for (const d of h.messagesDeleted ?? []) if (d.message?.id != null) deletedIds.add(d.message.id);
          }
          pageToken = res.data.nextPageToken ?? undefined;
        } while (pageToken !== undefined);
        // A message both added and deleted in the window is a net delete.
        for (const id of deletedIds) addedIds.delete(id);
        return { addedIds: [...addedIds], deletedIds: [...deletedIds], newHistoryId };
      } catch (err) {
        const e = err as { code?: number; status?: number };
        // Gmail returns 404 when startHistoryId is too old (~1 week retention) → the caller
        // must fall back to a full sync (a stuck cursor would 404 forever otherwise).
        if ((e.code ?? e.status) === 404) {
          throw new GmailHistoryExpiredError(startHistoryId);
        }
        throw toGmailApiError(err);
      }
    },

    async getMessage(id: string): Promise<GmailMessageContent> {
      return guarded(async () => {
        const res = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
        const payload = res.data.payload ?? undefined;
        const headers = payload?.headers ?? [];
        const { body, bodyIsHtml } = extractBody(payload);
        return {
          subject: header(headers, 'Subject'),
          from: header(headers, 'From'),
          date: header(headers, 'Date'),
          body,
          bodyIsHtml,
        };
      });
    },
  };
}
