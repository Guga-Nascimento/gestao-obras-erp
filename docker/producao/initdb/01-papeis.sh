#!/bin/sh
# Produção: executado uma única vez, na criação do volume do banco. Cria os dois papéis:
#   gestao_migrator: dono do banco e das tabelas; usado só pelo serviço de migração.
#   gestao_app:      usado pela API; sem superusuário, sem BYPASSRLS, sem posse de tabelas.
# Diferente do ambiente de desenvolvimento, não cria banco de testes.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_pw="$DB_MIGRATOR_PASSWORD" -v app_pw="$DB_APP_PASSWORD" -v banco="$POSTGRES_DB" <<'SQL'
CREATE ROLE gestao_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'migrator_pw';
CREATE ROLE gestao_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'app_pw';
ALTER DATABASE :"banco" OWNER TO gestao_migrator;
REVOKE ALL ON DATABASE :"banco" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"banco" TO gestao_app;
SQL

# O esquema public passa a pertencer a quem migra; ninguém mais cria objetos nele.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
ALTER SCHEMA public OWNER TO gestao_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
