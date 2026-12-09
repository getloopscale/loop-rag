/**
 * r4-api-workspace-members P3 — Postgres-backed ApiKeysRepository (Drizzle).
 *
 * Mirror of `webhook-endpoints-store-pg.ts`. DIP wiring: injected by
 * `createApp({pool})` when a `pg.Pool` is present; the in-memory sibling is
 * used otherwise. Only `key_hash` is persisted — the raw key is generated in
 * the in-memory/handler layer and returned ONCE. Revoke is a soft delete
 * (`revoked_at` set), so the auth lookup (which filters `revoked_at IS NULL`)
 * stops resolving the key while the audit row survives.
 *
 * Tables consumed: `api_keys` (8 columns, FK to workspaces + users).
 */
import { createId } from '@paralleldrive/cuid2';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { api_keys, workspaces } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import { hashApiKey } from '../auth/api-key-verifier.js';

import { generateMintedKey, generateRawKey } from './api-keys-store.js';
import type {
  ApiKeyPublic,
  ApiKeysRepository,
  CreateApiKeyInput,
  CreateApiKeyResult,
  MintApiKeyInput,
} from './api-keys-store.js';

const ID_PREFIX = 'akey_';

type ApiKeyRow = typeof api_keys.$inferSelect;

function mapToPublic(row: ApiKeyRow): ApiKeyPublic {
  return {
    id: row.id,
    name: row.name,
    user_id: row.user_id,
    scopes: row.scopes ?? null,
    created_at: row.created_at.toISOString(),
    last_used_at: row.last_used_at === null ? null : row.last_used_at.toISOString(),
    revoked_at: row.revoked_at === null ? null : row.revoked_at.toISOString(),
  };
}

export function createPostgresApiKeysRepository(pool: Pool): ApiKeysRepository {
  const db = drizzle(pool);

  return {
    async create(workspaceId: string, input: CreateApiKeyInput): Promise<CreateApiKeyResult> {
      const rawKey = generateRawKey();
      const [row] = await db
        .insert(api_keys)
        .values({
          id: `${ID_PREFIX}${createId()}`,
          workspace_id: workspaceId,
          user_id: input.userId,
          key_hash: hashApiKey(rawKey),
          name: input.name,
        })
        .returning();
      return { key: mapToPublic(row!), raw_key: rawKey };
    },

    async mint(workspaceId: string, input: MintApiKeyInput): Promise<CreateApiKeyResult> {
      // EC-2: ensure the target workspace row exists (FK parent) for a
      // not-yet-seeded tenant — the broker mints for tenants provisioned elsewhere.
      await db.insert(workspaces).values({ id: workspaceId, name: workspaceId }).onConflictDoNothing();
      const rawKey = generateMintedKey();
      const [row] = await db
        .insert(api_keys)
        .values({
          id: `${ID_PREFIX}${createId()}`,
          workspace_id: workspaceId,
          // M12 role pin (EC-1): minted keys are ALWAYS user_id=null → role member.
          user_id: null,
          key_hash: hashApiKey(rawKey),
          name: input.name,
          scopes: [...input.scopes],
        })
        .returning();
      return { key: mapToPublic(row!), raw_key: rawKey };
    },

    async list(workspaceId: string): Promise<readonly ApiKeyPublic[]> {
      const rows = await db
        .select()
        .from(api_keys)
        .where(eq(api_keys.workspace_id, workspaceId))
        .orderBy(asc(api_keys.id));
      return rows.map(mapToPublic);
    },

    async revoke(workspaceId: string, id: string): Promise<boolean> {
      // Soft-revoke only a non-revoked key owned by this workspace.
      const updated = await db
        .update(api_keys)
        .set({ revoked_at: new Date() })
        .where(
          and(
            eq(api_keys.id, id),
            eq(api_keys.workspace_id, workspaceId),
            isNull(api_keys.revoked_at),
          ),
        )
        .returning({ id: api_keys.id });
      return updated.length > 0;
    },
  };
}
