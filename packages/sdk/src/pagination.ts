/**
 * Cursor auto-pagination for `@usetheo/rag-sdk` (plan r4-sdk-typescript T2.1, ADR D6).
 *
 * `CursorPage<T>` implements `AsyncIterable<T>`: `for await (const x of page)`
 * yields every item across pages, auto-fetching the next via the cursor until
 * `has_more` is false. Modeled on openai-node's `CursorPage`.
 */

/** The list envelope returned by the API's cursor-paginated endpoints. */
export interface PageResponse<T> {
  readonly data: readonly T[];
  readonly has_more: boolean;
  readonly next: string | null;
}

/** One page of a cursor-paginated list, iterable across all subsequent pages. */
export class CursorPage<T> implements AsyncIterable<T> {
  readonly data: readonly T[];
  readonly has_more: boolean;
  readonly next: string | null;
  private readonly getNextPage: (cursor: string) => Promise<CursorPage<T>>;

  constructor(page: PageResponse<T>, getNextPage: (cursor: string) => Promise<CursorPage<T>>) {
    this.data = page.data;
    this.has_more = page.has_more;
    this.next = page.next;
    this.getNextPage = getNextPage;
  }

  /** True when another page can be fetched. */
  hasNextPage(): boolean {
    return this.has_more && this.next != null && this.next !== '';
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let page: CursorPage<T> = this;
    for (;;) {
      for (const item of page.data) yield item;
      if (!page.hasNextPage()) return;
      page = await page.getNextPage(page.next as string);
    }
  }

  /** Collect every item across all pages into an array. */
  async toArray(): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this) out.push(item);
    return out;
  }
}
