#!/usr/bin/env node
/**
 * Generate `tests/integration/embedders/fixtures/oversized.txt` with
 * neutral Lorem Ipsum content sized to exceed the cl100k_base safety
 * margin declared by R1.4.x EC-3 (>= 9000 tokens). Idempotent — running
 * twice produces the same file (deterministic).
 *
 * Token count is verified by tiktoken at generation time and the result is
 * printed to stdout; the fixtures.test.ts meta-test re-verifies on every
 * test run so accidental fixture truncation surfaces loudly.
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { encoding_for_model } from 'tiktoken';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'tests', 'integration', 'embedders', 'fixtures', 'oversized.txt');

const PARAGRAPH = [
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor',
  'incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis',
  'nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
  'Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu',
  'fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in',
  'culpa qui officia deserunt mollit anim id est laborum.',
].join(' ');

// 100 paragraphs ≈ 50KB; cl100k_base yields roughly 1 token per 3.5 chars
// for Latin prose → ~14000 tokens, well above the 9000 safety margin.
const PARAGRAPH_COUNT = 100;
const content = Array(PARAGRAPH_COUNT).fill(PARAGRAPH).join('\n\n') + '\n';

writeFileSync(OUT, content, 'utf-8');

const enc = encoding_for_model('text-embedding-3-small');
const tokens = enc.encode(content);
enc.free();

console.log(`Wrote ${OUT}`);
console.log(`Size: ${content.length} chars`);
console.log(`Tokens (cl100k_base): ${tokens.length}`);
if (tokens.length < 9000) {
  console.error(`FAIL: token count ${tokens.length} < 9000 safety margin (EC-3)`);
  process.exit(1);
}
