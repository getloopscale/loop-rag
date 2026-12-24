/**
 * Persistent evidence record consumed by the R1.4.x dogfood gate
 * orchestrator (`scripts/dogfood-retrievers-hardening.sh`).
 *
 * R1.4.x.1 T4.1 (F-5 + F-6 absorbed): the original module also exposed
 * `computeAggregate`, `resetEvidence`, and `readCurrentEvidence`. After the
 * race-fix in R1.4.x commit `3596ac5` (the vitest aggregator was demoted to
 * a structural anchor), those three exports had zero callers. Deleted as
 * dead code per /review F-5 + F-6 + Unbreakable Rule 9 (Don't Reinvent).
 *
 * Architecture (post-cleanup):
 *  - Each source test calls `recordScenarioPass(title)` at the END of its
 *    passing `it()` block; this helper appends to the evidence file.
 *  - Aggregate computation lives in `scripts/dogfood-retrievers-hardening.sh`
 *    (race-free bash + jq intersection of `passed_titles[]` against the
 *    LOCKED 8 titles). This helper only RECORDS individual passes; it does
 *    NOT compute or assert the aggregate.
 *
 * Storage: JSON file at the path declared in plan v1.1 § Dogfood Evolution.
 * Format:
 *   {
 *     "passed_titles": ["T0.1 default_tokenizer_dispose_chains", ...],
 *     "retrievers_hardening_gates_passed": 8        // written by bash script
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
