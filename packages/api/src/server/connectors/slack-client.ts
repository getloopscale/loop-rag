/**
 * M17 — the raw-REST Slack Web API client (read surface: conversations.list /
 * .history / .replies).
 *
 * Raw `fetch` (blueprint ADR-1 / Rule 9): `@slack/web-api` anchors `axios` below the
 * CVE-patched line + ~12 transitive deps + a second HTTP stack for 3 endpoints — a
 * net-negative. Every call carries `Authorization: Bearer <botToken>` (never a
 * query-string token). Slack returns HTTP 200 with `{ok:false, error}` for API-level
 * failures, so the client MUST branch on `body.ok` and throw a typed `SlackApiError`
 * classified fatal (token dead) / skippable (channel gone) / retryable (rate limited).
 * A 429 arrives as an HTTP status AND/OR `{ok:false, error:'ratelimited'}` — both are
 * honored with the `Retry-After` header (seconds).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/slack-connector-blueprint.md § 5-6
 */
const API_BASE = 'https://slack.com/api';
const DEFAULT_HISTORY_LIMIT = 200;
const DEFAULT_RETRY_AFTER_S = 1;

/** Slack `error` codes that mean the token cannot operate (fail-closed, non-retryable). */
const FATAL_ERRORS = new Set([
  'invalid_auth', 'token_revoked', 'account_inactive', 'not_authed', 'token_expired', 'missing_scope',
]);
/** Slack `error` codes that skip ONE channel and continue the sweep. */
const SKIPPABLE_ERRORS = new Set(['not_in_channel', 'channel_not_found', 'is_archived']);

/** A channel from `conversations.list` (the fields M17 consumes). */
export interface SlackChannel {
  readonly id: string;
  readonly name: string;
  readonly isMember: boolean;
}

/** A message from `conversations.history` / `.replies`. */
export interface SlackMessage {
  readonly ts: string;
  readonly threadTs?: string;
  readonly text: string;
  readonly user?: string;
  readonly replyCount?: number;
  readonly subtype?: string;
}

/** One cursor-paginated page. */
export interface SlackPage<T> {
  readonly items: T[];
  readonly nextCursor: string;
}

/** Raised on a Slack API failure — typed, classified, never a bare crash. */
export class SlackApiError extends Error {
  readonly slackError: string;
  readonly status: number;
  readonly fatal: boolean;
  readonly skippable: boolean;
  readonly retryable: boolean;
  readonly retryAfter: number;
  constructor(args: { slackError: string; status: number; fatal: boolean; skippable: boolean; retryable: boolean; retryAfter: number }) {
    super(`Slack API error: ${args.slackError} (HTTP ${args.status})`);
    this.name = 'SlackApiError';
    this.slackError = args.slackError;
    this.status = args.status;
    this.fatal = args.fatal;
    this.skippable = args.skippable;
    this.retryable = args.retryable;
    this.retryAfter = args.retryAfter;
  }
}

/** Injected fetch for hermetic tests (defaults to the platform `fetch`). */
export type SlackFetch = (
  url: string,
  init: { method: string; headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

/** Narrow port over the Slack read API (the DIP boundary). */
export interface SlackClient {
  /** List channels (public + private); `isMember` flags the ones the bot can read. */
  listChannels(cursor?: string): Promise<{ channels: SlackChannel[]; nextCursor: string }>;
  /** One page of a channel's history (newest-first); `oldest` (exclusive) bounds incremental sync. */
  getHistory(channel: string, opts: { oldest?: string; cursor?: string }): Promise<{ messages: SlackMessage[]; nextCursor: string }>;
  /** One page of a thread's replies (parent first, then replies). */
  getReplies(channel: string, threadTs: string, cursor?: string): Promise<{ messages: SlackMessage[]; nextCursor: string }>;
}

interface SlackEnvelope {
  readonly ok?: boolean;
  readonly error?: string;
  readonly channels?: { id?: string; name?: string; is_member?: boolean }[];
  readonly messages?: { ts?: string; thread_ts?: string; text?: string; user?: string; reply_count?: number; subtype?: string }[];
  readonly response_metadata?: { next_cursor?: string };
}

function parseRetryAfter(headers: { get(name: string): string | null }): number {
  const raw = headers.get('Retry-After');
  if (raw === null) return DEFAULT_RETRY_AFTER_S;
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) || n <= 0 ? DEFAULT_RETRY_AFTER_S : n;
}

/** Map a Slack failure (HTTP 429 or `{ok:false, error}`) to a typed, classified error. */
function slackError(code: string, status: number, retryAfter: number): SlackApiError {
  const retryable = code === 'ratelimited' || status === 429;
  return new SlackApiError({
    slackError: code,
    status,
    fatal: FATAL_ERRORS.has(code),
    skippable: SKIPPABLE_ERRORS.has(code),
    retryable,
    retryAfter,
  });
}

export function createSlackClient(botToken: string, fetchImpl?: SlackFetch): SlackClient {
  const doFetch: SlackFetch = fetchImpl ?? globalThis.fetch;

  /** GET a Slack method + validate the `ok:false`-on-200 envelope (single choke point). */
  async function call(method: string, params: Record<string, string>): Promise<SlackEnvelope> {
    const qs = new URLSearchParams(params).toString();
    const res = await doFetch(`${API_BASE}/${method}?${qs}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${botToken}` },
    });
    // 429 can arrive as an HTTP status BEFORE a JSON body.
    if (res.status === 429) {
      throw slackError('ratelimited', 429, parseRetryAfter(res.headers));
    }
    const body = (await res.json()) as SlackEnvelope;
    if (body.ok === false) {
      // Slack surfaces API errors as HTTP 200 + {ok:false, error} (incl. ratelimited).
      throw slackError(body.error ?? 'unknown_error', res.status, parseRetryAfter(res.headers));
    }
    return body;
  }

  return {
    async listChannels(cursor?: string): Promise<{ channels: SlackChannel[]; nextCursor: string }> {
      const body = await call('conversations.list', {
        types: 'public_channel,private_channel',
        limit: '200',
        exclude_archived: 'true',
        ...(cursor !== undefined && cursor !== '' ? { cursor } : {}),
      });
      const channels: SlackChannel[] = (body.channels ?? [])
        .filter((c): c is { id: string; name?: string; is_member?: boolean } => typeof c.id === 'string')
        .map((c) => ({ id: c.id, name: c.name ?? c.id, isMember: c.is_member === true }));
      return { channels, nextCursor: body.response_metadata?.next_cursor ?? '' };
    },

    async getHistory(channel: string, opts: { oldest?: string; cursor?: string }): Promise<{ messages: SlackMessage[]; nextCursor: string }> {
      const body = await call('conversations.history', {
        channel,
        limit: String(DEFAULT_HISTORY_LIMIT),
        ...(opts.oldest !== undefined && opts.oldest !== '' ? { oldest: opts.oldest } : {}),
        ...(opts.cursor !== undefined && opts.cursor !== '' ? { cursor: opts.cursor } : {}),
      });
      return { messages: mapMessages(body.messages), nextCursor: body.response_metadata?.next_cursor ?? '' };
    },

    async getReplies(channel: string, threadTs: string, cursor?: string): Promise<{ messages: SlackMessage[]; nextCursor: string }> {
      const body = await call('conversations.replies', {
        channel,
        ts: threadTs,
        limit: String(DEFAULT_HISTORY_LIMIT),
        ...(cursor !== undefined && cursor !== '' ? { cursor } : {}),
      });
      return { messages: mapMessages(body.messages), nextCursor: body.response_metadata?.next_cursor ?? '' };
    },
  };
}

function mapMessages(raw: SlackEnvelope['messages']): SlackMessage[] {
  return (raw ?? [])
    .filter((m): m is { ts: string } & typeof m => typeof m.ts === 'string')
    .map((m) => ({
      ts: m.ts,
      text: m.text ?? '',
      ...(typeof m.thread_ts === 'string' ? { threadTs: m.thread_ts } : {}),
      ...(typeof m.user === 'string' ? { user: m.user } : {}),
      ...(typeof m.reply_count === 'number' ? { replyCount: m.reply_count } : {}),
      ...(typeof m.subtype === 'string' ? { subtype: m.subtype } : {}),
    }));
}
