#!/usr/bin/env bash
# check-publish-hygiene.sh — nenhum arquivo VERSIONADO carrega endereco de host nosso nem caminho de
# workstation (theo-rag#182).
#
# POR QUE. Este repo ja tem LICENSE, NOTICE, SECURITY.md e CODE_OF_CONDUCT: esta sendo preparado para
# publicacao. E historico publicado e publico RETROATIVAMENTE — diferente de quase toda divida
# tecnica, esta nao se desfaz. O gate roda sobre `git ls-files` (o que sera publicado), nao sobre o
# diretorio de trabalho, que contem coisas ignoradas de proposito.
#
# ## O que ele NAO acusa, e por que isso e o desenho e nao uma brecha
#
# A primeira versao deste script acusou 20 arquivos, quase todos FIXTURES LEGITIMAS: `169.254.169.254`
# nos testes de SSRF (justamente o endereco de metadata que o guard existe para bloquear),
# `93.184.216.34` (example.com) nos testes de DNS, `/home/dev/theo-rag` num teste de caminho sintetico.
# Um gate que reprova o teste de seguranca por conter o endereco que ele testa e desligado na primeira
# semana — e leva junto a protecao que deveria dar.
#
# Entao o criterio e estreito de proposito:
#   - IP: apenas GLOBALMENTE ROTEAVEL. Todo endereco privado/reservado/link-local/CGNAT/multicast/
#     documentacao e, por construcao, constante de teste — nao pode ser um host nosso.
#   - Caminho: apenas home de usuario REAL. `/home/{runner,node,dev,...}` sao CI ou sinteticos.
#
# Falso negativo aceito e DECLARADO: um host nosso hospedado num IP de faixa de documentacao passaria.
# Nao existe, e a alternativa (acusar tudo) ja provou custar mais do que protege.
set -uo pipefail

# Homes sinteticos/CI — nunca sao a workstation de alguem.
SYNTHETIC_HOME='/(home|Users)/(runner|node|dev|user|ubuntu|app|vscode|test)/'
# example.com: o IP canonico de documentacao usado nos testes de DNS.
DOC_IP='93\.184\.216\.34'
# Faixas que NAO sao globalmente roteaveis (privadas, reservadas, link-local, CGNAT, multicast,
# documentacao) mais os resolvers publicos usados como constante em teste.
NON_ROUTABLE='(^|[^0-9.])(10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|0\.|22[4-9]\.|23[0-9]\.|24[0-9]\.|25[0-5]\.|198\.1[89]\.|1\.1\.1\.1|8\.8\.8\.8|255\.255)'

bad=0
report() {
  if [ "${bad}" -eq 0 ]; then
    echo "publish-hygiene: arquivos VERSIONADOS com endereco de host ou caminho de workstation:" >&2
  fi
  bad=1
  printf '  %s: %s\n' "$1" "$2" >&2
}

while IFS= read -r -d '' file; do
  while IFS= read -r line; do
    printf '%s' "${line}" | grep -qE "${NON_ROUTABLE}" && continue
    printf '%s' "${line}" | grep -qE "${DOC_IP}" && continue
    report "${file}" "${line}"
  done < <(grep -nEI '([0-9]{1,3}\.){3}[0-9]{1,3}' "${file}" 2>/dev/null || true)

  while IFS= read -r line; do
    printf '%s' "${line}" | grep -qE "${SYNTHETIC_HOME}" && continue
    report "${file}" "${line}"
  done < <(grep -nEI '/(home|Users)/[a-z][a-z0-9_-]*/' "${file}" 2>/dev/null || true)
done < <(git ls-files -z)

if [ "${bad}" -ne 0 ]; then
  cat >&2 <<'MSG'

Corrija antes de publicar: mova a operacao para fora do repo (runbook, Passo 7), troque o caminho
absoluto por `~` ou `<workspace>`, ou pare de versionar o artefato.
MSG
  exit 1
fi
echo "publish-hygiene: nenhum arquivo versionado carrega endereco de host nosso ou caminho de workstation."
