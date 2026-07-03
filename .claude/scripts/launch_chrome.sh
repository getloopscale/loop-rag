#!/usr/bin/env bash
# launch_chrome.sh — abre o Chrome REAL com remote debugging para o chrome-devtools-mcp
# (--autoConnect) se conectar. Idempotente.
#
# CHROME 136+ (incl. 149): o Chrome DESABILITA remote debugging quando se usa o PERFIL PADRAO
# (default --user-data-dir) — mudanca de seguranca. Por isso usamos um PERFIL DEDICADO em
# $QA_PROFILE, semeado UMA vez com os arquivos de login do perfil default (Cookies/Login Data/
# Local State) para herdar a sessao (incl. Gmail). Esse perfil persiste entre runs.
# Gotcha: cookies de sessao de curta duracao (ex: Gmail) podem nao atravessar o perfil — se o
# Gmail pedir senha, faca login UMA vez no perfil dedicado e ele persiste.
set -euo pipefail

PORT="${1:-9222}"
QA_PROFILE="${LOOPSCALE_QA_CHROME_PROFILE:-$HOME/.config/google-chrome-qa-debug}"

# ja ativo?
if curl -s --max-time 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
  echo "Chrome ja esta com remote debugging na porta ${PORT}."
  curl -s "http://127.0.0.1:${PORT}/json/version" | head -c 200; echo
  exit 0
fi

BIN="$(command -v google-chrome || command -v google-chrome-stable || true)"
[ -z "$BIN" ] && { echo "ERRO: google-chrome nao encontrado no PATH." >&2; exit 1; }

# Semear o perfil dedicado UMA vez a partir do perfil default (herda login/Gmail).
if [ ! -d "$QA_PROFILE" ]; then
  SRC="$HOME/.config/google-chrome"
  echo "Semeando perfil dedicado de debug em $QA_PROFILE (arquivos de login do default)..."
  mkdir -p "$QA_PROFILE/Default/Network"
  cp -f "$SRC/Local State"             "$QA_PROFILE/Local State"             2>/dev/null || true
  cp -f "$SRC/Default/Preferences"     "$QA_PROFILE/Default/Preferences"     2>/dev/null || true
  cp -f "$SRC/Default/Cookies"         "$QA_PROFILE/Default/Cookies"         2>/dev/null || true
  cp -f "$SRC/Default/Network/Cookies" "$QA_PROFILE/Default/Network/Cookies" 2>/dev/null || true
  cp -f "$SRC/Default/Login Data"      "$QA_PROFILE/Default/Login Data"      2>/dev/null || true
fi
rm -f "$QA_PROFILE/Singleton"* "$QA_PROFILE/DevToolsActivePort" 2>/dev/null || true

echo "Abrindo Chrome (perfil dedicado $QA_PROFILE) com --remote-debugging-port=${PORT}..."
nohup "$BIN" --remote-debugging-port="${PORT}" --user-data-dir="$QA_PROFILE" \
  --remote-allow-origins=* \
  --no-first-run --no-default-browser-check --restore-last-session >/dev/null 2>&1 &
disown || true

for i in $(seq 1 40); do
  sleep 0.5
  if curl -s --max-time 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
    echo "OK: remote debugging ativo na porta ${PORT} (perfil $QA_PROFILE)."
    exit 0
  fi
done
echo "ERRO: nao consegui confirmar o debugger na porta ${PORT}." >&2
exit 1
