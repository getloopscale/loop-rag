/**
 * ROADMAP-v4 M2 (T1.2) — the GitHub raw-fetch client (the concrete `GithubClient`).
 *
 * Calls the GitHub REST API v3 via stdlib `fetch` (ADR-2 — no `@octokit` SDK; the used
 * surface is 3 endpoints). `fetch` is injectable so the HTTP/parse/error paths are unit-
 * tested without a live GitHub (Dropbox-client precedent). A non-2xx maps to a typed
 * `GithubApiError` (Rule 8). `repo` is "owner/name".
 */
import { GithubApiError, type GithubClient, type GithubFile } from './github-connector.js';

const API_BASE = 'https://api.github.com';

interface RepoMeta {
  readonly default_branch?: string;
}
interface TreeEntry {
  readonly path?: string;
  readonly type?: string;
  readonly sha?: string;
}
interface TreeResponse {
  readonly tree?: readonly TreeEntry[];
  /** GitHub sets this when the recursive tree exceeded its size limit (partial result). */
  readonly truncated?: boolean;
}
interface ContentsResponse {
  readonly content?: string;
  readonly encoding?: string;
}

export interface GithubClientDeps {
  readonly token: string;
  /** Injectable fetch (default: global `fetch`) — lets the client be unit-tested hermetically. */
  readonly fetchImpl?: typeof fetch;
}

export function createGithubClient(deps: GithubClientDeps): GithubClient {
  const doFetch = deps.fetchImpl ?? fetch;
  const headers = {
    Authorization: `Bearer ${deps.token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'looprag-connector',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  async function get<T>(path: string): Promise<T> {
    const res = await doFetch(`${API_BASE}${path}`, { headers });
    if (!res.ok) throw new GithubApiError(`github ${path} failed: ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  return {
    async listPaths(repo: string): Promise<GithubFile[]> {
      const meta = await get<RepoMeta>(`/repos/${repo}`);
      const branch = meta.default_branch ?? 'main';
      const tree = await get<TreeResponse>(`/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      // Fail LOUD on a truncated tree (Rule 8) — silently ingesting a PARTIAL file list would
      // look complete while dropping data. The operator must scope the connector to fewer/smaller
      // repos (per-path traversal for >100k-entry repos is a documented follow-up).
      if (tree.truncated === true) {
        throw new GithubApiError(`github repo ${repo} tree is truncated (too large) — scope the connector to fewer paths`, 0);
      }
      if (tree.tree === undefined) throw new GithubApiError(`github repo ${repo} came without its files`, 0);
      return tree.tree.flatMap((e) => (e.type === 'blob' && e.path != null ? [{ path: e.path, sha: e.sha ?? '' }] : []));
    },

    async download(repo: string, path: string): Promise<Buffer> {
      // The contents API returns the file base64-encoded (encoding: 'base64').
      const c = await get<ContentsResponse>(`/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`);
      if (c.content == null) return Buffer.alloc(0);
      return Buffer.from(c.content, (c.encoding as BufferEncoding | undefined) ?? 'base64');
    },
  };
}
