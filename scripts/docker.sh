#!/usr/bin/env bash
# Controlador do ambiente Docker: PostgreSQL + Redis + 2x auth + 2x chat + front-end + Nginx.
# Uso: scripts/docker.sh {build|start|stop|restart|status|logs [servico]|reset-db|kill-replica <nome>|start-replica <nome>}
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
COMPOSE=(docker compose --project-name distributed-chat)
PORT="${PORT:-8080}"

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

need_docker() {
  command -v docker >/dev/null || die "Docker não encontrado. Instale o Docker Desktop/Engine e habilite o suporte ao Compose v2."
  docker info >/dev/null 2>&1 || die "O daemon do Docker não responde. Abra o Docker Desktop ou inicie o serviço."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 não encontrado."
}

ensure_env() {
  [ -f .env ] || die ".env não encontrado. Rode: bash scripts/setup-wsl.sh --docker"
  grep -q '^JWT_SECRET=' .env || die "JWT_SECRET ausente no .env"
  grep -qv '^JWT_SECRET=troque-este-segredo-em-producao$' .env || die "JWT_SECRET ainda usa o valor de exemplo"
}

wait_http() {
  for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

cmd_build() {
  need_docker; ensure_env
  say "Construindo imagens..."
  "${COMPOSE[@]}" build
}

cmd_start() {
  need_docker; ensure_env
  say "Subindo PostgreSQL, Redis, 2x auth, 2x chat, front-end e Nginx..."
  "${COMPOSE[@]}" up -d --build
  say "Aguardando Nginx em :${PORT}..."
  wait_http || { "${COMPOSE[@]}" ps; die "Nginx não ficou disponível em http://localhost:${PORT}"; }
  say "Tudo no ar: http://localhost:${PORT}"
}

cmd_stop() {
  need_docker
  say "Parando o ambiente Docker (volumes preservados)..."
  "${COMPOSE[@]}" stop
}

cmd_restart() {
  cmd_stop
  cmd_start
}

cmd_status() {
  need_docker
  "${COMPOSE[@]}" ps
}

cmd_logs() {
  need_docker
  if [ -n "${1:-}" ]; then
    "${COMPOSE[@]}" logs -f --tail=100 "$1"
  else
    "${COMPOSE[@]}" logs -f --tail=100
  fi
}

cmd_reset_db() {
  need_docker
  say "ATENÇÃO: isso remove todos os dados PostgreSQL."
  say "Parando serviços de aplicação..."
  "${COMPOSE[@]}" stop nginx frontend auth-service-1 auth-service-2 chat-service-1 chat-service-2 >/dev/null || true
  say "Removendo apenas o volume do PostgreSQL..."
  "${COMPOSE[@]}" down --remove-orphans
  docker volume rm distributed-chat_postgres_data >/dev/null 2>&1 || true
  say "Banco zerado. Próximo 'start' recriará auth/chat e reaplicará as migrations."
}

normalize_replica() {
  case "$1" in
    auth-1) echo auth-service-1 ;;
    auth-2) echo auth-service-2 ;;
    chat-1) echo chat-service-1 ;;
    chat-2) echo chat-service-2 ;;
    auth-service-1|auth-service-2|chat-service-1|chat-service-2) echo "$1" ;;
    *) die "réplica desconhecida: $1 (use auth-1, auth-2, chat-1 ou chat-2)" ;;
  esac
}

cmd_kill_replica() {
  need_docker
  local svc; svc="$(normalize_replica "${1:?informe a réplica}")"
  say "Parando $svc para simular falha..."
  "${COMPOSE[@]}" stop "$svc" >/dev/null
  say "$svc fora do ar. O Nginx deve continuar atendendo pelas outras réplicas."
}

cmd_start_replica() {
  need_docker
  local svc; svc="$(normalize_replica "${1:?informe a réplica}")"
  say "Restaurando $svc..."
  "${COMPOSE[@]}" start "$svc" >/dev/null
  for _ in $(seq 1 60); do
    status="$(${COMPOSE[@]} ps --format json "$svc" 2>/dev/null || true)"
    echo "$status" | grep -q '"healthy"' && { say "$svc healthy novamente"; return; }
    sleep 1
  done
  "${COMPOSE[@]}" ps "$svc"
  die "$svc não ficou healthy a tempo"
}

cmd_config() {
  need_docker; ensure_env
  "${COMPOSE[@]}" config >/dev/null
  say "docker compose config: OK"
}

case "${1:-}" in
  build)          cmd_build ;;
  start|up)       cmd_start ;;
  stop|down)      cmd_stop ;;
  restart)        cmd_restart ;;
  status|ps)      cmd_status ;;
  logs)           cmd_logs "${2:-}" ;;
  reset-db)       cmd_reset_db ;;
  kill-replica)   cmd_kill_replica "${2:-}" ;;
  start-replica)  cmd_start_replica "${2:-}" ;;
  config)         cmd_config ;;
  *)
    sed -n '2,4p' "$0"
    exit 1
    ;;
esac
