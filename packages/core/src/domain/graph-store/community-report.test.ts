import { describe, expect, it } from 'vitest';

import {
  buildReportContext,
  CommunityReportError,
  parseReportResponse,
  renderFullContent,
  reportPromptMessages,
  reportSha,
} from './community-report.js';

describe('community-report (pure)', () => {
  it('report_sha_is_deterministic_and_order_independent', () => {
    const a = reportSha(['e2', 'e1', 'e3'], ['c2', 'c1']);
    const b = reportSha(['e1', 'e3', 'e2'], ['c1', 'c2']); // shuffled
    expect(a).toBe(b);
    // different content → different sha
    expect(reportSha(['e1'], ['c1'])).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('build_report_context_lists_members_and_truncates_to_budget', () => {
    const ctx = buildReportContext({ communityKey: '0:0', members: [{ id: 'e1', name: 'Acme' }, { id: 'e2', name: 'Beta' }] });
    expect(ctx).toContain('Community 0:0');
    expect(ctx).toContain('1. Acme');
    expect(ctx).toContain('2. Beta');
    // budget truncation
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `e${i}`, name: `Entity${i}` }));
    const capped = buildReportContext({ communityKey: '0:0', members: many }, 200);
    expect(capped.length).toBeLessThanOrEqual(200);
  });

  it('build_report_context_includes_relationships_sorted_by_weight', () => {
    const ctx = buildReportContext({
      communityKey: '0:0',
      members: [{ id: 'e1', name: 'Acme' }, { id: 'e2', name: 'Beta' }, { id: 'e3', name: 'Gamma' }],
      relationships: [
        { src: 'Acme', dst: 'Beta', weight: 1 },
        { src: 'Beta', dst: 'Gamma', weight: 9 },
      ],
    });
    expect(ctx).toContain('Relationships between these entities:');
    // higher-weight relationship appears before the lower-weight one (sorted desc)
    expect(ctx.indexOf('Beta -- Gamma (weight 9)')).toBeLessThan(ctx.indexOf('Acme -- Beta (weight 1)'));
  });

  it('report_prompt_includes_context_and_schema_and_word_cap', () => {
    const msgs = reportPromptMessages('THE CONTEXT', 250);
    expect(msgs[0]!.role).toBe('system');
    expect(msgs[0]!.content).toContain('"title"');
    expect(msgs[0]!.content).toContain('under 250 words');
    expect(msgs[1]!.role).toBe('user');
    expect(msgs[1]!.content).toBe('THE CONTEXT');
  });

  it('parse_report_response_validates_shape', () => {
    const parsed = parseReportResponse(
      '{"title":"T","summary":"S","findings":[{"summary":"f1","explanation":"e1"}]}',
    );
    expect(parsed.title).toBe('T');
    expect(parsed.summary).toBe('S');
    expect(parsed.findings).toEqual([{ summary: 'f1', explanation: 'e1' }]);
  });

  it('parse_report_response_strips_markdown_fences', () => {
    const parsed = parseReportResponse('```json\n{"title":"T","summary":"S","findings":[]}\n```');
    expect(parsed.title).toBe('T');
    expect(parsed.findings).toEqual([]);
  });

  it('parse_report_response_rejects_malformed_json', () => {
    // Negative case: garbage → typed error, not a crash.
    expect(() => parseReportResponse('not json at all')).toThrow(CommunityReportError);
    // valid JSON but wrong shape → typed error
    expect(() => parseReportResponse('{"foo":1}')).toThrow(CommunityReportError);
  });

  it('render_full_content_builds_markdown', () => {
    const md = renderFullContent({ title: 'T', summary: 'S', findings: [{ summary: 'F', explanation: 'E' }] });
    expect(md).toBe('# T\n\nS\n\n## F\n\nE');
  });
});
