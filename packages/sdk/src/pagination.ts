/**
 * Cursor auto-pagination for `@usetheo/rag-sdk` (plan r4-sdk-typescript T2.1, ADR D6).
 *
 * `CursorPage<T>` implements `AsyncIterable<T>`: `for await (const x of page)`
 * yields every item across pages, auto-fetching the next via `next_cursor` until
 * it is null/absent.
 *
 * The envelope matches the LIVE API (review B1/H4): `{ items, next_cursor? }`.
 * Cursor endpoints (chunks: numeric index; webhooks: string) carry `next_cursor`.
 * Offset endpoints (collections/documents/members/api-keys) return `{ items }`
 * with NO cursor — for those `hasNextPage()` is false (single page); fetch more
 * by passing an explicit `offset` query (the server ignores `cursor` there).
 */

/** The list envelope returned by the API's list endpoints. */
export interface PageResponse<T> {
  readonly items: readonly T[];
  /** Present only on cursor-paginated endpoints (chunks=number, webhooks=string). */
  readonly next_cursor?: string | number | null;
}

/** One page of a list, iterable across all subsequent cursor pages. */
export class CursorPage<T> implements AsyncIterable<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | number | null;
  private readonly getNextPage: (cursor: string) => Promise<CursorPage<T>>;

  constructor(page: PageResponse<T>, getNextPage: (cursor: string) => Promise<CursorPage<T>>) {
    this.items = page.items;
    this.next_cursor = page.next_cursor ?? null;
    this.getNextPage = getNextPage;
  }

  /** True when another page can be fetched via `next_cursor`. */
  hasNextPage(): boolean {
    return this.next_cursor != null && this.next_cursor !== '';
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let page: CursorPage<T> = this;
    for (;;) {
      for (const item of page.items) yield item;
      if (!page.hasNextPage()) return;
      page = await page.getNextPage(String(page.next_cursor));
    }
  }

  /** Collect every item across all pages into an array. */
  async toArray(): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this) out.push(item);
    return out;
  }
}
