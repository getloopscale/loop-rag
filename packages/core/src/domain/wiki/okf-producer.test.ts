import { describe, expect, it } from 'vitest';

import type { Extraction } from '../extraction/graph-extractor.js';
import { buildOkfWikiPages, sanitizeConceptName } from './okf-producer.js';

const extraction: Extraction = {
  entities: [
    { name: 'Revenue', normalizedName: 'revenue', mentionCount: 9, type: 'metric' },
    { name: 'Customers', normalizedName: 'customers', mentionCount: 5, type: 'entity' },
    { name: 'Pricing', normalizedName: 'pricing', mentionCount: 3, type: 'entity' },
  ],
  edges: [{ srcNormalizedName: 'revenue', dstNormalizedName: 'customers', weight: 2 }],
};

describe('sanitizeConceptName', () => {
  it('strips wikilink/markdown metacharacters and control chars (injection-safe)', () => {
    const out = sanitizeConceptName('Evil]] {{inject}}\n# hack');
    expect(out).not.toContain(']]');
    expect(out).not.toContain('[[');
    expect(out).not.toContain('\n');
    expect(out.trim()).not.toBe('');
  });
});

describe('buildOkfWikiPages', () => {
  it('drafts one OKF concept page per entity with type: concept frontmatter', () => {
    const drafts = buildOkfWikiPages(extraction);
    expect(drafts).toHaveLength(3);
    for (const d of drafts) {
      expect(d.content.startsWith('---\n')).toBe(true);
      expect(d.content).toContain('type: concept');
    }
    expect(drafts.map((d) => d.name).sort()).toEqual(['Customers', 'Pricing', 'Revenue']);
  });

  it('cross-links co-occurring concepts with wikilinks', () => {
    const drafts = buildOkfWikiPages(extraction);
    const revenue = drafts.find((d) => d.name === 'Revenue');
    expect(revenue?.content).toContain('[[customers]]');
  });

  it('caps the number of drafts at the limit (top-N by mention count)', () => {
    const drafts = buildOkfWikiPages(extraction, { limit: 2 });
    expect(drafts).toHaveLength(2);
    // top-2 by mentionCount: Revenue(9) + Customers(5), not Pricing(3)
    expect(drafts.map((d) => d.name).sort()).toEqual(['Customers', 'Revenue']);
  });

  it('only cross-links to concepts that are themselves drafted (no dangling to culled entities)', () => {
    // limit=1 keeps only Revenue; its edge to customers must NOT produce a link (customers not drafted)
    const drafts = buildOkfWikiPages(extraction, { limit: 1 });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.content).not.toContain('[[customers]]');
  });

  it('is deterministic — same extraction yields byte-identical drafts', () => {
    expect(buildOkfWikiPages(extraction)).toEqual(buildOkfWikiPages(extraction));
  });
});
