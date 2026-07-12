import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ENTITY_TYPES,
  extractionSha,
  parseExtraction,
  renderExtractionPrompt,
} from './llm-entity-extractor.js';

// ROADMAP-v6 M0 (T1.1) — the PURE ported MS-GraphRAG extraction module: prompt
// render + deterministic fail-soft tuple parser. No I/O, no LLM: unit-testable.
// Delimiters ported (MIT): TUPLE `<|>`, RECORD `##`, COMPLETION `<|COMPLETE|>`.

const CANONICAL =
  '("entity"<|>ADA LOVELACE<|>PERSON<|>A mathematician who wrote the first algorithm)##' +
  '("entity"<|>ANALYTICAL ENGINE<|>ORGANIZATION<|>A mechanical general-purpose computer)##' +
  '("relationship"<|>ADA LOVELACE<|>ANALYTICAL ENGINE<|>Ada wrote programs for the engine<|>9)##' +
  '<|COMPLETE|>';

describe('parseExtraction (ROADMAP-v6 M0 T1.1)', () => {
  it('test_parse_extraction_reads_entities_and_relationships', () => {
    const { entities, relationships } = parseExtraction(CANONICAL);
    expect(entities).toHaveLength(2);
    expect(entities[0]).toEqual({
      name: 'ADA LOVELACE',
      type: 'PERSON',
      description: 'A mathematician who wrote the first algorithm',
    });
    expect(entities[1]?.type).toBe('ORGANIZATION');
    expect(relationships).toHaveLength(1);
    expect(relationships[0]).toEqual({
      src: 'ADA LOVELACE',
      dst: 'ANALYTICAL ENGINE',
      description: 'Ada wrote programs for the engine',
      weight: 9,
    });
  });

  it('test_parse_extraction_fail_soft_on_malformed', () => {
    // A malformed entity (too few fields), a relationship with a non-numeric
    // strength (→ weight 1.0), and the completion token — none throw.
    const raw =
      '("entity"<|>ONLY TWO FIELDS)##' +
      '("relationship"<|>A<|>B<|>related<|>not-a-number)##' +
      '("entity"<|>VALID<|>PERSON<|>desc)##' +
      '<|COMPLETE|>';
    const { entities, relationships } = parseExtraction(raw);
    expect(entities).toHaveLength(1); // the malformed 2-field entity is skipped
    expect(entities[0]?.name).toBe('VALID');
    expect(relationships).toHaveLength(1);
    expect(relationships[0]?.weight).toBe(1.0); // fail-soft default
  });

  it('test_parse_extraction_empty_input_is_empty', () => {
    expect(parseExtraction('')).toEqual({ entities: [], relationships: [] });
    expect(parseExtraction('<|COMPLETE|>')).toEqual({ entities: [], relationships: [] });
  });

  it('test_parse_extraction_drops_underfield_relationship', () => {
    // A relationship tuple with < 5 fields is malformed → skipped (fail-soft),
    // while a well-formed entity in the same response is still read.
    const raw =
      '("relationship"<|>A<|>B)##' + // only 3 fields — dropped
      '("entity"<|>VALID<|>PERSON<|>desc)##' +
      '<|COMPLETE|>';
    const { entities, relationships } = parseExtraction(raw);
    expect(relationships).toHaveLength(0);
    expect(entities).toHaveLength(1);
  });
});

describe('extractionSha (ROADMAP-v6 M1 T1.1)', () => {
  it('test_extraction_sha_is_deterministic', () => {
    const a = extractionSha('the text', DEFAULT_ENTITY_TYPES, 'gpt-4o-mini');
    const b = extractionSha('the text', DEFAULT_ENTITY_TYPES, 'gpt-4o-mini');
    expect(a).toBe(b);
    // Any input that changes the extraction output changes the sha.
    expect(extractionSha('the text!', DEFAULT_ENTITY_TYPES, 'gpt-4o-mini')).not.toBe(a);
    expect(extractionSha('the text', ['person'], 'gpt-4o-mini')).not.toBe(a);
    expect(extractionSha('the text', DEFAULT_ENTITY_TYPES, 'gpt-4o')).not.toBe(a);
  });
});

describe('renderExtractionPrompt (ROADMAP-v6 M0 T1.1)', () => {
  it('test_render_prompt_injects_types_and_text', () => {
    const a = renderExtractionPrompt('The text.', DEFAULT_ENTITY_TYPES);
    const b = renderExtractionPrompt('The text.', DEFAULT_ENTITY_TYPES);
    // Deterministic: identical input → byte-identical messages.
    expect(a).toEqual(b);
    // The user message carries the text + the entity types.
    const user = a.find((m) => m.role === 'user');
    expect(user?.content).toContain('The text.');
    expect(user?.content).toContain('organization');
    expect(a.every((m) => ['system', 'user', 'assistant'].includes(m.role))).toBe(true);
  });
});
