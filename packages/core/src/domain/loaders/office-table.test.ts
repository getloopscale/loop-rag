import { describe, expect, it } from 'vitest';

import { gridToMarkdown } from './office-table.js';

/** Split a markdown table row on the pipes a renderer treats as cell separators:
 * a pipe preceded by an even run of backslashes (zero included). */
function cellCount(row: string): number {
  let separators = 0;
  for (let i = 0; i < row.length; i++) {
    if (row[i] !== '|') continue;
    let slashes = 0;
    for (let k = i - 1; k >= 0 && row[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 0) separators++;
  }
  return separators - 1;
}

describe('gridToMarkdown cell escaping', () => {
  // #322 — `a\|b` became `a\\|b`: the escaped backslash left the pipe bare, so the
  // cell split in two and every later column shifted in the chunk.
  it('keeps a cell holding a backslash before a pipe in one column', () => {
    const md = gridToMarkdown({ rows: [['h1', 'h2'], ['a\\|b', 'c']] });
    const body = md.split('\n')[2] ?? '';
    expect(body).toBe('| a\\\\\\|b | c |');
    expect(cellCount(body)).toBe(2);
  });

  it('escapes a bare pipe and a trailing backslash', () => {
    const md = gridToMarkdown({ rows: [['h1', 'h2'], ['x|y', 'end\\']] });
    const body = md.split('\n')[2] ?? '';
    expect(body).toBe('| x\\|y | end\\\\ |');
    expect(cellCount(body)).toBe(2);
  });
});
