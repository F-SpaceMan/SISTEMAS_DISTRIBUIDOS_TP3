#!/bin/sh
# Executado uma única vez, na primeira inicialização do volume do PostgreSQL.
# Um servidor PostgreSQL centralizado, com um banco por serviço: cada serviço é dono
# do próprio schema (migrações em auth-service/migrations e chat-service/migrations).
set -e
for db in auth chat; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<-SQL
    SELECT 'CREATE DATABASE $db' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$db')\gexec
SQL
done
