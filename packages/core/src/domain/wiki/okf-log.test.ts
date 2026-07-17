import { describe, expect, it } from 'vitest';

import { buildLogEntry, prependLogEntry } from './okf-log.js';

describe('buildLogEntry', () => {
  it('renders a dated block with wikilinked page names', () => {
    expect(buildLogEntry('2026-07-17', ['Customer', 'QoQ'])).toBe(
      '## 2026-07-17\n\n* Created [[customer]]\n* Created [[qoq]]\n',
    );
  });
  it('handles an empty run', () => {
    expect(buildLogEntry('2026-07-17', [])).toContain('(no pages drafted)');
  });
});

describe('prependLogEntry', () => {
  it('creates the header and adds the first entry', () => {
    const out = prependLogEntry('', '## 2026-07-17\n\n* Created [[a]]\n');
    expect(out.startsWith('# Directory Update Log\n')).toBe(true);
    expect(out).toContain('## 2026-07-17');
  });
  it('prepends newest-first, keeping prior entries', () => {
    const first = prependLogEntry('', '## 2026-07-16\n\n* Created [[old]]\n');
    const second = prependLogEntry(first, '## 2026-07-17\n\n* Created [[new]]\n');
    expect(second.indexOf('2026-07-17')).toBeLessThan(second.indexOf('2026-07-16'));
    expect(second).toContain('[[old]]');
    expect(second).toContain('[[new]]');
    // exactly one header
    expect(second.match(/# Directory Update Log/g)?.length).toBe(1);
  });
});
