import { describe, expect, it } from 'vitest';

import { buildBundleEntries, bundleEntryPath } from './okf-bundle.js';

describe('bundleEntryPath (zip-slip-safe)', () => {
  it('keeps a normalized .md path', () => {
    expect(bundleEntryPath({ name: 'Customers', path: 'tables/customers.md', body: '' })).toBe('tables/customers.md');
  });
  it('neutralizes a traversal payload (never escapes the root)', () => {
    expect(bundleEntryPath({ name: 'Evil', path: '../../etc/evil.md', body: '' })).toBe('etc/evil.md');
  });
  it('derives <slug>.md when no path is given', () => {
    expect(bundleEntryPath({ name: 'Q3 Revenue', body: '' })).toBe('q3-revenue.md');
  });
  it('appends .md when the path has no extension', () => {
    expect(bundleEntryPath({ name: 'X', path: 'tables/customers', body: '' })).toBe('tables/customers.md');
  });
});

describe('buildBundleEntries', () => {
  const pages = [
    { name: 'Customers', path: 'tables/customers.md', type: 'metric', description: 'The customers.', tags: ['revenue'], body: 'Body A.' },
    { name: 'Overview', description: 'Start here.', body: 'Body B.' },
  ];

  it('re-serializes OKF frontmatter + body per page', () => {
    const entries = buildBundleEntries(pages);
    const cust = entries.find((e) => e.path === 'tables/customers.md');
    expect(cust?.content).toContain('type: metric');
    expect(cust?.content).toContain('description: The customers.');
    expect(cust?.content).toContain('tags: [revenue]');
    expect(cust?.content).toContain('path: tables/customers.md');
    expect(cust?.content.trimEnd().endsWith('Body A.')).toBe(true);
  });

  it('includes a generated index.md at the root', () => {
    const entries = buildBundleEntries(pages);
    const index = entries.find((e) => e.path === 'index.md');
    expect(index).toBeDefined();
    expect(index?.content).toContain('# tables');
    expect(index?.content).toContain('Customers');
  });

  it('never emits an entry path containing ..', () => {
    const entries = buildBundleEntries([{ name: 'Evil', path: '../../../../root/.ssh/authorized_keys.md', body: 'x' }]);
    for (const e of entries) expect(e.path).not.toContain('..');
  });
});
