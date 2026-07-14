/**
 * Deterministic 2WikiMultihopQA-slice builder (ROADMAP-v8 M0 T1.1, ADR D2).
 *
 * Samples a bounded, license-clean slice of the in-repo 2Wiki corpus
 * (Apache-2.0 upstream, `.claude/knowledge-base/references/hipporag/...`,
 * READ-ONLY) into:
 *   - a `{documents:[{id,text}]}` corpus (text = "<title>\n<passage>"), and
 *   - a `{k,corpus,matchOn:'document_id',cases:[…]}` factoid EvalDataset with
 *     minted stable `doc-2wiki-{NNNN}` gold ids.
 *
 * 2Wiki ships no per-passage ids, so the builder mints ONE stable id per unique
 * corpus title (all 6119 titles are unique) and maps supporting-fact titles →
 * those ids, reusing `matchOn:'document_id'` (the v6 dataset's proven approach).
 * A seeded PRNG (mulberry32, inline — no new dependency) makes the sample
 * byte-reproducible for a fixed seed. Questions whose supporting titles do not
 * all resolve to a corpus title are EXCLUDED (no dangling gold).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface WikiCorpusDoc {
  readonly title: string;
  readonly text: string;
}
interface WikiQaRecord {
  readonly _id: string;
  readonly type: string;
  readonly question: string;
  readonly supporting_facts: readonly (readonly [string, number])[];
  readonly answer: string;
}

export interface SliceDoc {
  readonly id: string;
  readonly text: string;
}
export interface SliceCase {
  readonly id: string;
  readonly stratum: 'local_fact' | 'multi_hop';
  readonly question: string;
  readonly gold_chunk_ids: readonly string[];
}
export interface SliceOutput {
  readonly corpus: { readonly documents: readonly SliceDoc[] };
  readonly dataset: {
    readonly k: number;
    readonly corpus: string;
    readonly matchOn: 'document_id';
    readonly cases: readonly SliceCase[];
  };
}

const REF_DIR = '../../../../../.claude/knowledge-base/references/hipporag/reproduce/dataset';

function loadRef<T>(file: string): T {
  const path = fileURLToPath(new URL(`${REF_DIR}/${file}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** mulberry32 — a tiny deterministic PRNG seeded by a 32-bit integer. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle of a COPY of `items`, driven by `rand`. */
function seededShuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function mintId(index: number): string {
  return `doc-2wiki-${String(index).padStart(4, '0')}`;
}

/**
 * Build a deterministic bounded 2Wiki slice. `targetDocs` is a soft ceiling on
 * the number of unique referenced titles (docs); the sample grows until it is
 * reached or the question pool is exhausted.
 */
export function buildSlice(seed: number, targetDocs: number): SliceOutput {
  const corpusDocs = loadRef<WikiCorpusDoc[]>('2wikimultihopqa_corpus.json');
  const qa = loadRef<WikiQaRecord[]>('2wikimultihopqa.json');

  const textByTitle = new Map<string, string>();
  for (const d of corpusDocs) if (!textByTitle.has(d.title)) textByTitle.set(d.title, d.text);

  const rand = mulberry32(seed);
  const shuffled = seededShuffle(qa, rand);

  // Greedily pick questions whose supporting titles all resolve to the corpus,
  // minting a stable id per unique referenced title until targetDocs is hit.
  const idByTitle = new Map<string, string>();
  const cases: SliceCase[] = [];
  for (const q of shuffled) {
    if (idByTitle.size >= targetDocs) break;
    const titles = q.supporting_facts.map(([t]) => t);
    if (titles.length === 0) continue;
    if (!titles.every((t) => textByTitle.has(t))) continue; // no dangling gold
    for (const t of titles) if (!idByTitle.has(t)) idByTitle.set(t, mintId(idByTitle.size + 1));
    cases.push({
      id: q._id,
      stratum: q.type === 'compositional' ? 'multi_hop' : 'local_fact',
      question: q.question,
      gold_chunk_ids: titles.map((t) => idByTitle.get(t)!),
    });
  }

  const documents: SliceDoc[] = [...idByTitle.entries()].map(([title, id]) => ({
    id,
    text: `${title}\n${textByTitle.get(title)!}`,
  }));

  return {
    corpus: { documents },
    dataset: { k: 5, corpus: '2wiki-slice-corpus.json', matchOn: 'document_id', cases },
  };
}
