/**
 * ROADMAP-v4 M1 (T1.2) — the Gmail connector.
 *
 * Implements the domain `Connector` port over the `GmailClient` port (DIP, hermetic-
 * testable with a fake). Message model (not file): first sync = `messages.list` + the
 * mailbox `historyId` baseline; later syncs = `history.list(historyId)` (added/deleted
 * deltas only). The Gmail message id is the stable `external_id`. `fetch` composes the
 * header lines + body; an HTML body is converted to text via the existing `fileToText`
 * (the text/html loader), matching how every other connector normalizes content.
 */
import type { Connector, DiscoverResult, SourceContent, SourceRef } from 'looprag-core/connectors';

import { fileToText } from '../ingest/file-to-text.js';

/** The extracted content of one Gmail message (headers + decoded body). */
export interface GmailMessageContent {
  readonly subject: string;
  readonly from: string;
  readonly date: string;
  readonly body: string;
  readonly bodyIsHtml: boolean;
}

/** Narrow port over the Gmail API (the DIP boundary; googleapis impl in `gmail-client.ts`). */
export interface GmailClient {
  listMessageIds(): Promise<string[]>;
  getLatestHistoryId(): Promise<string>;
  listHistory(startHistoryId: string): Promise<{ addedIds: string[]; deletedIds: string[]; newHistoryId: string }>;
  getMessage(id: string): Promise<GmailMessageContent>;
}

/** Raised on a Gmail API failure (429/5xx) — typed, carries the HTTP status. */
export class GmailApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GmailApiError';
    this.status = status;
  }
}

/** Raised when a `historyId` is too old (Gmail 404) — the connector falls back to a full sync. */
export class GmailHistoryExpiredError extends Error {
  constructor(historyId: string) {
    super(`Gmail historyId ${historyId} expired — a full re-sync is required`);
    this.name = 'GmailHistoryExpiredError';
  }
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

function messageRef(id: string, removed: boolean): SourceRef {
  return { externalId: id, name: id, mimeType: 'text/plain', removed };
}

export function createGmailConnector(client: GmailClient): Connector {
  async function fullSync(): Promise<DiscoverResult> {
    // Enumerate all message ids + capture the mailbox historyId baseline.
    const [ids, nextCursor] = await Promise.all([client.listMessageIds(), client.getLatestHistoryId()]);
    return { sources: fromArray(ids.map((id) => messageRef(id, false))), nextCursor };
  }

  return {
    providerId: 'gmail',
    reportsRemovals: true,

    async discover(cursor?: string): Promise<DiscoverResult> {
      if (cursor === undefined || cursor === '') return fullSync();
      // Incremental sync: only the added/deleted deltas since the historyId.
      let delta: { addedIds: string[]; deletedIds: string[]; newHistoryId: string };
      try {
        delta = await client.listHistory(cursor);
      } catch (err) {
        // An expired historyId (Gmail 404) → the cursor is unusable; fall back to a full sync
        // (unchanged messages are cheap no-ops via the sha-dedup — no data loss).
        if (err instanceof GmailHistoryExpiredError) return fullSync();
        throw err;
      }
      const sources = [
        ...delta.addedIds.map((id) => messageRef(id, false)),
        ...delta.deletedIds.map((id) => messageRef(id, true)),
      ];
      return { sources: fromArray(sources), nextCursor: delta.newHistoryId };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const m = await client.getMessage(ref.externalId);
      const bodyText = m.bodyIsHtml ? await fileToText(Buffer.from(m.body, 'utf8'), 'text/html', ref.name) : m.body;
      const text = `Subject: ${m.subject}\nFrom: ${m.from}\nDate: ${m.date}\n\n${bodyText}`;
      return { text, mimeType: 'text/plain', origin: { author: m.from, createdAt: m.date } };
    },
  };
}
