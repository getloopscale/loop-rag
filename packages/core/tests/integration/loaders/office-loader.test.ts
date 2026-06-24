/**
 * M8 — REAL integration test for the office loader: the DEFAULT path (no
 * injected seam) runs the actual `officeparser` against committed minimal
 * real OOXML fixtures (sample.docx / sample.xlsx, generated via stdlib
 * zipfile — see fixtures/). Proves genuine extraction (EC-2), not just the
 * injected-seam logic. officeparser is pure (no network), so this is a
 * deterministic CI test.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createOfficeLoader } from '../../../src/domain/loaders/office-loader.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

async function extract(buf: Buffer): Promise<string> {
  const loader = createOfficeLoader();
  const parts: string[] = [];
  for await (const c of loader.load(buf)) parts.push(c.text);
  return parts.join('\n');
}

describe('office loader (real officeparser)', () => {
  it('extracts the sentinel from a real .docx', async () => {
    const text = await extract(fixture('sample.docx'));
    expect(text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
  });

  it('extracts the sentinel from a real .xlsx', async () => {
    const text = await extract(fixture('sample.xlsx'));
    expect(text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
  });

  it('extracts the sentinel from a real .pptx', async () => {
    const text = await extract(fixture('sample.pptx'));
    expect(text).toContain('LOOPKNOWLEDGE_FIXTURE_OK');
  });
});
