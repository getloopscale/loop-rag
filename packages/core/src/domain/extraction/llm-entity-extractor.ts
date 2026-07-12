/**
 * ROADMAP-v6 M0 (T1.1) — the PURE LLM graph-extraction module: the ported
 * (MIT) Microsoft-GraphRAG entity/relationship extraction prompt + a
 * deterministic, fail-soft tuple parser. No I/O — unit-testable without an LLM.
 *
 * Ported from Microsoft GraphRAG's `GRAPH_EXTRACTION_PROMPT` +
 * `_process_result` (MIT), simplified for our stack: single-pass (gleaning is
 * ROADMAP-v6 M2), entities `(name, type, description)`, relationships
 * `(src, dst, description, strength)`. Mirrors the M1 `community-report.ts`
 * pure-module shape. Delimiters are the GraphRAG constants:
 *   TUPLE `<|>`  RECORD `##`  COMPLETION `<|COMPLETE|>`.
 */
import { createHash } from 'node:crypto';

import type { Message } from '../llm-providers/types.js';

/** GraphRAG delimiter constants (ported MIT). */
export const TUPLE_DELIMITER = '<|>';
export const RECORD_DELIMITER = '##';
export const COMPLETION_DELIMITER = '<|COMPLETE|>';

/** ROADMAP-v6 M2 — gleaning prompts (ported MIT from MS-GraphRAG). */
export const CONTINUE_PROMPT =
  'MANY entities and relationships were missed in the last extraction. Remember to ONLY emit entities that match any of the previously extracted types. Add them below using the same format:\n';
export const LOOP_PROMPT =
  'It appears some entities and relationships may have still been missed. Answer Y if there are still entities or relationships that need to be added, or N if there are none. Please answer with a single letter Y or N.\n';

/** Default entity-type taxonomy (Microsoft GraphRAG `DEFAULT_ENTITY_TYPES`). */
export const DEFAULT_ENTITY_TYPES: readonly string[] = [
  'organization',
  'person',
  'geo',
  'event',
];

/** One entity parsed from an LLM extraction response. */
export interface ParsedEntity {
  readonly name: string;
  readonly type: string;
  readonly description: string;
}

/** One relationship parsed from an LLM extraction response. */
export interface ParsedRelationship {
  readonly src: string;
  readonly dst: string;
  readonly description: string;
  readonly weight: number;
}

export interface ParsedExtraction {
  readonly entities: ParsedEntity[];
  readonly relationships: ParsedRelationship[];
}

/**
 * Strip ASCII control characters and trim (GraphRAG `clean_str`). Keeps the
 * parser deterministic and defends against stray control bytes in LLM output.
 */
function cleanStr(input: string): string {
  return input.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
}

/**
 * Parse a delimited MS-GraphRAG extraction response into typed entities +
 * relationships. Fail-soft: malformed records are skipped, a non-numeric
 * relationship strength defaults to weight 1.0, and empty input yields empty
 * results. Never throws on content.
 */
export function parseExtraction(raw: string): ParsedExtraction {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  for (const rawRecord of raw.split(RECORD_DELIMITER)) {
    // Strip a single wrapping pair of parentheses, then trim.
    const record = rawRecord.trim().replace(/^\(|\)$/g, '').trim();
    if (record === '' || record === COMPLETION_DELIMITER) continue;
    const attrs = record.split(TUPLE_DELIMITER);
    const recordType = attrs[0]?.trim();
    if (recordType === '"entity"' && attrs.length >= 4) {
      entities.push({
        name: cleanStr(attrs[1] ?? ''),
        type: cleanStr(attrs[2] ?? ''),
        description: cleanStr(attrs[3] ?? ''),
      });
    } else if (recordType === '"relationship"' && attrs.length >= 5) {
      const parsed = Number.parseFloat(cleanStr(attrs[attrs.length - 1] ?? ''));
      relationships.push({
        src: cleanStr(attrs[1] ?? ''),
        dst: cleanStr(attrs[2] ?? ''),
        description: cleanStr(attrs[3] ?? ''),
        weight: Number.isFinite(parsed) ? parsed : 1.0,
      });
    }
    // Any other record shape is silently skipped (fail-soft).
  }
  return { entities, relationships };
}

/**
 * ROADMAP-v6 M1 — the extraction cache key: a sha256 over the inputs that
 * determine the extraction output (chunk text + entity types + model). Under
 * temperature 0 the output is deterministic, so an unchanged chunk with the same
 * config produces the same sha and hits the cache (zero new LLM call).
 */
export function extractionSha(
  text: string,
  entityTypes: readonly string[],
  model: string | undefined,
): string {
  return createHash('sha256')
    .update(`${text}\x00${entityTypes.join(',')}\x00${model ?? ''}`)
    .digest('hex');
}

const GRAPH_EXTRACTION_SYSTEM = `-Goal-
Given a text document and a list of entity types, identify all entities of those types from the text and all relationships among the identified entities.

-Steps-
1. Identify all entities. For each identified entity, extract:
- entity_name: Name of the entity, capitalized
- entity_type: One of the following types: [{entity_types}]
- entity_description: Comprehensive description of the entity's attributes and activities
Format each entity as ("entity"${TUPLE_DELIMITER}<entity_name>${TUPLE_DELIMITER}<entity_type>${TUPLE_DELIMITER}<entity_description>)

2. From the entities identified in step 1, identify all pairs of (source_entity, target_entity) that are *clearly related*. For each pair, extract:
- source_entity: name of the source entity, as identified in step 1
- target_entity: name of the target entity, as identified in step 1
- relationship_description: explanation of why they are related
- relationship_strength: an integer score between 1 and 10 indicating strength
Format each relationship as ("relationship"${TUPLE_DELIMITER}<source_entity>${TUPLE_DELIMITER}<target_entity>${TUPLE_DELIMITER}<relationship_description>${TUPLE_DELIMITER}<relationship_strength>)

3. Return output as a single list of all the entities and relationships. Use **${RECORD_DELIMITER}** as the list delimiter.

4. When finished, output ${COMPLETION_DELIMITER}`;

/**
 * Render the extraction prompt as chat messages (system instructions + the
 * per-chunk user turn). Deterministic: identical (text, entityTypes) → identical
 * messages, so it is safe to hash for caching (ROADMAP-v6 M1).
 */
export function renderExtractionPrompt(
  text: string,
  entityTypes: readonly string[] = DEFAULT_ENTITY_TYPES,
): Message[] {
  const system = GRAPH_EXTRACTION_SYSTEM.replace('{entity_types}', entityTypes.join(', '));
  const user = `Entity_types: [${entityTypes.join(', ')}]\nText: ${text}\nOutput:`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
