import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ANSWER_PROMPT_ID, buildMessages } from './_internal/prompt.js';
import type { ScoredChunk } from 'looprag-contract/chunk';

function makeChunk(id: string, text: string): ScoredChunk {
  return {
    id,
    text,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id: 'doc_xxx',
    document_name: 'sample.txt',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

describe('buildMessages (R1.5 T2.2)', () => {
  it('buildMessages_emits_2_messages_system_plus_user', () => {
    const result = buildMessages('What is X?', [
      makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'X is foo.'),
    ]);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]?.role).toBe('system');
    expect(result.messages[1]?.role).toBe('user');
  });

  it('buildMessages_user_content_includes_context_chunks_with_markers', () => {
    const result = buildMessages('Q', [
      makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 'first text'),
    ]);
    expect(result.messages[1]?.content).toContain('[1234567] first text');
    expect(result.messages[1]?.content).toContain('Question: Q');
  });

  it('buildMessages_empty_chunks_user_content_is_question_only', () => {
    const result = buildMessages('My question', []);
    expect(result.messages[1]?.content).toBe('My question');
    expect(result.shortIdMap.size).toBe(0);
  });

  it('buildMessages_returns_shortIdMap_for_downstream_citation_extraction', () => {
    const chunk = makeChunk('chk_aaaaaaaaaaaaaaaaaaaa1234567', 't');
    const result = buildMessages('q', [chunk]);
    expect(result.shortIdMap.size).toBe(1);
    expect(result.shortIdMap.get('1234567')).toBe(chunk);
  });

  it('buildMessages_system_prompt_instructs_marker_usage_verbatim', () => {
    const result = buildMessages('q', []);
    const sys = result.messages[0]?.content ?? '';
    // Must contain explicit instruction with example marker
    expect(sys).toMatch(/\[[a-z0-9]{7}\]/i);
    expect(sys.toLowerCase()).toContain('marker');
    expect(sys.toLowerCase()).toContain('cannot answer');
  });

  it('identifies the prompt by its own text', () => {
    const sys = buildMessages('q', []).messages[0]?.content ?? '';
    const idOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

    expect(ANSWER_PROMPT_ID).toBe(idOf(sys));
  });
});
