/**
 * Regression detection for /dogfood-run.
 *
 * Selection criterion (LOCKED per plan EC-3 + dogfood-run-golden-rule § 5):
 *   - Same slice_invoked_from ONLY (cross-scenario comparison is FORBIDDEN)
 *   - Most recent baseline by lex-descending directory name (dir format
 *     `YYYY-MM-DD-HHMMSS-{slice}` makes lex = chronological)
 *   - First run for a slice → { baseline: null, regressions: [] }
 *
 * Plan: dogfood-run-skill v1.1 T3.1
 * EC-3 absorbed: explicit criterion (not by mtime, not by lex on filename,
 *                not cross-slice — by slice_invoked_from frontmatter)
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ScenarioResult, RegressionInfo } from './evidence.js';

function _projectRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
}

function _evidenceDir(root: string): string {
  return resolve(root, '.claude', 'knowledge-base', 'dogfood', 'evidence');
}

/**
 * Read the `slice_invoked_from` field from a run.md frontmatter.
 * Returns null if file missing or field not present.
 */
async function _readSliceFromFrontmatter(runMdPath: string): Promise<string | null> {
  try {
    const text = await readFile(runMdPath, 'utf-8');
    const match = text.match(/^slice_invoked_from:\s*(\S+)\s*$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Find the most recent prior evidence directory whose run.md frontmatter
 * has `slice_invoked_from` matching the current slice.
 *
 * Returns the directory NAME (not full path), or null if no prior run
 * for this slice exists.
 */
export async function findBaselineDir(slice: string, opts?: { projectRoot?: string; excludeDir?: string }): Promise<string | null> {
  const root = opts?.projectRoot ?? _projectRoot();
  const evidenceRoot = _evidenceDir(root);

  let entries: string[];
  try {
    entries = await readdir(evidenceRoot);
  } catch {
    return null;
  }

  // lex-descending = chronological-descending (dir name format
  // YYYY-MM-DD-HHMMSS-{slice})
  const sorted = entries
    .filter((e) => e !== opts?.excludeDir)
    .sort()
    .reverse();

  for (const dirName of sorted) {
    const runMdPath = resolve(evidenceRoot, dirName, 'run.md');
    const baselineSlice = await _readSliceFromFrontmatter(runMdPath);
    if (baselineSlice === slice) {
      return dirName;
    }
  }

  return null;
}

/**
 * Compare current scenario results against a baseline directory's run.json.
 * Returns the set of scenarios that regressed (pass → fail) and recovered
 * (fail → pass).
 */
export async function compareWithBaseline(
  currentResults: readonly ScenarioResult[],
  baselineDir: string,
  opts?: { projectRoot?: string },
): Promise<{ new_failures: string[]; recovered: string[] }> {
  const root = opts?.projectRoot ?? _projectRoot();
  const baselinePath = resolve(_evidenceDir(root), baselineDir, 'run.json');

  let baseline: { results: ScenarioResult[] };
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf-8')) as { results: ScenarioResult[] };
  } catch {
    return { new_failures: [], recovered: [] };
  }

  const baselineMap = new Map<string, 'pass' | 'partial' | 'fail'>();
  for (const r of baseline.results) baselineMap.set(r.id, r.outcome);

  const new_failures: string[] = [];
  const recovered: string[] = [];
  for (const cur of currentResults) {
    const prior = baselineMap.get(cur.id);
    if (prior === undefined) continue; // new scenario, not a regression
    const wasPassing = prior === 'pass';
    const isPassing = cur.outcome === 'pass';
    if (wasPassing && !isPassing) new_failures.push(cur.id);
    if (!wasPassing && isPassing) recovered.push(cur.id);
  }

  return { new_failures, recovered };
}

/**
 * Top-level regression detector — finds baseline, compares, returns RegressionInfo.
 */
export async function detectRegressions(
  slice: string,
  currentResults: readonly ScenarioResult[],
  opts?: { projectRoot?: string; excludeDir?: string },
): Promise<RegressionInfo> {
  const baseline = await findBaselineDir(slice, opts);
  if (baseline === null) {
    return { baseline_evidence: null, new_failures: [], recovered: [] };
  }
  const { new_failures, recovered } = await compareWithBaseline(currentResults, baseline, opts);
  return {
    baseline_evidence: baseline,
    new_failures,
    recovered,
  };
}
