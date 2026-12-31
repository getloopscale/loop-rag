/**
 * ROADMAP-v4 M2 (T1.2) — the GitHub connector.
 *
 * Implements the domain `Connector` port over the `GithubClient` port (DIP, hermetic-
 * testable). GitHub is the api-key axis (ADR-1): the credential is a static token +
 * a repo list, stored as an encrypted `{token, repos}` config blob. `discover` does a
 * full sweep — list every text/markdown blob across the configured repos (Git Trees,
 * recursive); the M11 sha-dedup makes unchanged files cheap no-ops (S3 ADR-2), so no
 * delta cursor is needed (`nextCursor:''`). The `owner/repo:path` is the stable
 * `external_id`.
 */
import { basename } from 'node:path';

import type { Connector, DiscoverResult, SourceContent, SourceRef } from 'looprag-core/connectors';

import { FileParseError } from '../ingest/file-to-text.js';

import { extractConnectorSource } from './_connector-extract.js';
import { SourceUnavailableError } from './connector-sync.js';
import { mimeFromName } from './mime-from-name.js';

/** A file of the default branch. `sha` is the one of its content. */
export interface GithubFile {
  readonly path: string;
  readonly sha: string;
}

/** Narrow port over the GitHub REST API (the DIP boundary; raw-fetch impl in `github-client.ts`). */
export interface GithubClient {
  /** Every blob path in a repo's default branch (recursive tree). `repo` = "owner/name". */
  listPaths(repo: string): Promise<GithubFile[]>;
  /** Download one file's bytes from a repo. */
  download(repo: string, path: string): Promise<Buffer>;
}

/** The parsed GitHub connection config (the decrypted credential blob). */
export interface GithubConnectorConfig {
  readonly token: string;
  readonly repos: readonly string[];
}

/** Raised on a GitHub API failure (401/403/429/5xx) — typed, carries the HTTP status. */
export class GithubApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GithubApiError';
    this.status = status;
  }
}

/** Parse + validate the decrypted credential blob (fail-fast; one module owns the contract — S3 DRY). */
export function parseGithubConfig(json: string): GithubConnectorConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new GithubApiError('malformed GitHub credential JSON', 0);
  }
  if (raw === null || typeof raw !== 'object') throw new GithubApiError('GitHub credential is not an object', 0);
  const r = raw as Record<string, unknown>;
  if (typeof r['token'] !== 'string' || r['token'] === '') throw new GithubApiError('GitHub credential missing token', 0);
  if (!Array.isArray(r['repos']) || r['repos'].length === 0 || !r['repos'].every((x) => typeof x === 'string' && x !== '')) {
    throw new GithubApiError('GitHub credential missing a non-empty repos array', 0);
  }
  return { token: r['token'], repos: r['repos'] as string[] };
}

/** Serialize a config to the credential blob (paired with parseGithubConfig so they cannot drift). */
export function serializeGithubConfig(config: GithubConnectorConfig): string {
  return JSON.stringify({ token: config.token, repos: config.repos });
}

/** Split an `owner/repo:path` external_id on the FIRST colon (a repo never contains one). */
function splitExternalId(externalId: string): { repo: string; path: string } {
  const i = externalId.indexOf(':');
  return { repo: externalId.slice(0, i), path: externalId.slice(i + 1) };
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createGithubConnector(client: GithubClient, repos: readonly string[]): Connector {
  return {
    providerId: 'github',

    async discover(): Promise<DiscoverResult> {
      const sources: SourceRef[] = [];
      for (const repo of repos) {
        for (const { path, sha } of await client.listPaths(repo)) {
          const mimeType = mimeFromName(path);
          if (mimeType === undefined) continue; // unsupported type — skip
          sources.push({ externalId: `${repo}:${path}`, name: basename(path), mimeType, ...(sha === '' ? {} : { version: sha }), origin: { url: `https://github.com/${repo}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}`, path: `${repo}/${path}` }, removed: false });
        }
      }
      // Full sweep — no delta cursor; the sha-dedup makes unchanged files cheap no-ops (S3 model).
      return { sources: fromArray(sources), nextCursor: '', isComplete: () => true };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const { repo, path } = splitExternalId(ref.externalId);
      try {
        const buf = await client.download(repo, path);
        return await extractConnectorSource(buf, ref.mimeType, ref.name);
      } catch (err) {
        if (err instanceof FileParseError) throw new SourceUnavailableError(ref.externalId, err);
        throw err;
      }
    },
  };
}
