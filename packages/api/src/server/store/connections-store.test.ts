/**
 * M21 T0.1 — ConnectionsRepository `list` + `delete` (in-memory impl).
 * RED-first: workspace-scoped listing and deletion for the connection-management
 * API routes (T0.2). The pg sibling is exercised at the route level (T0.2) + dogfood.
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryConnectionsRepository } from './connections-store.js';

const cred = { encrypted_credentials: 'enc', credentials_iv: 'iv', credentials_tag: 'tag' };

describe('ConnectionsRepository list/delete (in-memory)', () => {
  it('list returns only the caller workspace connections', async () => {
    const repo = createInMemoryConnectionsRepository();
    await repo.create('ws_a', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    await repo.create('ws_a', { collection_id: 'c2', provider_id: 'gmail', ...cred });
    await repo.create('ws_b', { collection_id: 'c3', provider_id: 'slack', ...cred });

    const a = await repo.list('ws_a');
    expect(a).toHaveLength(2);
    expect(a.every((c) => c.workspace_id === 'ws_a')).toBe(true);
    expect(await repo.list('ws_b')).toHaveLength(1);
  });

  it('delete removes the connection and returns true; get then returns undefined', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws_a', { collection_id: 'c1', provider_id: 'dropbox', ...cred });

    expect(await repo.delete('ws_a', conn.id)).toBe(true);
    expect(await repo.get('ws_a', conn.id)).toBeUndefined();
  });

  it('delete of an unknown id returns false', async () => {
    const repo = createInMemoryConnectionsRepository();
    expect(await repo.delete('ws_a', 'conn_does_not_exist')).toBe(false);
  });

  it('delete refuses a syncing connection (D4 atomic guard) and preserves the row', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws_a', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    await repo.claimForSync('ws_a', conn.id); // status → syncing

    expect(await repo.delete('ws_a', conn.id)).toBe(false);
    expect(await repo.get('ws_a', conn.id)).toBeDefined();
  });

  it('delete is workspace-scoped: cannot delete another workspace connection', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws_a', { collection_id: 'c1', provider_id: 'dropbox', ...cred });

    expect(await repo.delete('ws_b', conn.id)).toBe(false);
    // the row still exists for its owner
    expect(await repo.get('ws_a', conn.id)).toBeDefined();
  });
});
