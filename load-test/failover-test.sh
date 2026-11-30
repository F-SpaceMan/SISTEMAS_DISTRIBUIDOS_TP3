#!/usr/bin/env bash
# Teste de failover: derruba uma réplica e confirma que o sistema continua atendendo via Nginx.
# Uso: bash load-test/failover-test.sh [container]   (padrão: chat-service-1; ex.: auth-service-1)
set -euo pipefail
cd "$(dirname "$0")"

TARGET="${1:-chat-service-1}"
BASE_URL="${BASE_URL:-http://localhost:8080}"
LB="${LB_CONTAINER:-chat-load-balancer}"

# Modo: nativo (scripts/native.sh, réplicas auth-1/auth-2/chat-1/chat-2) ou Docker (containers *-service-N).
ROOT="$(cd .. && pwd)"
NATIVE_NAME="$(echo "$TARGET" | sed 's/-service//')"
MODE="${MODE:-}"
if [ -z "$MODE" ]; then
  if [ -f "$ROOT/.run/pids/$NATIVE_NAME.pid" ]; then MODE=native; else MODE=docker; fi
fi
stop_target()    { if [ "$MODE" = native ]; then bash "$ROOT/scripts/native.sh" kill-replica "$NATIVE_NAME" >/dev/null; else docker stop "$TARGET" >/dev/null; fi; }
start_target()   { if [ "$MODE" = native ]; then bash "$ROOT/scripts/native.sh" start-replica "$NATIVE_NAME" >/dev/null; else docker start "$TARGET" >/dev/null; fi; }
restore()        { start_target 2>/dev/null || true; }
show_lb_log()    { if [ "$MODE" = native ]; then tail -n 15 "$ROOT/.run/nginx/access.log" | grep -E 'upstream=' || tail -n 15 "$ROOT/.run/nginx/access.log"; else docker logs --tail 15 "$LB" 2>&1 | grep -E 'upstream=' || docker logs --tail 15 "$LB"; fi; }
trap restore EXIT   # a réplica volta mesmo se algum passo falhar
echo "(modo: $MODE)"

wait_healthy() {
  if [ "$MODE" = native ]; then return 0; fi   # start-replica já espera o /health/ready
  for _ in $(seq 1 30); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null)" = "healthy" ] && return 0
    sleep 2
  done
  echo "  !! $1 não ficou healthy a tempo"; return 1
}

echo "=== Teste automatizado de failover (alvo: $TARGET) ==="

echo "[1/6] Load balancer e baseline (as DUAS réplicas no ar; integração exige cross-replica)..."
curl -sf "$BASE_URL/health" | grep -q '"ok"'
node integration-test.js

echo "[2/6] Derrubando $TARGET..."
stop_target
sleep 2

echo "[3/6] Continuidade com uma réplica fora (cadastro, login, REST e WebSocket)..."
ALLOW_SAME_INSTANCE=true node integration-test.js

echo "[4/6] Restaurando $TARGET..."
start_target
wait_healthy "$TARGET"
sleep 12   # fail_timeout do Nginx (10s): a réplica volta a receber tráfego

echo "[5/6] Pós-recuperação: cross-replica novamente (as duas réplicas atendendo)..."
node integration-test.js

echo "[6/6] Últimas linhas do access log do Nginx (campo upstream= mostra a réplica):"
show_lb_log

echo "=== Failover validado com sucesso ==="
