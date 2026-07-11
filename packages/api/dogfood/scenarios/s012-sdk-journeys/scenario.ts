/**
 * ROADMAP-dogfood DF2 (T1.1) — SDK parity: drive the injected @usetheo/rag-sdk `RagClient`
 * end-to-end (NO raw fetch) across its deterministic resources, proving the typed client
 * works against the real server — collections CRUD, api_keys, members.
 * Covers SDK: collections.{create,retrieve,update,list,delete}, apiKeys.{create,list,del},
 *             members.{add,list,update,remove}.
 */
import type { ScenarioResult } from '../../_helpers/evidence.js';
import type { ScenarioContext } from '../../_helpers/scenario-context.js';
import { finalize, type Sub } from '../../_helpers/dogfood-assert.js';

/** Run an SDK call; a resolved call is a pass, a throw (typed RagAPIError) is a fail. */
async function sdkSub(name: string, fn: () => Promise<boolean>): Promise<Sub> {
  try {
    const ok = await fn();
    return { name, passed: ok, ...(ok ? {} : { error: 'assertion false' }) };
  } catch (err) {
    const status = (err as { status?: number }).status;
    return { name, passed: false, error: status !== undefined ? `RagAPIError ${status}` : err instanceof Error ? err.message : String(err) };
  }
}

export default async function run(ctx: ScenarioContext): Promise<ScenarioResult> {
  const start = Date.now();
  const subs: Sub[] = [];
  const sdk = ctx.sdk;
  const nonce = `${Date.now()}`;

  // --- collections lifecycle via SDK ---
  let colId = '';
  subs.push(
    await sdkSub('sdk_collection_create', async () => {
      const col = await sdk.collections.create({ name: `sdk-col-${nonce}` });
      colId = col.id;
      return typeof colId === 'string' && colId.startsWith('col_');
    }),
  );
  if (colId !== '') {
    subs.push(await sdkSub('sdk_collection_retrieve', async () => (await sdk.collections.retrieve(colId)).id === colId));
    subs.push(await sdkSub('sdk_collection_update', async () => (await sdk.collections.update(colId, { name: `sdk-col-upd-${nonce}` })).id === colId));
    subs.push(
      await sdkSub('sdk_collection_list_contains_id', async () => {
        const page = await sdk.collections.list({ limit: 100 });
        return page.items.some((c) => c.id === colId);
      }),
    );
    subs.push(await sdkSub('sdk_collection_del', async () => {
      await sdk.collections.del(colId);
      return true;
    }));
  }

  // --- api_keys via SDK ---
  let keyId = '';
  subs.push(
    await sdkSub('sdk_api_key_create', async () => {
      const created = await sdk.apiKeys.create({ name: `sdk-key-${nonce}` });
      keyId = created.key.id;
      return typeof keyId === 'string' && keyId !== '';
    }),
  );
  if (keyId !== '') {
    subs.push(
      await sdkSub('sdk_api_key_list_contains_id', async () => {
        const page = await sdk.apiKeys.list({ limit: 100 });
        return page.items.some((k) => k.id === keyId);
      }),
    );
    subs.push(await sdkSub('sdk_api_key_del', async () => {
      await sdk.apiKeys.del(keyId);
      return true;
    }));
  }

  // --- members via SDK ---
  let userId = '';
  const email = `sdk-member-${nonce}@example.com`;
  subs.push(
    await sdkSub('sdk_member_add', async () => {
      const m = await sdk.members.add({ email, role: 'member' });
      userId = m.user_id;
      return typeof userId === 'string' && userId !== '';
    }),
  );
  if (userId !== '') {
    subs.push(
      await sdkSub('sdk_member_list_contains_email', async () => {
        const page = await sdk.members.list({ limit: 100 });
        return page.items.some((m) => m.email === email);
      }),
    );
    subs.push(await sdkSub('sdk_member_update_role', async () => (await sdk.members.update(userId, { role: 'admin' })).user_id === userId));
    subs.push(await sdkSub('sdk_member_remove', async () => {
      await sdk.members.remove(userId);
      return true;
    }));
  }

  return finalize('s012-sdk-journeys', subs, start);
}
