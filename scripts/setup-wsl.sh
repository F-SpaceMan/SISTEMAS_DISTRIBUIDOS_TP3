#!/usr/bin/env bash
# Configuração COMPLETA do ambiente para a demonstração (WSL2 / Ubuntu / Debian).
#   bash scripts/setup-wsl.sh            -> modo nativo: instala Node 20, PostgreSQL, Redis e Nginx, cria os bancos,
#                                           gera o .env e instala as dependências npm. Sem Docker.
#   bash scripts/setup-wsl.sh --docker   -> só verifica o Docker, gera o .env e instala as dependências dos testes.
# É idempotente: pode rodar várias vezes.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
MODE=native; [ "${1:-}" = "--docker" ] && MODE=docker
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
as_postgres() { if [ "$(id -u)" -eq 0 ]; then runuser -u postgres -- "$@"; else sudo -u postgres "$@"; fi; }
DB_USER="${POSTGRES_USER:-chat}"; DB_PASS="${POSTGRES_PASSWORD:-chat}"

say()  { printf '\n\033[1;36m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*"; }
die()  { printf '\033[1;31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

# ---------- 0. ambiente ----------
say "0/6  Verificando o ambiente"
if grep -qi microsoft /proc/version 2>/dev/null; then echo "   WSL detectado."; else warn "Não parece WSL (tudo bem, segue como Linux comum)."; fi
case "$ROOT" in /mnt/*) warn "O projeto está em $ROOT (disco do Windows). Funciona, mas é MUITO mais lento (npm, Postgres). Recomendado: cp -r para ~/ (ex.: ~/distributed-chat).";; esac
if grep -q $'\r' scripts/native.sh 2>/dev/null; then
  echo "   Convertendo finais de linha CRLF -> LF dos scripts..."
  sed -i 's/\r$//' scripts/*.sh load-test/*.sh infrastructure/postgres/*.sh
fi
chmod +x scripts/*.sh load-test/*.sh 2>/dev/null || true
command -v apt-get >/dev/null || die "Este script usa apt-get (Ubuntu/Debian)."

# ---------- 1. pacotes ----------
if [ "$MODE" = native ]; then
  say "1/6  Instalando pacotes (PostgreSQL, Redis, Nginx, curl)  — pode pedir a senha do sudo"
  $SUDO apt-get update -qq
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-contrib redis-server nginx curl ca-certificates gnupg >/dev/null
  # O Nginx do apt sobe sozinho na porta 80; não precisamos dele como serviço (usamos uma instância própria na 8080).
  $SUDO service nginx stop >/dev/null 2>&1 || true
else
  say "1/6  Verificando Docker"
  command -v docker >/dev/null || die "Docker não encontrado. Instale o Docker Desktop no Windows e ative 'Use the WSL 2 based engine' + Resource > WSL integration (sua distro)."
  docker info >/dev/null 2>&1 || die "Docker instalado, mas o daemon não responde. Abra o Docker Desktop e tente de novo."
  docker compose version >/dev/null 2>&1 || die "'docker compose' (v2) não encontrado."
  echo "   Docker OK: $(docker --version)"
  command -v curl >/dev/null || { $SUDO apt-get update -qq; $SUDO apt-get install -y -qq curl >/dev/null; }
fi

# ---------- 2. Node 20 ----------
say "2/6  Node.js >= 20"
need_node=1
if command -v node >/dev/null; then [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] && need_node=0; fi
if [ "$need_node" = 1 ]; then
  echo "   Instalando Node 20 (NodeSource)..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | $SUDO -E bash - >/dev/null
  $SUDO apt-get install -y -qq nodejs >/dev/null
fi
echo "   node $(node -v) / npm $(npm -v)"

# ---------- 3. bancos ----------
if [ "$MODE" = native ]; then
  say "3/6  PostgreSQL: usuário '$DB_USER' e bancos 'auth' e 'chat'"
  $SUDO service postgresql start >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do pg_isready -q -h 127.0.0.1 -p 5432 && break; sleep 1; done
  pg_isready -q -h 127.0.0.1 -p 5432 || die "PostgreSQL não subiu. Veja: sudo service postgresql status"
  as_postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';
  ELSE
    ALTER ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';
  END IF;
END \$\$;
SQL
  for db in auth chat; do
    as_postgres psql -v ON_ERROR_STOP=1 -q -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
      || as_postgres psql -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE $db OWNER $DB_USER"
    echo "   banco '$db' OK"
  done
  PGPASSWORD="$DB_PASS" psql -h 127.0.0.1 -U "$DB_USER" -d auth -tAc 'SELECT 1' >/dev/null \
    || die "Login com senha no PostgreSQL falhou (pg_hba.conf). Veja docs/ARQUITETURA.md > Solução de problemas."
  echo "   conexão TCP com senha OK (as tabelas são criadas pelas migrações no primeiro start)"

  say "4/6  Redis"
  $SUDO service redis-server start >/dev/null 2>&1 || redis-server --daemonize yes >/dev/null
  for _ in $(seq 1 15); do redis-cli ping 2>/dev/null | grep -q PONG && break; sleep 1; done
  redis-cli ping | grep -q PONG || die "Redis não respondeu"
  echo "   Redis OK (PONG)"
else
  say "3/6  Bancos"; echo "   (modo Docker: o container do PostgreSQL cria os bancos sozinho)"
  say "4/6  Redis"; echo "   (modo Docker: container próprio)"
fi

# ---------- 5. .env ----------
say "5/6  Arquivo .env"
if [ ! -f .env ]; then
  cp .env.example .env
  secret="$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$secret|" .env
  echo "   .env criado com JWT_SECRET aleatório."
else
  grep -q '^JWT_SECRET=troque' .env && { s="$(openssl rand -hex 32)"; sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$s|" .env; echo "   JWT_SECRET de exemplo substituído."; } || echo "   .env já existe (mantido)."
fi

# ---------- 6. npm ----------
mkdir -p auth-service/data/avatars
chmod 700 auth-service/data/avatars 2>/dev/null || true

say "6/6  Dependências npm (auth-service, chat-service, load-test, frontend)"
for d in auth-service chat-service; do echo "   $d"; (cd "$d" && npm ci --no-audit --no-fund --silent); done
echo "   load-test";  (cd load-test && npm install --no-audit --no-fund --silent)
echo "   frontend";   (cd frontend && npm install --no-audit --no-fund --silent)

say "Pronto!"
if [ "$MODE" = native ]; then
  cat <<MSG
   Próximos passos:
     bash scripts/native.sh start      # sobe tudo -> http://localhost:8080
     bash scripts/demo.sh              # roda a DEMONSTRAÇÃO completa (testes + carga + failover)
MSG
else
  cat <<MSG
   Próximos passos:
     docker compose up -d --build      # sobe tudo -> http://localhost:8080
     bash scripts/demo.sh --docker     # roda a DEMONSTRAÇÃO completa
MSG
fi
