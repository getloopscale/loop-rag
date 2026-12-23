/**
 * issue #60 — store-layer workspace backstop (invariant #2 defense-in-depth).
 *
 * Proves that a cross-tenant read of chunks / elements / document_checkpoints
 * returns EMPTY at the STORE layer — independently of the handler ownership-gate.
 * This is the regression that would have caught the gap the M20 parity audit found:
 * before the fix, `getById(otherTenantId, id)` did not filter by workspace_id, so
 * the store returned another tenant's row and isolation lived only in the handler.
 *
 * Seeds a document + chunk + element + checkpoint under workspace `ws-b`, then reads
 * every store with `ws-a` (the wrong tenant) and asserts nothing comes back — and
 * with `ws-b` (the right tenant) and asserts the rows do come back.
 */
import type { Element } from 'looprag-contract/element';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresChunksRepository } from '../../src/server/store/chunks-store-pg.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresElementsRepository } from '../../src/server/store/elements-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WS_A = 'ws-a'; // the WRONG tenant (must never see ws-b's rows)
const WS_B = 'ws-b'; // the owner tenant
const COLLECTION = 'col_bs';
const DOC = 'doc_bs';
const CHUNK = 'chk_bs';

async function seedTwoWorkspacesWithBData(): Promise<void> {
  const pool = await getPool();
  // Both workspaces must exist (FK target for workspace_id on every child row).
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING",
    [WS_A, 'Workspace A', WS_B, 'Workspace B'],
  );
  await pool.query(
    "INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [COLLECTION, 'c-bs', WS_B],
  );
  // Document owned by WS_B.
  await pool.query(
    "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type) VALUES ($1, $2, $3, 'pending', 'doc', 'raw')",
    [DOC, WS_B, COLLECTION],
  );
  // Chunk owned by WS_B (seeded directly to exercise the read backstop).
  await pool.query(
    "INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text) VALUES ($1, $2, $3, $4, 0, 'hello')",
    [CHUNK, DOC, WS_B, COLLECTION],
  );
}

const el: Element = {
  id: 'el_bs',
  document_id: DOC,
  index: 0,
  kind: 'text',
  text: 'body',
  location: { kind: 'char_index', start: 0, end: 4 },
  created_at: new Date('2026-07-02T00:00:00Z').toISOString(),
};

describeIntegration('issue #60 — store-layer workspace backstop', () => {
  setupCleanDb({ afterAll, beforeEach });

  it('chunks getById returns null for the WRONG tenant, the row for the OWNER', async () => {
    // Arrange
    await seedTwoWorkspacesWithBData();
    const chunks = createPostgresChunksRepository(await getPool());

    // Act + Assert — cross-tenant read is empty at the STORE layer (handler bypassed).
    expect(await chunks.getById(WS_A, CHUNK)).toBeNull();
    // Owner read returns the row.
    const owned = await chunks.getById(WS_B, CHUNK);
    expect(owned?.id).toBe(CHUNK);
  });

  it('chunks listByDocumentId is empty for the WRONG tenant', async () => {
    await seedTwoWorkspacesWithBData();
    const chunks = createPostgresChunksRepository(await getPool());

    expect((await chunks.listByDocumentId(WS_A, DOC)).items).toHaveLength(0);
    expect((await chunks.listByDocumentId(WS_B, DOC)).items).toHaveLength(1);
  });

  it('deleteByDocumentId removes NOTHING for the WRONG tenant, the row for the OWNER', async () => {
    await seedTwoWorkspacesWithBData();
    const chunks = createPostgresChunksRepository(await getPool());

    // Cross-tenant delete is a no-op — the store predicate protects the write path too.
    expect(await chunks.deleteByDocumentId(WS_A, DOC)).toBe(0);
    expect((await chunks.listByDocumentId(WS_B, DOC)).items).toHaveLength(1); // still there
    // Owner delete removes it.
    expect(await chunks.deleteByDocumentId(WS_B, DOC)).toBe(1);
    expect((await chunks.listByDocumentId(WS_B, DOC)).items).toHaveLength(0);
  });

  it('elements getById returns null for the WRONG tenant, the element for the OWNER', async () => {
    await seedTwoWorkspacesWithBData();
    const elements = createPostgresElementsRepository(await getPool());
    // insertMany stamps workspace_id from the caller — WS_B owns it.
    await elements.insertMany(WS_B, COLLECTION, [el]);

    expect(await elements.getById(WS_A, el.id)).toBeNull();
    expect((await elements.getById(WS_B, el.id))?.id).toBe(el.id);
    // list is also scoped
    expect((await elements.listByDocumentId(WS_A, DOC)).items).toHaveLength(0);
    expect((await elements.listByDocumentId(WS_B, DOC)).items).toHaveLength(1);
  });

  it('checkpoints readCheckpoints is empty for the WRONG tenant, present for the OWNER', async () => {
    await seedTwoWorkspacesWithBData();
    const checkpoints = createPostgresCheckpointsRepository(await getPool());
    await checkpoints.writeCheckpoint(WS_B, DOC, 'parsing', null);

    expect(await checkpoints.readCheckpoints(WS_A, DOC)).toHaveLength(0);
    expect(await checkpoints.listCompletedStages(WS_A, DOC)).toHaveLength(0);
    expect(await checkpoints.readCheckpoints(WS_B, DOC)).toHaveLength(1);
    expect(await checkpoints.listCompletedStages(WS_B, DOC)).toContain('parsing');
  });
});
