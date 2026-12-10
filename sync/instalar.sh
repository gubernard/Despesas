#!/bin/bash
# Instala no Mac a sincronização automática iCloud → GitHub.
#  1. guarda a senha do dashboard nas Chaves do macOS;
#  2. cria um agente do launchd que roda sync/sincronizar.sh quando a pasta
#     Comprovantes muda e, por garantia, a cada 15 minutos;
#  3. faz a primeira publicação.
# Uso: bash sync/instalar.sh          (rode de novo para trocar a senha)
#      bash sync/instalar.sh --remover
set -euo pipefail

ROTULO="com.despesas.sincronizar"
PLIST="$HOME/Library/LaunchAgents/$ROTULO.plist"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$REPO/sync/sincronizar.sh"
PASTA="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Gestão de Despesas/Comprovantes"
LOG="$HOME/Library/Logs/despesas-sync.log"

if [ "${1:-}" = "--remover" ]; then
  launchctl bootout "gui/$(id -u)/$ROTULO" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Sincronização removida. (A senha continua nas Chaves: serviço 'despesas-dashboard'.)"
  exit 0
fi

[ -d "$PASTA" ] || { echo "Pasta não encontrada: $PASTA"; exit 1; }
git -C "$REPO" rev-parse --git-dir >/dev/null || { echo "Rode a partir do clone do repositório."; exit 1; }

if security find-generic-password -s despesas-dashboard -a despesas >/dev/null 2>&1; then
  read -r -p "Já existe uma senha guardada. Trocar? [s/N] " r
else
  r=s
fi
if [ "$r" = "s" ] || [ "$r" = "S" ]; then
  read -r -s -p "Senha do dashboard (a mesma que vocês vão digitar no iPhone): " s1; echo
  read -r -s -p "Repita a senha: " s2; echo
  [ "$s1" = "$s2" ] || { echo "As senhas não conferem."; exit 1; }
  [ ${#s1} -ge 10 ] || { echo "Use pelo menos 10 caracteres (o arquivo fica público, só a senha o protege)."; exit 1; }
  security add-generic-password -U -s despesas-dashboard -a despesas -w "$s1" -T /usr/bin/security
  rm -f "$HOME/Library/Caches/despesas-dashboard.sha256"   # força nova publicação com a senha nova
  echo "Senha guardada nas Chaves."
fi

chmod +x "$SCRIPT"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$ROTULO</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$SCRIPT</string></array>
  <key>WatchPaths</key>
  <array><string>$PASTA</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$ROTULO" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Agente instalado: $PLIST"

echo "Primeira publicação..."
if DESPESAS_ESPERA=0 bash "$SCRIPT" --forcar; then
  echo "Pronto. Acompanhe em: $LOG"
else
  echo "A primeira publicação falhou. Veja as mensagens acima e o README (Permissões)."
fi
