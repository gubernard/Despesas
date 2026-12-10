#!/bin/bash
# Publica no GitHub uma cópia CRIPTOGRAFADA do arquivo de controle das despesas
# (junto com o _faturas_cartoes.json da mesma pasta, se existir: gastos lançados
# a partir das faturas dos cartões).
# Roda no Mac (o instalar.sh o agenda no launchd). Só faz commit quando o
# arquivo do iCloud mudou. A senha fica nas Chaves do macOS (Keychain).
set -euo pipefail

ORIGEM="${DESPESAS_ORIGEM:-$HOME/Library/Mobile Documents/com~apple~CloudDocs/Gestão de Despesas/Comprovantes/_controle_comprovantes.json}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DESTINO="$REPO/data/despesas.enc"
CARIMBO="$REPO/data/atualizado.txt"
HASH_ANTERIOR="$HOME/Library/Caches/despesas-dashboard.sha256"
SERVICO_CHAVE="despesas-dashboard"
ITERACOES=200000   # igual a ITERACOES em cripto.js
TRAVA="${TMPDIR:-/tmp}/despesas-sync.lock"
FATURAS="$(dirname "$ORIGEM")/_faturas_cartoes.json"
JUNTO=""
JXA_ARQ=""

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
# Em segundo plano (launchd) não há quem digite: falha em vez de esperar uma senha.
# No Terminal, deixa o git pedir usuário + token (o macOS guarda nas Chaves).
[ -t 0 ] || export GIT_TERMINAL_PROMPT=0
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

# Evita duas execuções ao mesmo tempo (o launchd pode disparar várias vezes seguidas)
if ! mkdir "$TRAVA" 2>/dev/null; then
  if [ -n "$(find "$TRAVA" -maxdepth 0 -mmin +10 2>/dev/null)" ]; then rmdir "$TRAVA"; mkdir "$TRAVA"; else exit 0; fi
fi
trap 'rmdir "$TRAVA" 2>/dev/null || true; rm -f ${JUNTO:+"$JUNTO"} ${JXA_ARQ:+"$JXA_ARQ"}' EXIT

# Espera a tarefa terminar de gravar (ela grava .tmp e renomeia)
sleep "${DESPESAS_ESPERA:-5}"

# Se o iCloud tiver tirado o arquivo do disco ("Otimizar armazenamento"), baixa de novo
brctl download "$ORIGEM" >/dev/null 2>&1 || true
brctl download "$FATURAS" >/dev/null 2>&1 || true
for _ in 1 2 3 4 5 6; do [ -s "$ORIGEM" ] && break; sleep 5; done
if [ ! -s "$ORIGEM" ]; then
  log "ERRO: arquivo não encontrado ou sem permissão: $ORIGEM"
  log "      (se aparecer 'Operation not permitted', veja a seção Permissões no README)"
  exit 1
fi

# Valida e junta os dois arquivos num temporário (JavaScript do próprio macOS, sem instalar nada).
# Se o _faturas_cartoes.json estiver inválido, publica só o controle e avisa no log.
JUNTO=$(mktemp "${TMPDIR:-/tmp}/despesas-junto.XXXXXX")
JXA_ARQ=$(mktemp "${TMPDIR:-/tmp}/despesas-juntar.XXXXXX")
cat > "$JXA_ARQ" <<'JXA'
function ler(caminho) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(caminho, $.NSUTF8StringEncoding, null);
  return s.isNil() ? null : s.js;
}
function run(argv) {
  const d = JSON.parse(ler(argv[0]));
  if (!Array.isArray(d.comprovantes)) throw new Error("sem comprovantes");
  let aviso = "";
  const txtF = ler(argv[1]);
  if (txtF !== null) {
    try {
      const f = JSON.parse(txtF);
      if (!Array.isArray(f.comprovantes)) throw new Error("sem comprovantes");
      d.comprovantes = d.comprovantes.concat(f.comprovantes);
    } catch (e) {
      aviso = "AVISO: _faturas_cartoes.json inválido (" + e.message + "); publicado só o controle.";
    }
  }
  $.NSString.alloc.initWithUTF8String(JSON.stringify(d, null, 2))
    .writeToFileAtomicallyEncodingError(argv[2], true, $.NSUTF8StringEncoding, null);
  return aviso;
}
JXA
if ! RESULTADO=$(osascript -l JavaScript "$JXA_ARQ" "$ORIGEM" "$FATURAS" "$JUNTO" 2>&1); then
  log "AVISO: o JSON está inválido ou incompleto agora; tento de novo na próxima vez."
  exit 0
fi
[ -n "$RESULTADO" ] && log "$RESULTADO"
[ -s "$JUNTO" ] || { log "ERRO: não foi possível juntar os arquivos."; exit 1; }

HASH=$({ cat "$ORIGEM"; cat "$FATURAS" 2>/dev/null || true; } | shasum -a 256 | cut -d' ' -f1)
if [ -f "$HASH_ANTERIOR" ] && [ "$HASH" = "$(cat "$HASH_ANTERIOR")" ] && [ -f "$DESTINO" ] && [ "${1:-}" != "--forcar" ]; then
  exit 0   # nada mudou
fi

# OpenSSL com suporte a -pbkdf2 (o do macOS costuma ter; senão usa o do Homebrew)
OPENSSL=""
for o in /opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl /usr/bin/openssl; do
  if [ -x "$o" ] && echo teste | "$o" enc -aes-256-cbc -pbkdf2 -iter 1000 -md sha256 -salt -pass pass:x >/dev/null 2>&1; then
    OPENSSL="$o"; break
  fi
done
if [ -z "$OPENSSL" ]; then
  log "ERRO: nenhum openssl com -pbkdf2. Instale com: brew install openssl@3"
  exit 1
fi

if ! SENHA=$(security find-generic-password -s "$SERVICO_CHAVE" -a despesas -w 2>/dev/null); then
  log "ERRO: senha não encontrada nas Chaves. Rode sync/instalar.sh de novo."
  exit 1
fi
export DESPESAS_SENHA="$SENHA"

mkdir -p "$REPO/data"
TMP="$DESTINO.tmp"
"$OPENSSL" enc -aes-256-cbc -pbkdf2 -iter "$ITERACOES" -md sha256 -salt \
  -in "$JUNTO" -out "$TMP" -pass env:DESPESAS_SENHA

# Confere que a cópia criptografada abre de novo igual ao original
if ! "$OPENSSL" enc -d -aes-256-cbc -pbkdf2 -iter "$ITERACOES" -md sha256 \
     -in "$TMP" -pass env:DESPESAS_SENHA | cmp -s - "$JUNTO"; then
  rm -f "$TMP"
  log "ERRO: a verificação da criptografia falhou; nada foi publicado."
  exit 1
fi
unset DESPESAS_SENHA
mv "$TMP" "$DESTINO"
TZ=America/Mexico_City date '+%d/%m/%Y %H:%M' > "$CARIMBO"

cd "$REPO"
RAMO=$(git rev-parse --abbrev-ref HEAD)
git pull --rebase --autostash --quiet origin "$RAMO" || log "AVISO: git pull falhou; tento publicar assim mesmo."
git add data/despesas.enc data/atualizado.txt
if git diff --cached --quiet; then
  echo "$HASH" > "$HASH_ANTERIOR"
  exit 0
fi
git commit --quiet -m "Atualiza dados das despesas ($(cat "$CARIMBO"))"
for tentativa in 1 2 3 4; do
  if git push --quiet origin "$RAMO"; then
    echo "$HASH" > "$HASH_ANTERIOR"
    log "Publicado ($(cat "$CARIMBO"))."
    exit 0
  fi
  sleep $((tentativa * 10))
  git pull --rebase --quiet origin "$RAMO" || true
done
log "ERRO: git push falhou (credencial do GitHub? rode no Terminal: cd ~/Despesas && bash sync/sincronizar.sh --forcar e informe usuário + token; ver README). Tento de novo na próxima vez."
exit 1
