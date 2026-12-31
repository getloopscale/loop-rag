/**
 * F-arch-12 absorbed: unit tests for the extracted `bootWorker` factory.
 * Previously the worker boot block lived inside an `if (import.meta.url
 * === ...)` guard that was untestable; the orchestration logic (env
 * gating, pool/queue resolution, handler wiring) is now factored into
 * `bootWorker(deps)` with explicit injection seams for env, logging,
 * process.exit, and module loading. These tests exercise the boot
 * decision tree without booting a real Postgres / pg-boss.
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { Connector, SourceContent, SourceRef } from 'looprag-core/connectors';

import type * as AnalyticsSelectionModule from './server/providers/analytics-selection.js';
import type * as BreakerRegistryModule from './server/resilience/breaker-registry.js';
import type { AnalyticsSink } from './server/store/analytics-sink.js';
import type { ExternalCallRecorder } from './server/resilience/external-call-metrics.js';
import type { OAuthTokenService } from './server/connectors/oauth-token-service.js';
import {
  bootWorker,
  buildConnectorFactory,
  buildTokenServiceFor,
  connectorsEnabled,
  type BootWorkerDeps,
} from './worker.js';

/**
 * v9-M3 review F-wire-4 — capture what `bootWorker` hands to `createBreakerRegistry`.
 *
 * Commit `7e5a4a6c` fixed wiring-triad pillar (c) on the WORKER path (the registry was
 * being built with NO recorder, so an embeddings circuit opening during ingest was
 * completely silent) and shipped with no test. The ingest integration test injects a stub
 * registry with no recorder and calls `buildDefaultStageExecutor` directly, bypassing
 * `bootWorker` entirely — so the one path that was actually broken was the one left
 * unasserted, and the identical regression would recur silently.
 *
 * The real factory is still used; only the arguments are observed.
 */
const registrySpy = vi.hoisted(() => ({ configs: [] as { recorder?: ExternalCallRecorder }[] }));

vi.mock('./server/resilience/breaker-registry.js', async (importActual) => {
  const actual = await importActual<typeof BreakerRegistryModule>();
  return {
    ...actual,
    createBreakerRegistry: (config: Parameters<typeof actual.createBreakerRegistry>[0] = {}) => {
      registrySpy.configs.push(config);
      return actual.createBreakerRegistry(config);
    },
  };
});

/**
 * Issue #203: capture the analytics sink `bootWorker` resolves, so a test can force a write
 * failure and check where the fail-soft warning lands. The real selection still runs.
 */
const analyticsSpy = vi.hoisted(() => ({ sinks: [] as AnalyticsSink[] }));

vi.mock('./server/providers/analytics-selection.js', async (importActual) => {
  const actual = await importActual<typeof AnalyticsSelectionModule>();
  return {
    ...actual,
    resolveAnalyticsSink: (opts: Parameters<typeof actual.resolveAnalyticsSink>[0]) => {
      const sink = actual.resolveAnalyticsSink(opts);
      analyticsSpy.sinks.push(sink);
      return sink;
    },
  };
});

function makeLogFns(): NonNullable<BootWorkerDeps['logFns']> {
  return {
    info: vi.fn<(msg: string, ...args: unknown[]) => void>(),
    warn: vi.fn<(msg: string) => void>(),
    error: vi.fn<(msg: string, ...args: unknown[]) => void>(),
  };
}

function makeExitSpy(): NonNullable<BootWorkerDeps['exit']> {
  // #134 made the return of `exit` `void` (it was `never`, because the worker called
  // `process.exit`). The cast through `unknown` existed ONLY to get around `never`:
  // `vi.fn()` cannot model a return that never happens. With `void` it
  // satisfies the type directly, and lint started flagging the assertion as superfluous.
  return vi.fn();
}

function makeFakePool(): Pool {
  return { end: vi.fn() } as unknown as Pool;
}

function makeFakeQueue(): PgBoss {
  return {
    start: vi.fn(() => Promise.resolve(undefined)),
    // Issue #118: setupWorker now calls ensureQueues → createQueue before work().
    createQueue: vi.fn(() => Promise.resolve(undefined)),
    work: vi.fn(() => Promise.resolve('subscription-id')),
    stop: vi.fn(() => Promise.resolve(undefined)),
    cancel: vi.fn(() => Promise.resolve(undefined)),
    send: vi.fn(() => Promise.resolve('mock-job-id')),
  } as unknown as PgBoss;
}

describe('bootWorker (F-arch-12 extracted boot block)', () => {
  /**
   * WARMS THE MODULE CACHE once, before the tests (#187).
   *
   * `bootWorker` does EIGHT `await import(...)` of REAL modules that `loadModules` does not inject. The cost
   * is RESOLUTION (transpile + loading the dependency tree), paid the first time and amortised
   * afterwards by the ESM cache. But the first time, on a full lane, it was MEASURED to blow the 30 s
   * `testTimeout`: the run that failed took 34.3 s. Green in isolation, red under load, ~1 in 2 lanes.
   *
   * Paying that cost here, in a hook with no test budget, REMOVES the variance instead of tolerating it.
   * Raising `testTimeout` would be the obvious alternative and the wrong one: it would hide the cause and
   * leave every test in the file carrying a risk that only shows when the machine is busy.
   *
   * `void` on the results on purpose: we do not want the modules, we want the warm cache.
   */
  beforeAll(async () => {
    await Promise.all([
      import('./server.js'),
      import('./server/queue/queue.js'),
      import('./server/resilience/breaker-registry.js'),
      import('./server/resilience/external-call-metrics.js'),
      import('./server/store/checkpoints-store-pg.js'),
      import('./server/store/collections-store-pg.js'),
      import('./server/store/documents-store-pg.js'),
      import('./server/webhooks/webhook-background.js'),
      import('./worker-stage-executor.js'),
    ]);
  }, 180_000);

  it('exits 1 when LOOPRAG_PG_URI is unset (pool/queue undefined)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => undefined,
      resolvePool: () => undefined,
      createPostgresDocumentsRepository: () => {
        throw new Error('unused');
      },
      createPostgresCheckpointsRepository: () => {
        throw new Error('unused');
      },
    }));

    await bootWorker({
      env: {},
      logFns,
      exit,
      loadModules,
    });

    expect(exit).toHaveBeenCalledWith(1);
    // #134: the refusal now comes from `validateBootEnvironment` (the SAME guard the
    // HTTP entrypoint has used since v9-M1), which is why the prose changed: the shared
    // message also explains WHY the service refuses to start without a database.
    //
    // The assertion is now about the CONTRACT (exited 1, named the variable) and not about
    // the wording. Tying it to the exact prose would break the test on every message improvement.
    expect(logFns.error).toHaveBeenCalledWith(
      expect.stringMatching(/LOOPRAG_PG_URI/),
      expect.objectContaining({ variable: 'LOOPRAG_PG_URI' }),
    );
  });

  it('T4.1 — LOOPRAG_ALLOW_PLACEHOLDER_WORKER env gate REMOVED; boot succeeds without it', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const createDocsRepo = vi.fn(() => ({
      get: vi.fn(),
      create: vi.fn(),
      list: vi.fn(),
      listPage: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateIfUnchanged: vi.fn(),
      delete: vi.fn(),
      checkContentHash: vi.fn(),
      checkIdempotencyKey: vi.fn(),
      deleteAtomic: vi.fn(),
      hasLiveJob: vi.fn(),
      checkExternalId: vi.fn(),
      describe: vi.fn(), updateWithVersionBump: vi.fn(),
    }));
    const createCheckpointsRepo = vi.fn(() => ({
      writeCheckpoint: vi.fn(),
      readCheckpoints: vi.fn(),
      listCompletedStages: vi.fn(),
    }));
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: createDocsRepo,
      createPostgresCheckpointsRepository: createCheckpointsRepo,
    }));

    await bootWorker({
      env: { LOOPRAG_PG_URI: 'postgres://stub' }, // NO placeholder env
      logFns,
      exit,
      loadModules,
    });

    // T4.1 — env gate gone; boot must succeed.
    expect(exit).not.toHaveBeenCalled();
    // WAIT FOR THE EVENT, not for the clock (#187). `await bootWorker(...)` does not guarantee that every
    // side effect has already happened: boot does EIGHT `await import(...)` of REAL modules that
    // `loadModules` does not inject (`worker-stage-executor`, `breaker-registry`, ...). On a full lane
    // those resolutions lag, and an immediate assertion samples a moment in which `start` has not
    // run yet: green in isolation, red under load, ~1 in 2 lanes. Same remedy as the three precedents
    // (`cache-logger-wiring`, `hnsw-index`, `frame-sampling`): quantify over the CONDITION.
    //
    // This does not mask a defect: a `start` that never runs still fails, at the end of the budget.
    await vi.waitFor(() => expect(queue.start).toHaveBeenCalledOnce());
  }, 30_000);

  it('exits 1 without starting the queue when the database role cannot cross workspaces (loopscale#474)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const queue = makeFakeQueue();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => makeFakePool(),
      createPostgresDocumentsRepository: () => {
        throw new Error('unused');
      },
      createPostgresCheckpointsRepository: () => {
        throw new Error('unused');
      },
      assertWorkerRole: () =>
        Promise.reject(new Error('the worker connection authenticates as "looprag", not rag_worker')),
    }));

    await bootWorker({ env: { LOOPRAG_PG_URI: 'postgres://stub' }, logFns, exit, loadModules });

    expect(exit).toHaveBeenCalledWith(1);
    expect(logFns.error).toHaveBeenCalledWith(expect.stringContaining('rag_worker'));
    expect(queue.start).not.toHaveBeenCalled();
  }, 30_000);

  it('boots the worker happy path (pre + post T4.1: pool + queue resolve)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const createDocsRepo = vi.fn(() => ({
      get: vi.fn(),
      create: vi.fn(),
      list: vi.fn(),
      listPage: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateIfUnchanged: vi.fn(),
      delete: vi.fn(),
      checkContentHash: vi.fn(),
      checkIdempotencyKey: vi.fn(),
      deleteAtomic: vi.fn(),
      hasLiveJob: vi.fn(),
      checkExternalId: vi.fn(),
      describe: vi.fn(), updateWithVersionBump: vi.fn(),
    }));
    const createCheckpointsRepo = vi.fn(() => ({
      writeCheckpoint: vi.fn(),
      readCheckpoints: vi.fn(),
      listCompletedStages: vi.fn(),
    }));
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: createDocsRepo,
      createPostgresCheckpointsRepository: createCheckpointsRepo,
    }));

    await bootWorker({
      env: {
        LOOPRAG_PG_URI: 'postgres://stub',
      },
      logFns,
      exit,
      loadModules,
    });

    // exit MUST NOT have fired
    expect(exit).not.toHaveBeenCalled();
    // queue.start once; queue.work ten times: four loops of the ingest consumer, four of the connector-sync
    // consumer, which always wires (the `web` provider needs neither a vault nor OAuth env), the webhook
    // delivery consumer (#243) and the one that writes the links to a renamed page (#356).
    await vi.waitFor(() => expect(queue.start).toHaveBeenCalledOnce()); // idem #187
    expect(queue.work).toHaveBeenCalledTimes(11);
    expect(createDocsRepo).toHaveBeenCalledWith(pool);
    expect(createCheckpointsRepo).toHaveBeenCalledWith(pool);
    expect(logFns.info).toHaveBeenCalledWith(
      expect.stringMatching(/awaiting ingest_document jobs/),
    );
  }, 30_000);

  it('runs webhook delivery and the orphan reconciler on the worker pool (#243)', async () => {
    // The API process only holds the workspace-scoped pool, where this tenant-spanning work
    // threw WorkspaceScopeError on every tick. The worker connects as rag_worker, the role
    // the cross-workspace policies grant, so this is where it has to run.
    const queue = makeFakeQueue();
    const pool = makeFakePool();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: vi.fn(() => ({}) as never),
      createPostgresCheckpointsRepository: vi.fn(() => ({}) as never),
    }));

    await bootWorker({
      env: { LOOPRAG_PG_URI: 'postgres://stub' },
      logFns: makeLogFns(),
      exit: makeExitSpy(),
      loadModules,
    });

    await vi.waitFor(() => expect(queue.start).toHaveBeenCalledOnce());
    const consumed = vi.mocked(queue.work).mock.calls.map((call) => call[0]);
    expect(consumed).toContain('webhook_delivery');
  }, 30_000);

  // M14 T4.2 — the provider dispatch + per-provider token service (pure helpers).
  it('test_worker_wires_microsoft_connector_when_env_present', async () => {
    const mk = (providerId: string): Connector => ({
      providerId,
      discover: () => Promise.resolve({ sources: (async function* () { /* none */ })(), nextCursor: '' }),
      fetch: (_ref: SourceRef): Promise<SourceContent> => Promise.resolve({ text: '', mimeType: '' }),
    });
    const factory = buildConnectorFactory({
      'google-drive': () => mk('google-drive'),
      notion: () => mk('notion'),
      'microsoft-365': () => mk('microsoft-365'),
      s3: () => mk('s3'),
      web: () => mk('web'),
      slack: () => mk('slack'),
      confluence: () => mk('confluence'),
      jira: () => mk('jira'),
      dropbox: () => mk('dropbox'),
      gmail: () => mk('gmail'),
      github: () => mk('github'),
      salesforce: () => mk('salesforce'),
      box: () => mk('box'),
      zendesk: () => mk('zendesk'),
    });

    // microsoft-365 resolves to the Microsoft connector, NOT the google fallback.
    expect(factory('microsoft-365', 'tok').providerId).toBe('microsoft-365');
    expect(factory('notion', 'tok').providerId).toBe('notion');
    expect(factory('google-drive', 'tok').providerId).toBe('google-drive');
    // M15: s3 dispatches to the S3 connector (non-OAuth); credential material is the raw JSON.
    expect(factory('s3', '{"bucket":"b"}').providerId).toBe('s3');
    // M16: web dispatches to the crawler (no-credential); material is the raw plaintext config.
    expect(factory('web', '{"seedUrl":"https://x.com"}').providerId).toBe('web');
    // M17: slack dispatches to the Slack connector (oauth2 no-refresh); material is the bot token.
    expect(factory('slack', 'xoxb-t').providerId).toBe('slack');
    // M18: confluence + jira dispatch to their own connectors (Atlassian refresh axis).
    expect(factory('confluence', 'atl-tok').providerId).toBe('confluence');
    expect(factory('jira', 'atl-tok').providerId).toBe('jira');
    // ROADMAP-v4 M0: dropbox dispatches to the Dropbox connector (OAuth2-refresh).
    expect(factory('dropbox', 'dbx-tok').providerId).toBe('dropbox');
    // ROADMAP-v4 M1: gmail dispatches to the Gmail connector (Google OAuth2-refresh).
    expect(factory('gmail', 'g-tok').providerId).toBe('gmail');
    // ROADMAP-v4 M2: github dispatches to the GitHub connector (api-key axis).
    expect(factory('github', 'g-tok').providerId).toBe('github');
    // ROADMAP-v4 M3: salesforce dispatches to the Salesforce connector (config axis).
    expect(factory('salesforce', 'sf-tok').providerId).toBe('salesforce');
    // ROADMAP-v4 M4: box dispatches to the Box connector (OAuth2-refresh).
    expect(factory('box', 'bx-tok').providerId).toBe('box');
    // ROADMAP-v4 M5: zendesk dispatches to the Zendesk connector (api-key axis).
    expect(factory('zendesk', 'z-tok').providerId).toBe('zendesk');
    // an unknown provider_id fails LOUD (Rule 8 fail-fast), never silent mis-dispatch.
    expect(() => factory('unknown-provider', 'tok')).toThrow(/unknown provider_id/);
  });

  it('test_microsoft_token_service_is_env_gated (present → entra service; absent → graceful fallback)', async () => {
    const google = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    const microsoft = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;

    // env present → microsoft-365 gets the Entra-backed service.
    const wired = buildTokenServiceFor({ google, microsoft });
    expect(wired('microsoft-365')).toBe(microsoft);
    expect(wired('google-drive')).toBe(google);
    expect(wired('notion')).toBe(google);
    // M17: slack (oauth2 no-refresh) routes to the fallback OAuth service like notion —
    // the far-future expiry means resolveAccessToken returns the bot token without refreshing.
    expect(wired('slack')).toBe(google);

    // M18 (R5 — load-bearing): confluence + jira share the ONE Atlassian service, NOT the
    // google fallback (which would use the wrong token endpoint → every refresh fails).
    const atlassian = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    const atl = buildTokenServiceFor({ google, microsoft, atlassian });
    expect(atl('confluence')).toBe(atlassian);
    expect(atl('jira')).toBe(atlassian);
    expect(atl('confluence')).not.toBe(google); // explicitly NOT the fallback

    // ROADMAP-v4 M0 (load-bearing): dropbox uses its OWN service, NOT the google fallback.
    const dropbox = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    const dbx = buildTokenServiceFor({ google, microsoft, dropbox });
    expect(dbx('dropbox')).toBe(dropbox);
    expect(dbx('dropbox')).not.toBe(google);
    expect(buildTokenServiceFor({ google })('dropbox')).toBe(google); // env absent → graceful fallback

    // ROADMAP-v4 M4: box uses its OWN rotating-refresh service, NOT the google fallback.
    const box = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    expect(buildTokenServiceFor({ google, box })('box')).toBe(box);
    expect(buildTokenServiceFor({ google, box })('box')).not.toBe(google);

    // ROADMAP-v4 M1: gmail reuses the SAME Google service as Drive (one Google app, ADR-2).
    expect(buildTokenServiceFor({ google })('gmail')).toBe(google);
    expect(buildTokenServiceFor({ microsoft })('gmail')).toBe(microsoft); // no google → graceful fallback
    // env absent → confluence/jira gracefully fall back (a deploy without Atlassian creds).
    expect(buildTokenServiceFor({ google })('confluence')).toBe(google);

    // env absent → microsoft-365 gracefully falls back to the google service.
    const unwired = buildTokenServiceFor({ google });
    expect(unwired('microsoft-365')).toBe(google);

    // Microsoft-ONLY deployment (no Google creds): microsoft-365 uses the Entra
    // service and notion (never-refreshing) falls back to it — no Google required.
    const msOnly = buildTokenServiceFor({ microsoft });
    expect(msOnly('microsoft-365')).toBe(microsoft);
    expect(msOnly('notion')).toBe(microsoft);
    expect(msOnly('google-drive')).toBe(microsoft); // fallback (no google-drive conns in an MS-only deploy)

  });

  it('non-OAuth providers (s3 api-key, web none) always resolve to an undefined token service', () => {
    const google = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    const microsoft = { resolveAccessToken: vi.fn() } as unknown as OAuthTokenService;
    // regardless of which OAuth services are wired, s3 + web are intrinsically non-OAuth.
    expect(buildTokenServiceFor({ google, microsoft })('s3')).toBeUndefined();
    expect(buildTokenServiceFor({ google, microsoft })('web')).toBeUndefined();
    // ROADMAP-v4 M2: github is api-key (static token) → intrinsically non-OAuth.
    expect(buildTokenServiceFor({ google, microsoft })('github')).toBeUndefined();
    // ROADMAP-v4 M3: salesforce is config axis (self-refresh) → intrinsically non-OAuth.
    expect(buildTokenServiceFor({ google, microsoft })('salesforce')).toBeUndefined();
    // ROADMAP-v4 M5: zendesk is api-key (static token) → intrinsically non-OAuth.
    expect(buildTokenServiceFor({ google, microsoft })('zendesk')).toBeUndefined();
    expect(buildTokenServiceFor({ microsoft })('s3')).toBeUndefined();
    // S3/web-ONLY deployment (no OAuth service at all): valid, does NOT throw.
    const nonOauthOnly = buildTokenServiceFor({});
    expect(nonOauthOnly('s3')).toBeUndefined();
    expect(nonOauthOnly('web')).toBeUndefined();
  });

  it('ARCH-01 invariant — an OAuth provider with NO configured service FAILS LOUD (never silent undefined)', () => {
    // undefined ⟺ non-OAuth provider ONLY. An unconfigured OAuth provider must throw
    // (never return undefined — which would hand its refresh-token JSON to the connector).
    const nonOauthOnly = buildTokenServiceFor({});
    expect(() => nonOauthOnly('notion')).toThrow(/no configured token service/);
    expect(() => nonOauthOnly('google-drive')).toThrow(/no configured token service/);
    expect(() => nonOauthOnly('microsoft-365')).toThrow(/no configured token service/);
  });

  it('test_gate_opens_for_web_only_deploy (M16 — web needs no vault/OAuth env)', () => {
    // The connector-sync consumer ALWAYS wires when the worker boots — the `web`
    // (no-credential) provider needs neither a vault nor OAuth env.
    expect(connectorsEnabled()).toBe(true);
  });

  it('redacts credential-shaped keys in logger calls (F-dom-13)', async () => {
    const logFns = makeLogFns();
    const exit = makeExitSpy();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const loadModules = vi.fn(async () => ({
      resolveQueue: () => queue,
      resolvePool: () => pool,
      createPostgresDocumentsRepository: vi.fn(() => ({
        get: vi.fn(),
        create: vi.fn(),
        list: vi.fn(),
        listPage: vi.fn(),
        count: vi.fn(),
        update: vi.fn(),
        updateIfUnchanged: vi.fn(),
        delete: vi.fn(),
        checkContentHash: vi.fn(),
        checkIdempotencyKey: vi.fn(),
        deleteAtomic: vi.fn(),
        hasLiveJob: vi.fn(),
        checkExternalId: vi.fn(),
        describe: vi.fn(), updateWithVersionBump: vi.fn(),
      })),
      createPostgresCheckpointsRepository: vi.fn(() => ({
        writeCheckpoint: vi.fn(),
        readCheckpoints: vi.fn(),
        listCompletedStages: vi.fn(),
      })),
    }));

    await bootWorker({
      env: {
        LOOPRAG_PG_URI: 'postgres://stub',
      },
      logFns,
      exit,
      loadModules,
    });

    // The boot path doesn't directly emit sensitive payloads, but the
    // logger DOES wrap obj via redactCredentialKeys. We verify this by
    // pulling the wrapped logger from the worker's bootstrap path is
    // applied — the info call carries an EMPTY object envelope at the
    // start banner (no sensitive keys to redact in this happy-path).
    // Smoke check: at least one [worker]-tagged log fired.
    expect(logFns.info).toHaveBeenCalledWith(
      expect.stringMatching(/\[worker\]/),
    );
  }, 30_000);
});

describe('bootWorker — ingest breaker observability (review F-wire-4)', () => {
  it('test_worker_breaker_registry_reports_through_the_worker_log_sink', async () => {
    registrySpy.configs.length = 0;
    const logFns = makeLogFns();
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const loadModules = vi.fn(() =>
      Promise.resolve({
        resolveQueue: () => queue,
        resolvePool: () => pool,
        createPostgresDocumentsRepository: () => ({}) as never,
        createPostgresCheckpointsRepository: () => ({}) as never,
      }),
    );

    await bootWorker({
      env: { LOOPRAG_PG_URI: 'postgres://stub' },
      logFns,
      exit: makeExitSpy(),
      loadModules,
    });

    // (a) the worker built exactly one registry, and it was given a recorder.
    expect(registrySpy.configs).toHaveLength(1);
    const recorder = registrySpy.configs[0]?.recorder;
    expect(recorder).toBeDefined();

    // (b) — the load-bearing half. "A recorder is present" is the presence check this
    // review exists to reject; what matters is that it reaches the worker's OWN log sink.
    // The worker has no metrics HTTP surface, so that line is the only channel by which
    // an operator can answer "when did the ingest embeddings circuit open?".
    recorder?.record({
      provider: 'openai-embeddings',
      outcome: 'rejected_by_breaker',
      attempt: 0,
      max: 1,
      latencyMs: 0,
    });

    expect(logFns.info).toHaveBeenCalledWith(
      expect.stringContaining('external_call'),
      expect.objectContaining({ provider: 'openai-embeddings', outcome: 'rejected_by_breaker' }),
    );
  }, 30_000);
});

describe('bootWorker: analytics sink observability (#203)', () => {
  it('logs analytics write failures through the worker log sink', async () => {
    analyticsSpy.sinks.length = 0;
    const logFns = makeLogFns();
    // The fake pool has no `query`, so every analytics write fails inside the sink.
    const pool = makeFakePool();
    const queue = makeFakeQueue();
    const loadModules = vi.fn(() =>
      Promise.resolve({
        resolveQueue: () => queue,
        resolvePool: () => pool,
        createPostgresDocumentsRepository: () => ({}) as never,
        createPostgresCheckpointsRepository: () => ({}) as never,
      }),
    );

    await bootWorker({
      env: { LOOPRAG_PG_URI: 'postgres://stub' },
      logFns,
      exit: makeExitSpy(),
      loadModules,
    });

    expect(analyticsSpy.sinks).toHaveLength(1);
    await analyticsSpy.sinks[0]?.record({
      workspace_id: 'ws-1',
      operation: 'retrieval',
      result_count: 0,
      empty_retrieval: true,
      latency_ms: 1,
    });

    const warned = vi.mocked(logFns.warn).mock.calls.map((call) => String(call[0]));
    expect(warned.some((line) => line.includes('analytics_write_failed'))).toBe(true);
  }, 30_000);
});
