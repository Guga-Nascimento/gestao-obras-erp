#!/bin/sh
# Executado uma única vez, na criação do volume. Cria os dois papéis do sistema:
#   gestao_migrator: dono do banco e das tabelas; usado só pelas migrações.
#   gestao_app:      usado pela API; sem superusuário, sem BYPASSRLS, sem posse de tabelas.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_pw="$DB_MIGRATOR_PASSWORD" -v app_pw="$DB_APP_PASSWORD" <<'SQL'
CREATE ROLE gestao_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'migrator_pw';
CREATE ROLE gestao_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'app_pw';

CREATE DATABASE gestao_obras_test;

ALTER DATABASE gestao_obras OWNER TO gestao_migrator;
ALTER DATABASE gestao_obras_test OWNER TO gestao_migrator;

REVOKE ALL ON DATABASE gestao_obras FROM PUBLIC;
REVOKE ALL ON DATABASE gestao_obras_test FROM PUBLIC;
GRANT CONNECT ON DATABASE gestao_obras TO gestao_app;
GRANT CONNECT ON DATABASE gestao_obras_test TO gestao_app;
SQL
