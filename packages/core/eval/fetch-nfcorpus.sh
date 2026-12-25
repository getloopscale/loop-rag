#!/usr/bin/env bash
# Fetches nfcorpus (BEIR) on demand and converts it to our format.
#
# WHY ON DEMAND, and not versioned (ADR D2 of the M10 blueprint): the converted dataset
# is 5.3 MB. Versioning it would make every clone of the repository pay for an artifact only
# the eval uses. The small pair (`fixtures/v1`, 48 KB) stays versioned and provides the PR gate; this
# one provides the external signal on request. Same format, same loader, a single code
# path, so the smoke exercises what the real run exercises.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/fixtures/nfcorpus"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "downloading nfcorpus (BEIR)..."
curl -fsSL -o "$TMP/nfcorpus.zip" "https://public.ukp.informatik.tu-darmstadt.de/thakur/BEIR/datasets/nfcorpus.zip"
unzip -qo "$TMP/nfcorpus.zip" -d "$TMP"
mkdir -p "$DIR"
python3 - "$TMP/nfcorpus" "$DIR" <<'PY'
import json, sys, csv, pathlib
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
qrels = {}
with (src/'qrels'/'test.tsv').open() as f:
    for row in csv.DictReader(f, delimiter='\t'):
        qrels.setdefault(row['query-id'], {})[row['corpus-id']] = int(row['score'])
corpus = {}
with (src/'corpus.jsonl').open() as f:
    for line in f:
        d = json.loads(line)
        corpus[d['_id']] = {"id": d['_id'], "title": d.get('title',''), "text": d.get('text','')[:1500]}
queries = []
with (src/'queries.jsonl').open() as f:
    for line in f:
        d = json.loads(line)
        if d['_id'] in qrels: queries.append({"id": d['_id'], "question": d['text']})
# orphan gold: reported, never dropped silently
orphans = sum(1 for js in qrels.values() for k in list(js) if k not in corpus)
for js in qrels.values():
    for k in list(js):
        if k not in corpus: del js[k]
for name, obj in (('corpus.json',corpus),('queries.json',queries),('qrels.json',qrels)):
    (dst/name).write_text(json.dumps(obj, ensure_ascii=False)+"\n")
print(f"  corpus={len(corpus)} queries={len(queries)} gold={sum(len(v) for v in qrels.values())} orphans_removed={orphans}")
PY
echo "done: $DIR"
echo "run: LOOPRAG_EVAL_DATASET=nfcorpus pnpm --filter looprag-core eval:live"
