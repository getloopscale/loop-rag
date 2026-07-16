/**
 * ROADMAP-v5.md M1 (GraphRAG global-sensemaking, plan T3.1) — the metered community-report stage.
 *
 * Runs AFTER M0's `communitiesStage`. For each community it computes the content `report_sha`,
 * REUSES a cached report on a sha hit (zero LLM), else generates one (LLM report → embed →
 * cache), then writes the summary + embedding onto the (fresh) community row. Metered: a per-run
 * token budget halts generation FAIL-CLOSED once exceeded (already-written reports intact). Best-
 * effort per community (a malformed LLM response or embed failure skips that community, never the
 * whole ingest) and best-effort overall (the worker wraps it in try/catch). Emits the metrics the
 * worker logs (`graph_community_reports_generated` / `_reused` / `_tokens`). ADR-M1-2/3/5.
 */
import type { Pool } from 'pg';

import type { Embedder } from '../../embedders/index.js';
import {
  buildReportContext,
  parseReportResponse,
  renderFullContent,
  reportPromptMessages,
  reportSha,
  type CommunityReportRecord,
  type CommunityStore,
} from '../../graph-store/index.js';
import type { LlmProvider } from '../../llm-providers/index.js';

export interface CommunityReportsStageDeps {
  readonly communityStore: CommunityStore;
  readonly llmProvider: LlmProvider;
  readonly embedder: Embedder;
  readonly pool: Pool;
  /**
   * Per-run token budget. Generation halts FAIL-CLOSED once cumulative report tokens reach it
   * (0 = generate nothing; undefined = no cap). Cache reuses never count against it.
   */
  readonly tokenCap?: number;
  /** Report length hint passed to the prompt (words). */
  readonly maxWords?: number;
}

export interface CommunityReportsResult {
  readonly generated: number;
  readonly reused: number;
  readonly halted: boolean;
  readonly tokensUsed: number;
}

export async function communityReportsStage(
  deps: CommunityReportsStageDeps,
  target: { doc_id: string; collection_id: string },
): Promise<CommunityReportsResult> {
  // Resolve the scope from the just-ingested document's chunks (mirrors the M0 stages).
  const scopeRow = await deps.pool.query<{ workspace_id: string; collection_id: string }>(
    'SELECT workspace_id, collection_id FROM chunks WHERE document_id = $1 LIMIT 1',
    [target.doc_id],
  );
  if (scopeRow.rows.length === 0) return { generated: 0, reused: 0, halted: false, tokensUsed: 0 };
  const scope = {
    workspaceId: scopeRow.rows[0]!.workspace_id,
    collectionId: scopeRow.rows[0]!.collection_id,
  };

  const communities = await deps.communityStore.listCommunitiesForReport(scope);
  let generated = 0;
  let reused = 0;
  let tokensUsed = 0;
  let halted = false;

  for (const community of communities) {
    const sha = reportSha(
      community.members.map((m) => m.id),
      community.sourceChunkIds,
    );
    let record = await deps.communityStore.getCachedReport(scope, sha);

    if (record === null) {
      // Fail-closed cost gate BEFORE the LLM call.
      if (deps.tokenCap !== undefined && tokensUsed >= deps.tokenCap) {
        halted = true;
        break;
      }
      let parsed;
      let fullContent;
      try {
        const context = buildReportContext({
          communityKey: community.communityKey,
          members: community.members,
          relationships: community.relationships,
        });
        const response = await deps.llmProvider.generate(reportPromptMessages(context, deps.maxWords));
        tokensUsed += response.usage?.totalTokens ?? 0;
        parsed = parseReportResponse(response.text);
        fullContent = renderFullContent(parsed);
      } catch {
        // Best-effort: a malformed/failed LLM report skips this community (no row written).
        continue;
      }
      // The embed is a separate concern: a failed embed still persists the report with a
      // null embedding (the plan's documented failure semantic — M2 can re-embed later),
      // rather than dropping a good report.
      let embedding: number[] | null = null;
      try {
        embedding = await deps.embedder.embed(fullContent);
      } catch {
        embedding = null;
      }
      record = {
        reportSha: sha,
        title: parsed.title,
        summary: parsed.summary,
        fullContent,
        findings: parsed.findings,
        embedding,
      } satisfies CommunityReportRecord;
      try {
        await deps.communityStore.putCachedReport(scope, record);
        generated += 1;
      } catch {
        // Cache write failed (best-effort): skip persisting onto the community too, continue.
        continue;
      }
    } else {
      reused += 1;
    }

    // Best-effort per community: a persist failure here does not abort the remaining communities.
    try {
      await deps.communityStore.updateCommunityReport(scope, community.id, record.summary, record.embedding, sha);
    } catch {
      continue;
    }
  }

  return { generated, reused, halted, tokensUsed };
}
