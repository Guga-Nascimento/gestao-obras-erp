#!/usr/bin/env bash
# Restaura um backup em um banco NOVO, separado do banco em uso.
#
#   scripts/restaurar.sh --env-file /caminho/.env.producao \
#     --arquivo backups/gestao_obras-AAAAMMDDTHHMMSSZ.dump \
#     --destino gestao_obras_restaurado \
#     --confirmo gestao_obras_restaurado
#
# Travas contra restaurar no lugar errado:
#   - o destino precisa ser informado e repetido em --confirmo;
#   - o destino não pode ser o banco em uso (DB_NAME do .env) nem bancos do sistema;
#   - o destino não pode existir: a restauração sempre cria um banco novo e nunca
#     sobrescreve dados. Trocar o banco em uso é um passo separado e manual;
#   - o resumo SHA-256 do arquivo precisa conferir;
#   - o projeto Compose precisa ser o de produção, nunca o de desenvolvimento.
set -euo pipefail

COMPOSE_ARQ="compose.producao.yaml"
ENV_ARQ=""
ARQUIVO=""
DESTINO=""
CONFIRMO=""

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_ARQ="$2"; shift 2 ;;
    --compose) COMPOSE_ARQ="$2"; shift 2 ;;
    --arquivo) ARQUIVO="$2"; shift 2 ;;
    --destino) DESTINO="$2"; shift 2 ;;
    --confirmo) CONFIRMO="$2"; shift 2 ;;
    *) echo "Opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

falha() { echo "RECUSADO: $1" >&2; exit 3; }

[ -n "$ENV_ARQ" ] && [ -f "$ENV_ARQ" ] || { echo "Informe --env-file existente." >&2; exit 2; }
[ -n "$ARQUIVO" ] && [ -f "$ARQUIVO" ] || { echo "Informe --arquivo existente." >&2; exit 2; }
[ -n "$DESTINO" ] || { echo "Informe --destino (nome do banco novo)." >&2; exit 2; }
case "$DESTINO" in *[!a-z0-9_]*) falha "nome de banco inválido: $DESTINO" ;; esac
[ "$CONFIRMO" = "$DESTINO" ] || falha "repita o nome do banco de destino em --confirmo."

EM_USO="$(grep -E '^DB_NAME=' "$ENV_ARQ" | tail -1 | cut -d= -f2- || true)"
EM_USO="${EM_USO:-gestao_obras}"
case "$DESTINO" in
  "$EM_USO") falha "o destino é o banco em uso ($EM_USO). Restaure em um banco novo." ;;
  postgres|template0|template1) falha "o destino é um banco do sistema." ;;
esac

compose() { docker compose -f "$COMPOSE_ARQ" --env-file "$ENV_ARQ" "$@"; }
PROJETO="$(compose config --format json | sed -n 's/^ *"name": *"\([^"]*\)".*/\1/p' | head -1)"
[ "$PROJETO" = "gestao-obras-producao" ] || falha "projeto Compose inesperado: '$PROJETO'."

# Integridade: o resumo do PRÓPRIO arquivo informado precisa ser igual ao registrado ao lado
# dele. (Não se usa "sha256sum --check", que confere o arquivo citado dentro do .sha256.)
[ -f "$ARQUIVO.sha256" ] || falha "falta o arquivo $ARQUIVO.sha256 ao lado do backup."
ESPERADO="$(cut -d' ' -f1 "$ARQUIVO.sha256" | tr -d '\r')"
CALCULADO="$(sha256sum "$ARQUIVO" | cut -d' ' -f1)"
case "$ESPERADO" in *[!0-9a-f]*|"") falha "o arquivo $ARQUIVO.sha256 não tem um resumo SHA-256 válido." ;; esac
[ "${#ESPERADO}" -eq 64 ] && [ "$CALCULADO" = "$ESPERADO" ] || falha "o resumo SHA-256 do arquivo não confere."

EXISTE="$(compose exec -T banco psql -U postgres -d postgres -Atc "select 1 from pg_database where datname = '$DESTINO'")"
[ -z "$EXISTE" ] || falha "o banco '$DESTINO' já existe. A restauração só cria bancos novos."

# Os papéis precisam existir no servidor (criados pelo initdb de produção).
PAPEIS="$(compose exec -T banco psql -U postgres -d postgres -Atc "select count(*) from pg_roles where rolname in ('gestao_migrator','gestao_app')")"
[ "$PAPEIS" = "2" ] || falha "os papéis gestao_migrator e gestao_app não existem neste servidor."

echo "Criando o banco $DESTINO..."
compose exec -T banco psql -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
CREATE DATABASE "$DESTINO" OWNER gestao_migrator;
REVOKE ALL ON DATABASE "$DESTINO" FROM PUBLIC;
GRANT CONNECT ON DATABASE "$DESTINO" TO gestao_app;
SQL

echo "Restaurando $ARQUIVO em $DESTINO..."
# Mantém donos e privilégios do backup (tabelas de gestao_migrator, acesso de gestao_app).
compose exec -T banco pg_restore -U postgres -d "$DESTINO" --exit-on-error --single-transaction < "$ARQUIVO"

echo "Restauração concluída em $DESTINO. O banco em uso ($EM_USO) não foi alterado."
