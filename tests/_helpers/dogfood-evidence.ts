/**
 * Persistent evidence record consumed by the R1.4.x dogfood gate
 * aggregator + bash script.
 *
 * EC-2 absorbed: each of the 7 source tests calls `recordScenarioPass(title)`
 * at the END of its passing assertion block; the aggregator
 * (`zzz-hardening-aggregator.test.ts`) calls `computeAggregate(LOCKED_TITLES)`
 * to derive `retrievers_hardening_gates_passed` from the intersection.
 *
 * Storage: JSON file at the path declared in plan v1.1 § Dogfood Evolution.
 * Format:
 *   {
 *     "passed_titles": ["T0.1 default_tokenizer_dispose_chains", ...],
 *     "retrievers_hardening_gates_passed": 8
 *   }
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const EVIDENCE_PATH = join(
  process.cwd(),
  '.claude',
  'knowledge-base',
  'dogfood',
  'evidence',
  'r1-4-x-retrievers-hardening.json',
);

interface EvidenceShape {
  passed_titles: string[];
  retrievers_hardening_gates_passed?: number;
}

function readEvidence(): EvidenceShape {
  if (!existsSync(EVIDENCE_PATH)) return { passed_titles: [] };
  const raw = readFileSync(EVIDENCE_PATH, 'utf-8');
  try {
    const parsed = JSON.parse(raw) as EvidenceShape;
    if (!Array.isArray(parsed.passed_titles)) return { passed_titles: [] };
    return parsed;
  } catch {
    return { passed_titles: [] };
  }
}

function writeEvidence(shape: EvidenceShape): void {
  mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
  writeFileSync(EVIDENCE_PATH, JSON.stringify(shape, null, 2) + '\n', 'utf-8');
}

/** Append a passing scenario title to the evidence file (idempotent). */
export function recordScenarioPass(title: string): void {
  const current = readEvidence();
  if (!current.passed_titles.includes(title)) {
    current.passed_titles.push(title);
    writeEvidence(current);
  }
}

/** Compute final aggregate count: how many LOCKED titles appear in
 * `passed_titles[]`. Writes back as `retrievers_hardening_gates_passed`. */
export function computeAggregate(lockedTitles: readonly string[]): number {
  const current = readEvidence();
  const set = new Set(current.passed_titles);
  const passed = lockedTitles.filter((t) => set.has(t)).length;
  current.retrievers_hardening_gates_passed = passed;
  writeEvidence(current);
  return passed;
}

/** Reset the evidence file (used by bash script before a fresh run). */
export function resetEvidence(): void {
  writeEvidence({ passed_titles: [] });
}

/** Test introspection helper — returns the current evidence shape. */
export function readCurrentEvidence(): EvidenceShape {
  return readEvidence();
}
