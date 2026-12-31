/**
 * M17 connector (T3.1) — the Slack connector (conversational knowledge).
 *
 * Implements the domain `Connector` port over the `SlackClient` (DIP, hermetic-
 * testable). It tracks MANY channels on a single cursor: the cursor is a JSON
 * `{channelId: latest_ts}` watermark map (blueprint ADR-3, M14 cursor-map shape).
 * `discover` lists the channels the bot is IN, walks each channel's history from
 * its `oldest` watermark (exclusive → clean skip; history is newest-first), and
 * emits ONE `SourceRef` per THREAD (root + replies as one text unit) or standalone
 * message — a reply is gathered via its thread, never double-emitted (ADR-4). The
 * `SourceRef.externalId` is `"{channelId}:{ts}"` (split on the FIRST colon in
 * `fetch` — channel IDs are colon-free). A throttle (429/ratelimited) is retried a
 * bounded number of times honoring `Retry-After`; a `not_in_channel` skips ONE
 * channel; a fatal token error fails the whole run fail-closed.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/slack-connector-blueprint.md § 1
 */
import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';

import { SlackApiError, type SlackClient, type SlackMessage } from './slack-client.js';

/** Injected sleep + retry bound + skip hook (deterministic in tests). */
export interface SlackConnectorDeps {
  readonly sleep?: (ms: number) => Promise<void>;
  /** Max attempts per Slack call before a throttle propagates (default 4). */
  readonly maxRetries?: number;
  /** Whether to ask who wrote each message (default yes). */
  readonly authors?: boolean;
  /** Called when a channel is skipped mid-sync (e.g. the bot was removed) — auditable. */
  readonly onSkip?: (event: { channel: string; reason: string }) => void;
}

/** A `{channelId: latest_ts}` cursor. Empty/unparseable/non-object → `{}` (first sync). */
function parseCursor(cursor: string | undefined): Record<string, string> {
  if (cursor === undefined || cursor === '') return {};
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** The id of a message is the time it was sent, in seconds. */
const timeOf = (ts: string): string | undefined => {
  const seconds = Number(ts);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
};

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

/**
 * Render Slack message text to readable plain text (best-effort, zero API calls,
 * ADR-5): strip the `<…>` mention/link grammar (keep the `|label`; `<@U…>`→`@U…`;
 * specials `<!here>`→`@here`), then unescape the three Slack entities LAST so they
 * are not re-parsed.
 */
export function renderSlackText(raw: string): string {
  // `[^<>]` and not `[^>]`: a token never contains `<` (Slack sends a literal one as `&lt;`), and
  // letting the class cross it made a run of unclosed `<` backtrack quadratically (#321).
  const stripped = raw.replace(/<([^<>]*)>/g, (_m, inner: string) => {
    if (inner.startsWith('!')) {
      // special commands: <!here>, <!channel>, <!everyone>, <!subteam^S1|@team>
      const body = inner.slice(1);
      const pipe = body.indexOf('|');
      if (pipe >= 0) return body.slice(pipe + 1);
      const caret = body.indexOf('^');
      return `@${caret >= 0 ? body.slice(0, caret) : body}`;
    }
    const pipe = inner.indexOf('|');
    if (pipe >= 0) return inner.slice(pipe + 1); // <#C1|name> / <https://x|label> → label
    return inner; // <@U1> → @U1 (the `@` is already part of inner); <https://x> → https://x
  });
  // Unescape LAST, and `&amp;` LAST OF ALL — Slack encodes `&`→`&amp;` first, then
  // `<`→`&lt;` / `>`→`&gt;`, so decoding MUST reverse that order (angle entities first,
  // ampersand last). Decoding `&amp;` first would turn a user-typed literal `&lt;`
  // (on the wire as `&amp;lt;`) into `<` — a double-unescape that reconstructs tags.
  return stripped.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** A cached message's fetch material (avoids re-fetching a standalone message). */
interface CachedMessage {
  readonly channel: string;
  readonly ts: string;
  readonly isThread: boolean;
  readonly text: string; // rendered standalone text (unused for threads)
  readonly by: Pick<SlackMessage, 'user' | 'username'>;
}

export function createSlackConnector(client: SlackClient, deps: SlackConnectorDeps = {}): Connector {
  const sleep = deps.sleep ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 4;
  const warn = deps.onSkip ?? ((): void => undefined);
  const cache = new Map<string, CachedMessage>();

  /** Run a Slack call with a bounded Retry-After retry on a retryable throttle. */
  async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof SlackApiError && err.retryable && attempt < maxRetries) {
          await sleep(err.retryAfter * 1000);
          continue;
        }
        throw err;
      }
    }
  }

  /** What only makes a document better. A token without the scope, or a workspace that does not say, goes without it. */
  async function optional<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await withRetry(fn);
    } catch (err) {
      if (err instanceof SlackApiError) return undefined;
      throw err;
    }
  }

  const names = new Map<string, Promise<string | undefined>>();
  let refused = false;
  const nameOf = async ({ user, username }: Pick<SlackMessage, 'user' | 'username'>): Promise<string | undefined> => {
    if (username !== undefined || user === undefined || deps.authors === false || refused) return username;
    let name = names.get(user);
    if (name === undefined) {
      name = withRetry(() => client.userName(user)).catch((err: unknown) => {
        if (!(err instanceof SlackApiError)) throw err;
        // The same answer for everybody, so nobody else is asked for.
        if (err.fatal) refused = true;
        return undefined;
      });
      names.set(user, name);
    }
    return name;
  };

  return {
    providerId: 'slack',

    async discover(cursor?: string): Promise<DiscoverResult> {
      const cursorMap = parseCursor(cursor);
      const nextMap: Record<string, string> = { ...cursorMap };
      let skippedChannel = false;
      const sources: SourceRef[] = [];
      const address = await optional(() => client.workspaceUrl());

      // Enumerate all channels the bot can read (paginated), keeping members only.
      const channels = [];
      let listCursor: string | undefined;
      for (;;) {
        const page = await withRetry(() => client.listChannels(listCursor));
        for (const ch of page.channels) if (ch.isMember) channels.push(ch);
        if (page.nextCursor === '') break;
        listCursor = page.nextCursor;
      }

      for (const channel of channels) {
        let newest = cursorMap[channel.id];
        let histCursor: string | undefined;
        try {
          for (;;) {
            const page = await withRetry(() =>
              client.getHistory(channel.id, {
                ...(cursorMap[channel.id] !== undefined ? { oldest: cursorMap[channel.id] } : {}),
                ...(histCursor !== undefined ? { cursor: histCursor } : {}),
              }),
            );
            for (const msg of page.messages) {
              // A reply (threadTs set AND != ts) is gathered via its thread root — skip.
              if (msg.threadTs !== undefined && msg.threadTs !== msg.ts) continue;
              const isThread = msg.threadTs === msg.ts && (msg.replyCount ?? 0) > 0;
              const externalId = `${channel.id}:${msg.ts}`;
              cache.set(externalId, {
                channel: channel.id,
                ts: msg.ts,
                isThread,
                text: isThread ? '' : renderSlackText(msg.text),
                by: msg,
              });
              sources.push({
                externalId,
                name: `#${channel.name}`,
                mimeType: 'text/plain',
                origin: {
                  url: address === undefined ? undefined : `${address}archives/${channel.id}/p${msg.ts.replace('.', '')}`,
                  path: `#${channel.name}`,
                  createdAt: timeOf(msg.ts),
                },
                removed: false,
              });
              if (newest === undefined || msg.ts > newest) newest = msg.ts;
            }
            if (page.nextCursor === '') break;
            histCursor = page.nextCursor;
          }
        } catch (err) {
          // A per-channel failure (bot removed / channel gone) skips that channel
          // (its watermark is left unadvanced → retried next run); a fatal token
          // error propagates and fails the whole run fail-closed.
          if (err instanceof SlackApiError && err.skippable) {
            warn({ channel: channel.id, reason: err.slackError });
            skippedChannel = true;
            continue;
          }
          throw err;
        }
        // Advance the channel's watermark ONLY after it drained successfully.
        if (newest !== undefined) nextMap[channel.id] = newest;
      }

      return {
        sources: fromArray(sources),
        nextCursor: JSON.stringify(nextMap),
        isComplete: () => (cursor ?? '') === '' && !skippedChannel,
      };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const idx = ref.externalId.indexOf(':');
      // Fail fast on a malformed ref (mirrors the M14 sibling) — a colon-less id would
      // silently corrupt channel/ts (slice(0,-1)) rather than surfacing the bad input.
      if (idx < 0) throw new Error(`slack: malformed externalId "${ref.externalId}" (expected "{channel}:{ts}")`);
      const channel = ref.externalId.slice(0, idx);
      const ts = ref.externalId.slice(idx + 1);
      const cached = cache.get(ref.externalId);
      if (cached !== undefined && !cached.isThread) {
        cache.delete(ref.externalId); // evict on read (bounds memory)
        return { text: cached.text, mimeType: 'text/plain', origin: { author: await nameOf(cached.by) } };
      }
      cache.delete(ref.externalId);
      // A thread (or a cache miss) — assemble the parent + all replies into one unit.
      const messages: SlackMessage[] = [];
      let replyCursor: string | undefined;
      for (;;) {
        const page = await withRetry(() => client.getReplies(channel, ts, replyCursor));
        messages.push(...page.messages);
        if (page.nextCursor === '') break;
        replyCursor = page.nextCursor;
      }
      const [first, last] = [messages[0], messages.at(-1)];
      return {
        text: messages.map((message) => renderSlackText(message.text)).join('\n\n'),
        mimeType: 'text/plain',
        origin: {
          author: first === undefined ? undefined : await nameOf(first),
          modifiedAt: last === undefined ? undefined : timeOf(last.ts),
        },
      };
    },
  };
}
