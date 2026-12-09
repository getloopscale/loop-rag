/** ROADMAP-v4 M4 (T1.2) — Box connector unit tests (hermetic: fake BoxClient). */
import { describe, expect, it, vi } from 'vitest';
import type { SourceRef } from 'looprag-core/connectors';
import { createBoxConnector, type BoxClient } from './box-connector.js';

async function collect(s: AsyncIterable<SourceRef>): Promise<SourceRef[]> { const o: SourceRef[] = []; for await (const x of s) o.push(x); return o; }
function fakeClient(over: Partial<BoxClient>): BoxClient {
  return { listFiles: vi.fn(async () => []), download: vi.fn(async (id: string) => Buffer.from(`content-of-${id}`)), ...over };
}

describe('box-connector (M4 T1.2)', () => {
  it('test_discover_lists_text_files', async () => {
    const client = fakeClient({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'readme.txt' }, { id: 'f2', name: 'logo.png' }]) });
    const sources = await collect((await createBoxConnector(client).discover()).sources);
    expect(sources.map((s) => s.externalId)).toEqual(['f1']); // .png skipped
    expect(sources[0]!.mimeType).toBe('text/plain');
  });
  it('test_fetch_downloads_and_converts_to_text', async () => {
    const client = fakeClient({ download: vi.fn(async () => Buffer.from('the box file body')) });
    const content = await createBoxConnector(client).fetch({ externalId: 'f1', name: 'readme.txt', mimeType: 'text/plain' });
    expect(content.text).toContain('the box file body');
    expect(client.download).toHaveBeenCalledWith('f1');
  });
});
