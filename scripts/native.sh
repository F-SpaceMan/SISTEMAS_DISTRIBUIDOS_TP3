#!/usr/bin/env bash
# Controlador do ambiente NATIVO (sem Docker): PostgreSQL + Redis + 2x auth + 2x chat + Nginx (8080).
# Uso: scripts/native.sh {start|stop|status|restart|logs [nome]|reset-db|kill-replica <nome>|start-replica <nome>}
#   nomes das réplicas: auth-1 auth-2 chat-1 chat-2
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="$ROOT/.run"
PORT="${PORT:-8080}"
PGUSER_APP="${POSTGRES_USER:-chat}"
PGPASS_APP="${POSTGRES_PASSWORD:-chat}"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
as_postgres() { if [ "$(id -u)" -eq 0 ]; then runuser -u postgres -- "$@"; else sudo -u postgres "$@"; fi; }

declare -A SVC_DIR=( [auth-1]=auth-service [auth-2]=auth-service [chat-1]=chat-service [chat-2]=chat-service )
declare -A SVC_PORT=( [auth-1]=3001 [auth-2]=3002 [chat-1]=3011 [chat-2]=3012 )
REPLICAS=(auth-1 auth-2 chat-1 chat-2)

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

load_env() {
  [ -f "$ROOT/.env" ] || die ".env não encontrado. Rode antes:  bash scripts/setup-wsl.sh"
  set -a; . "$ROOT/.env"; set +a
  [ -n "${JWT_SECRET:-}" ] || die "JWT_SECRET vazio no .env"
}

ensure_pg() {
  if pg_isready -q -h 127.0.0.1 -p 5432; then return; fi
  say "Iniciando PostgreSQL..."
  $SUDO service postgresql start >/dev/null 2>&1 || $SUDO pg_ctlcluster "$(ls /etc/postgresql | tail -1)" main start 2>/dev/null
  for _ in $(seq 1 30); do pg_isready -q -h 127.0.0.1 -p 5432 && return; sleep 1; done
  die "PostgreSQL não subiu (veja: sudo service postgresql status)"
}

ensure_redis() {
  if redis-cli -h 127.0.0.1 ping 2>/dev/null | grep -q PONG; then return; fi
  say "Iniciando Redis..."
  $SUDO service redis-server start >/dev/null 2>&1 || (redis-server --daemonize yes >/dev/null 2>&1)
  for _ in $(seq 1 15); do redis-cli -h 127.0.0.1 ping 2>/dev/null | grep -q PONG && return; sleep 1; done
  die "Redis não subiu"
}

pid_of() { cat "$RUN/pids/$1.pid" 2>/dev/null; }
alive()  { local p; p="$(pid_of "$1")"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }

start_replica() {
  local name="$1" dir="${SVC_DIR[$1]}" port="${SVC_PORT[$1]}" db
  [ -n "$dir" ] || die "réplica desconhecida: $name"
  if alive "$name"; then
    # pode estar encerrando (ex.: SIGTERM recente): se não responder ao /health, espera sair e sobe de novo
    if curl -sf "http://127.0.0.1:$port/health" >/dev/null 2>&1; then say "$name já está no ar (pid $(pid_of "$name"))"; return; fi
    for _ in $(seq 1 20); do alive "$name" || break; sleep 0.5; done
    alive "$name" && kill -KILL "$(pid_of "$name")" 2>/dev/null
  fi
  db="${dir%-service}"                                  # auth | chat
  mkdir -p "$RUN/pids" "$RUN/logs"
  (
    cd "$ROOT/$dir" || exit 1
    NODE_ENV=production PORT="$port" INSTANCE_ID="$name" \
    DATABASE_URL="postgres://$PGUSER_APP:$PGPASS_APP@127.0.0.1:5432/$db" \
    REDIS_URL="redis://127.0.0.1:6379" \
    AVATAR_DIR="$ROOT/auth-service/data/avatars" \
    JWT_SECRET="$JWT_SECRET" JWT_ISSUER="${JWT_ISSUER:-auth-service}" \
    JWT_EXPIRES_IN_SECONDS="${JWT_EXPIRES_IN_SECONDS:-3600}" CORS_ORIGIN="${CORS_ORIGIN:-*}" \
    nohup node src/server.js >>"$RUN/logs/$name.log" 2>&1 &
    echo $! >"$RUN/pids/$name.pid"
  )
}

wait_replica() {
  local name="$1" port="${SVC_PORT[$1]}"
  for _ in $(seq 1 60); do
    curl -sf "http://127.0.0.1:$port/health/ready" >/dev/null 2>&1 && return 0
    alive "$name" || { warn "$name morreu ao iniciar. Últimas linhas do log:"; tail -n 15 "$RUN/logs/$name.log" >&2; return 1; }
    sleep 1
  done
  warn "$name não ficou pronto a tempo"; tail -n 15 "$RUN/logs/$name.log" >&2; return 1
}

render_nginx() {
  mkdir -p "$RUN/nginx/tmp"
  sed -e "s|@RUN@|$RUN|g" -e "s|@ROOT@|$ROOT|g" -e "s|@PORT@|$PORT|g" \
      "$ROOT/infrastructure/nginx/nginx.native.conf" >"$RUN/nginx/nginx.conf"
}

nginx_running() { [ -f "$RUN/nginx/nginx.pid" ] && kill -0 "$(cat "$RUN/nginx/nginx.pid")" 2>/dev/null; }

cmd_start() {
  load_env
  command -v node >/dev/null || die "Node.js não encontrado (rode scripts/setup-wsl.sh)"
  ensure_pg; ensure_redis
  say "Subindo réplicas (2x auth-service, 2x chat-service)..."
  for r in "${REPLICAS[@]}"; do start_replica "$r"; done
  local ok=1
  for r in "${REPLICAS[@]}"; do wait_replica "$r" && echo "   $r pronto (porta ${SVC_PORT[$r]})" || ok=0; done
  [ "$ok" = 1 ] || die "alguma réplica falhou — veja .run/logs/"
  if nginx_running; then
    render_nginx; nginx -p "$RUN/nginx" -c "$RUN/nginx/nginx.conf" -e "$RUN/nginx/error.log" -s reload
  else
    say "Subindo Nginx (load balancer) na porta $PORT..."
    render_nginx
    nginx -t -p "$RUN/nginx" -c "$RUN/nginx/nginx.conf" -e "$RUN/nginx/error.log" >/dev/null 2>"$RUN/nginx/test.log" || { cat "$RUN/nginx/test.log" >&2; die "configuração do Nginx inválida"; }
    nginx -p "$RUN/nginx" -c "$RUN/nginx/nginx.conf" -e "$RUN/nginx/error.log" || die "Nginx não subiu (porta $PORT ocupada?)"
  fi
  for _ in $(seq 1 15); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 1; done
  curl -sf "http://127.0.0.1:$PORT/health" >/dev/null || die "Nginx não responde em :$PORT"
  say "Tudo no ar!  Abra:  http://localhost:$PORT"
  echo "   Logs:    bash scripts/native.sh logs [auth-1|auth-2|chat-1|chat-2|nginx]"
  echo "   Parar:   bash scripts/native.sh stop"
}

cmd_stop() {
  if nginx_running; then
    say "Parando Nginx..."
    nginx -p "$RUN/nginx" -c "$RUN/nginx/nginx.conf" -e "$RUN/nginx/error.log" -s quit 2>/dev/null
  fi
  for r in "${REPLICAS[@]}"; do
    if alive "$r"; then
      say "Parando $r..."; kill -TERM "$(pid_of "$r")" 2>/dev/null
      for _ in $(seq 1 12); do alive "$r" || break; sleep 0.5; done
      alive "$r" && kill -KILL "$(pid_of "$r")" 2>/dev/null
    fi
    rm -f "$RUN/pids/$r.pid"
  done
  say "Serviços da aplicação parados (PostgreSQL e Redis continuam rodando)."
}

cmd_status() {
  for r in "${REPLICAS[@]}"; do
    if alive "$r" && curl -sf "http://127.0.0.1:${SVC_PORT[$r]}/health" >/dev/null; then printf '  %-7s  UP    porta %s  pid %s\n' "$r" "${SVC_PORT[$r]}" "$(pid_of "$r")"
    else printf '  %-7s  DOWN\n' "$r"; fi
  done
  nginx_running && printf '  nginx    UP    porta %s\n' "$PORT" || echo "  nginx    DOWN"
  pg_isready -q -h 127.0.0.1 && echo "  postgres UP" || echo "  postgres DOWN"
  redis-cli ping 2>/dev/null | grep -q PONG && echo "  redis    UP" || echo "  redis    DOWN"
}

cmd_logs() {
  local n="${1:-}"
  if [ "$n" = nginx ]; then tail -n 40 -f "$RUN/nginx/access.log"
  elif [ -n "$n" ]; then tail -n 40 -f "$RUN/logs/$n.log"
  else tail -n 20 -f "$RUN"/logs/*.log; fi
}

cmd_reset_db() {
  load_env; ensure_pg
  say "Recriando bancos 'auth' e 'chat' (TODOS os dados serão apagados)..."
  cmd_stop >/dev/null 2>&1
  for db in auth chat; do
    as_postgres psql -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS $db WITH (FORCE)" -c "CREATE DATABASE $db OWNER $PGUSER_APP" || die "falha ao recriar $db"
  done
  say "Bancos limpos. As migrações rodam sozinhas no próximo 'start'."
}

case "${1:-}" in
  start)         cmd_start ;;
  stop)          cmd_stop ;;
  restart)       cmd_stop; cmd_start ;;
  status)        cmd_status ;;
  logs)          cmd_logs "${2:-}" ;;
  reset-db)      cmd_reset_db ;;
  kill-replica)  [ -n "${2:-}" ] || die "informe a réplica"; alive "$2" && kill -KILL "$(pid_of "$2")"; rm -f "$RUN/pids/$2.pid"; say "$2 derrubada (SIGKILL, simula crash)" ;;
  start-replica) load_env; start_replica "${2:?informe a réplica}"; wait_replica "$2" && say "$2 de volta" ;;
  *) sed -n '2,3p' "$0"; exit 1 ;;
esac
