#!/usr/bin/env bash
# Busca o nfcorpus (BEIR) sob demanda e converte para o nosso formato.
#
# POR QUE SOB DEMANDA, e nao versionado (ADR D2 do blueprint do M10): o dataset convertido
# tem 5,3 MB. Versiona-lo faria todo clone do repositorio pagar por um artefato que so o
# eval usa. O par pequeno (`fixtures/v1`, 48 KB) fica versionado e da o gate de PR; este
# da o sinal externo quando pedido. Mesmo formato, mesmo carregador, um so caminho de
# codigo -- entao o smoke exercita o que a execucao real exercita.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/fixtures/nfcorpus"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echo "baixando nfcorpus (BEIR)..."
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
# gold orfao: reportado, nunca descartado em silencio
orfaos = sum(1 for js in qrels.values() for k in list(js) if k not in corpus)
for js in qrels.values():
    for k in list(js):
        if k not in corpus: del js[k]
for name, obj in (('corpus.json',corpus),('queries.json',queries),('qrels.json',qrels)):
    (dst/name).write_text(json.dumps(obj, ensure_ascii=False)+"\n")
print(f"  corpus={len(corpus)} queries={len(queries)} gold={sum(len(v) for v in qrels.values())} orfaos_removidos={orfaos}")
PY
echo "pronto: $DIR"
echo "rode: LOOPKNOWLEDGE_EVAL_DATASET=nfcorpus pnpm --filter looprag eval:live"
