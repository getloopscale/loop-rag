import { describe, expect, it } from 'vitest';

import { CursorPage, type PageResponse } from './pagination.js';

function pageOf(data: number[], hasMore: boolean, next: string | null): PageResponse<number> {
  return { data, has_more: hasMore, next };
}

describe('CursorPage (T2.1, ADR D6)', () => {
  it('test_iterates_single_page', async () => {
    let fetches = 0;
    const getNext = async (): Promise<CursorPage<number>> => {
      fetches += 1;
      throw new Error('unreachable on a single page');
    };
    const page = new CursorPage<number>(pageOf([1, 2], false, null), getNext);
    const out: number[] = [];
    for await (const x of page) out.push(x);
    expect(out).toEqual([1, 2]);
    expect(fetches).toBe(0); // no extra fetch on a single page
  });

  it('test_auto_fetches_subsequent_pages', async () => {
    const p2 = new CursorPage<number>(pageOf([3], false, null), async () => {
      throw new Error('no page 3');
    });
    const p1 = new CursorPage<number>(pageOf([1, 2], true, 'cursor-2'), async (cursor) => {
      expect(cursor).toBe('cursor-2');
      return p2;
    });
    expect(await p1.toArray()).toEqual([1, 2, 3]);
  });

  it('test_stops_when_has_more_false', async () => {
    const page = new CursorPage<number>(pageOf([1], false, 'ignored-when-has-more-false'), async () => {
      throw new Error('should not fetch');
    });
    expect(await page.toArray()).toEqual([1]);
  });

  it('test_empty_page_yields_nothing', async () => {
    const page = new CursorPage<number>(pageOf([], false, null), async () => {
      throw new Error('no');
    });
    expect(await page.toArray()).toEqual([]);
  });
});
