/** What the search by words weighs: the name of the document, its sections and how rare a word is (#545). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { RetrieveParamsSchema } from 'looprag-contract/retrieval';

import { createKeywordRetriever } from '../../../src/domain/retrievers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const id = (prefix: string, name: string): string => `${prefix}_${name.padEnd(24, '0')}`;

interface Passage {
  readonly text: string;
  readonly section?: string;
}

describeIntegration('the weights of the search by words', () => {
  setupCleanDb({ beforeEach, afterAll });
  beforeEach(async () => {
    const pool = await getPool();
    for (const workspace of ['ws_a', 'ws_b']) {
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [workspace]);
      await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [id('col', workspace.replace('_', '')), workspace]);
    }
  });

  async function add(name: string, passages: readonly Passage[], workspace = 'ws_a'): Promise<string> {
    const pool = await getPool();
    const key = `${workspace}${name}`.toLowerCase().replace(/[^a-z0-9]/g, '');
    const document = id('doc', key);
    await pool.query(
      `INSERT INTO documents (id, collection_id, workspace_id, status, name, source_type) VALUES ($1, $2, $3, 'ready', $4, 'raw')`,
      [document, id('col', workspace.replace('_', '')), workspace, name],
    );
    for (const [index, { text, section }] of passages.entries()) {
      await pool.query(
        'INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text, section_title) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id('chk', `${key}n${String(index).padStart(2, '0')}n`), document, id('col', workspace.replace('_', '')), workspace, index, text, section ?? null],
      );
    }
    return document;
  }

  const search = async (query: string, workspaceId = 'ws_a'): Promise<{ text: string; score: number }[]> =>
    createKeywordRetriever({ pool: await getPool() }).retrieve(
      RetrieveParamsSchema.parse({ query, top_k: 50, strategy: 'keyword', workspaceId }),
    );
  const texts = async (query: string): Promise<string[]> => (await search(query)).map((passage) => passage.text);

  it('finds a document by a code that only its name has, and follows a new name', async () => {
    const ticket = await add('ABC-123.pdf', [{ text: 'The pump stops at noon.' }]);
    await add('ABC-124.pdf', [{ text: 'The fan is loud.' }]);
    expect(await texts('ABC-123')).toEqual(['The pump stops at noon.']);

    await (await getPool()).query(`UPDATE documents SET name = 'XYZ-9.pdf' WHERE id = $1`, [ticket]);
    expect(await texts('ABC-123')).toEqual([]);
    expect(await texts('XYZ-9')).toEqual(['The pump stops at noon.']);
  });

  it.each([
    ['policy-2025.txt', '2025'],
    ['policy-2025.txt', 'policy 2025'],
    ['policy_2025.txt', 'policy-2025'],
    ['policy 2025.txt', 'policy_2025.txt'],
    ['contrato-2025-03.pdf', 'contrato 2025'],
    ['contrato-2025-03.pdf', '2025-03'],
  ])('finds %s by %s, whatever separates the parts of the name', async (name, query) => {
    await add(name, [{ text: 'Ten days.' }]);
    await add('policy-2031.txt', [{ text: 'Nine days.' }]);
    expect(await texts(query)).toContain('Ten days.');
    // A part of a code is not the code.
    expect(await texts('policy-2025')).not.toContain('Nine days.');
  });

  it('keeps a code apart from its neighbours', async () => {
    await add('notes.md', [{ text: 'The TL-45 is loud.' }, { text: 'Version 3.5 is out.' }]);
    await add('TL-45.pdf', [{ text: 'Its manual.' }]);
    expect(await texts('TL-40')).toEqual([]);
    expect(await texts('3.6')).toEqual([]);
  });

  it('finds a passage by the sections above it', async () => {
    await add('guide.md', [{ text: 'Five days.', section: 'Handbook > Férias' }, { text: 'Two days.', section: 'Handbook > Travel' }]);
    expect(await texts('ferias')).toEqual(['Five days.']);
  });

  it('puts the passage with the rarer word first', async () => {
    // Written first, with an earlier id and with the common word three times: only rarity can put it second.
    await add('a', Array.from({ length: 9 }, () => ({ text: 'Contoso '.repeat(20) })));
    await add('z', [{ text: 'A long note about the lunch that people had and the invoice in the end.' }]);
    const found = await search('invoice Contoso');
    expect(found[0]?.text).toContain('invoice');
    expect(found).toHaveLength(10);
    expect(found.every(({ score }) => score > 0 && score <= 1)).toBe(true);
  });

  it('never takes the weight of a word from another workspace', async () => {
    await add('a', [{ text: 'invoice' }, { text: 'invoice paid' }, { text: 'contoso' }]);
    const before = await search('invoice contoso');
    await add('b', Array.from({ length: 30 }, () => ({ text: 'contoso' })), 'ws_b');
    expect(await search('invoice contoso')).toEqual(before);
  });
});
