import { describe, expect, it } from 'vitest';

import { buildOkfIndex } from './okf-index.js';

const pages = [
  { name: 'Customers', path: 'tables/customers.md', description: 'The customer table.' },
  { name: 'Orders', path: 'tables/orders.md', description: 'The orders table.' },
  { name: 'Overview', description: 'Start here.' },
  { name: 'Pricing', categories: ['playbooks'], description: 'How pricing works.' },
];

describe('buildOkfIndex (deterministic OKF index.md)', () => {
  it('groups pages by top-level category with title + description entries', () => {
    const md = buildOkfIndex(pages);
    expect(md).toContain('# tables');
    expect(md).toContain('* [Customers](tables/customers.md) — The customer table.');
    expect(md).toContain('* [Orders](tables/orders.md) — The orders table.');
    expect(md).toContain('# playbooks');
    expect(md).toContain('Pricing');
  });

  it('places pages without a path/category under Ungrouped', () => {
    const md = buildOkfIndex(pages);
    expect(md).toContain('# Ungrouped');
    expect(md).toContain('Overview');
    expect(md).toContain('Start here.');
  });

  it('is deterministic — byte-identical on re-run (zero LLM)', () => {
    expect(buildOkfIndex(pages)).toBe(buildOkfIndex(pages));
  });

  it('sorts categories and pages stably', () => {
    const md = buildOkfIndex(pages);
    // 'Ungrouped' sorts last; 'playbooks' before 'tables'? no — alphabetical: playbooks, tables, Ungrouped
    expect(md.indexOf('# playbooks')).toBeLessThan(md.indexOf('# tables'));
    expect(md.indexOf('# tables')).toBeLessThan(md.indexOf('# Ungrouped'));
  });

  it('returns an empty-but-valid index for no pages', () => {
    expect(buildOkfIndex([])).toBe('');
  });
});
