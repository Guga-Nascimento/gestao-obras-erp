#!/usr/bin/env bash
# Backup do banco de produção do Gestão de Obras (formato custom do pg_dump, compactado).
#
#   scripts/backup.sh --env-file /caminho/.env.producao [--banco gestao_obras] [--destino backups]
#
# Só leitura no banco. Gera <destino>/<banco>-<AAAAMMDDTHHMMSSZ>.dump e o .sha256 ao lado,
# com permissão 600. Os papéis do PostgreSQL (gestao_migrator, gestao_app) não entram no
# arquivo: eles são criados pelo docker/producao/initdb na criação do volume.
set -euo pipefail

COMPOSE_ARQ="compose.producao.yaml"
ENV_ARQ=""
BANCO=""
DESTINO="backups"

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_ARQ="$2"; shift 2 ;;
    --compose) COMPOSE_ARQ="$2"; shift 2 ;;
    --banco) BANCO="$2"; shift 2 ;;
    --destino) DESTINO="$2"; shift 2 ;;
    *) echo "Opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

[ -n "$ENV_ARQ" ] || { echo "Informe --env-file com a configuração de produção." >&2; exit 2; }
[ -f "$ENV_ARQ" ] || { echo "Arquivo não encontrado: $ENV_ARQ" >&2; exit 2; }
if [ -z "$BANCO" ]; then
  BANCO="$(grep -E '^DB_NAME=' "$ENV_ARQ" | tail -1 | cut -d= -f2- || true)"
  BANCO="${BANCO:-gestao_obras}"
fi
case "$BANCO" in *[!a-z0-9_]*|"") echo "Nome de banco inválido: $BANCO" >&2; exit 2 ;; esac

compose() { docker compose -f "$COMPOSE_ARQ" --env-file "$ENV_ARQ" "$@"; }

# Trava: o projeto precisa ser o de produção (nunca o de desenvolvimento) e o banco precisa existir.
PROJETO="$(compose config --format json | sed -n 's/^ *"name": *"\([^"]*\)".*/\1/p' | head -1)"
[ "$PROJETO" = "gestao-obras-producao" ] || { echo "Projeto Compose inesperado: '$PROJETO'. Use o compose.producao.yaml." >&2; exit 3; }
EXISTE="$(compose exec -T banco psql -U postgres -d postgres -Atc "select 1 from pg_database where datname = '$BANCO'")"
[ "$EXISTE" = "1" ] || { echo "O banco '$BANCO' não existe neste servidor." >&2; exit 3; }

mkdir -p "$DESTINO"
chmod 700 "$DESTINO"
CARIMBO="$(date -u +%Y%m%dT%H%M%SZ)"
ARQUIVO="$DESTINO/$BANCO-$CARIMBO.dump"
umask 077

compose exec -T banco pg_dump -U postgres -d "$BANCO" --format=custom --compress=6 > "$ARQUIVO"
# Confere que o arquivo é legível pelo pg_restore antes de declarar sucesso.
compose exec -T banco pg_restore --list < "$ARQUIVO" > /dev/null
( cd "$DESTINO" && sha256sum "$(basename "$ARQUIVO")" > "$(basename "$ARQUIVO").sha256" )
chmod 600 "$ARQUIVO" "$ARQUIVO.sha256"

echo "Backup concluído: $ARQUIVO ($(wc -c < "$ARQUIVO") bytes)"
echo "Resumo SHA-256: $(cut -d' ' -f1 "$ARQUIVO.sha256")"
