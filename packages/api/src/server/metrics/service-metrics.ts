/**
 * What the service publishes in the Prometheus format (#425), on a port of its own and never on the
 * port of the API, because it names workspaces.
 *
 * No series has a workspace in its labels except the use of the heaviest ones, which are always at
 * most `HEAVIEST`: with 50,000 workspaces, one series for each would overload the collector.
 */
import { createServer } from 'node:http';

import type { MiddlewareHandler } from 'hono';
import type { Pool } from 'pg';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';

const HEAVIEST = 10;
/** Two collectors, or one in a hurry, do not repeat the queries. */
const REFRESH_MS = 5_000;

export interface ServiceMetrics {
  /** Measures every request by its route, never by its path. */
  readonly middleware: MiddlewareHandler;
  /** The text a collector reads. The metrics of the process go out even when the database is down. */
  readonly read: () => Promise<string>;
  readonly contentType: string;
}

export interface ServiceMetricsOptions {
  /** Without it, only the process and its requests are measured. */
  readonly pool?: Pick<Pool, 'query'> | undefined;
  /** Reads the use of every workspace, so it needs a role that sees them all: the worker. */
  readonly workspaces?: boolean;
  readonly warn: (message: string) => void;
}

export function createServiceMetrics({ pool, workspaces = false, warn }: ServiceMetricsOptions): ServiceMetrics {
  const registry = new Registry();
  const registers = [registry];
  collectDefaultMetrics({ register: registry });
  const duration = new Histogram({
    name: 'looprag_http_request_duration_seconds',
    help: 'Time until the answer starts, by route. The one of a stream ends at its first byte.',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5, 10, 30],
    registers,
  });

  const middleware: MiddlewareHandler = async (c, next) => {
    const end = duration.startTimer();
    await next();
    // A path that matches nothing has the pattern of the last middleware as its route.
    end({ method: c.req.method, route: c.req.routePath, status: `${String(Math.floor(c.res.status / 100))}xx` });
  };

  const refresh = pool === undefined ? undefined : databaseMetrics(pool, registers, workspaces, warn);
  return {
    middleware,
    contentType: registry.contentType,
    async read() {
      await refresh?.();
      return registry.metrics();
    },
  };
}

function databaseMetrics(pool: Pick<Pool, 'query'>, registers: Registry[], workspaces: boolean, warn: (message: string) => void) {
  const up = new Gauge({ name: 'looprag_database_up', help: 'Whether the last reading of the database worked.', registers });
  const waiting = new Gauge({
    name: 'looprag_queue_jobs_waiting', help: 'Jobs that no worker has taken yet.', labelNames: ['queue'], registers,
  });
  const oldest = new Gauge({
    name: 'looprag_queue_oldest_job_age_seconds',
    help: 'How long ago the oldest waiting job was created. Zero when none waits.',
    labelNames: ['queue'],
    registers,
  });
  const heaviest = workspaces
    ? (['documents', 'stored_bytes', 'questions_per_month'] as const).map((measure) => ({
        measure,
        gauge: new Gauge({
          name: `looprag_heaviest_workspaces_${measure}`,
          help: `The ${String(HEAVIEST)} workspaces with the most ${measure.replaceAll('_', ' ')}.`,
          labelNames: ['workspace_id'],
          registers,
        }),
      }))
    : [];

  const query = async (): Promise<void> => {
    const queues = await pool.query<{ name: string; waiting: number; age: number }>(
      // A partial index of pg-boss covers the jobs that wait. A job put off to later is not late.
      `SELECT q.name, count(j.id)::int AS waiting,
              coalesce(extract(epoch FROM now() - min(j.created_on) FILTER (WHERE j.start_after <= now())), 0)::float8 AS age
         FROM pgboss.queue q LEFT JOIN pgboss.job j ON j.name = q.name AND j.state < 'active'
        GROUP BY q.name`,
    );
    for (const { name, waiting: jobs, age } of queues.rows) {
      waiting.set({ queue: name }, jobs);
      oldest.set({ queue: name }, age);
    }
    for (const { measure, gauge } of heaviest) {
      const { rows } = await pool.query<{ id: string; used: number }>(
        measure === 'questions_per_month'
          ? `SELECT workspace_id AS id, questions::float8 AS used FROM workspace_questions
              WHERE month = date_trunc('month', now() AT TIME ZONE 'UTC')::date ORDER BY questions DESC LIMIT ${String(HEAVIEST)}`
          : `SELECT workspace_id AS id, ${measure}::float8 AS used FROM workspace_usage
              WHERE ${measure} > 0 ORDER BY ${measure} DESC LIMIT ${String(HEAVIEST)}`,
      );
      // The ones that left the list leave the metrics.
      gauge.reset();
      for (const { id, used } of rows) gauge.set({ workspace_id: id }, used);
    }
  };

  let last: { readonly at: number; readonly done: Promise<void> } | undefined;
  return (): Promise<void> => {
    if (last === undefined || Date.now() - last.at >= REFRESH_MS) {
      const done = query().then(
        () => up.set(1),
        (error: unknown) => {
          up.set(0);
          warn(`metrics: the database was not read: ${error instanceof Error ? error.message : String(error)}`);
        },
      );
      last = { at: Date.now(), done };
    }
    return last.done;
  };
}

/** The port of `LOOPRAG_METRICS_PORT`. Nothing is published without it. */
export function metricsPortFrom(env: Readonly<Record<string, string | undefined>>): number | undefined {
  const value = env['LOOPRAG_METRICS_PORT']?.trim();
  if (value === undefined || value === '') return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`LOOPRAG_METRICS_PORT must be a port, and it is "${value}"`);
  return port;
}

/** Serves `GET /metrics`. A port that is taken is logged: the service goes on without metrics. */
export function serveMetrics(
  metrics: Pick<ServiceMetrics, 'read' | 'contentType'>,
  options: { readonly port: number; readonly warn: (message: string) => void; readonly onListening?: (port: number) => void },
): { readonly stop: () => void } {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url?.split('?')[0] !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    metrics.read().then(
      (text) => response.writeHead(200, { 'content-type': metrics.contentType }).end(text),
      (error: unknown) => {
        options.warn(`metrics: ${error instanceof Error ? error.message : String(error)}`);
        response.writeHead(500).end();
      },
    );
  });
  server.on('error', (error) => options.warn(`metrics are not served: ${error.message}`));
  server.listen(options.port, () => {
    const address = server.address();
    if (address !== null && typeof address === 'object') options.onListening?.(address.port);
  });
  server.unref();
  return {
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
