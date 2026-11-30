#!/usr/bin/env bash
# Roda a demonstração completa, na ordem do plano de testes do trabalho:
#   1) testes unitários (auth, chat, front-end)   2) sobe o ambiente
#   3) integração (auth -> JWT -> WebSocket em réplicas distintas)   4) integração do front-end
#   5) carga: 100 usuários / 20 grupos, com 2 réplicas e depois com 1 réplica (prova da escalabilidade)
#   6) failover: derruba uma réplica, valida continuidade e restaura
# Uso: bash scripts/demo.sh [--docker] [--skip-unit] [--skip-load] [--skip-failover]
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
DOCKER=0; SKIP_UNIT=0; SKIP_LOAD=0; SKIP_FAIL=0
for a in "$@"; do case "$a" in --docker) DOCKER=1;; --skip-unit) SKIP_UNIT=1;; --skip-load) SKIP_LOAD=1;; --skip-failover) SKIP_FAIL=1;; esac; done
export BASE_URL="${BASE_URL:-http://localhost:8080}"
FAILED=()
step() { printf '\n\033[1;35m━━━ %s ━━━\033[0m\n' "$*"; }
run()  { local label="$1"; shift; if "$@"; then printf '\033[1;32m✔ %s\033[0m\n' "$label"; else printf '\033[1;31m✘ %s\033[0m\n' "$label"; FAILED+=("$label"); fi; }

if [ "$SKIP_UNIT" = 0 ]; then
  step "1/6  Testes unitários"
  run "auth-service (unit + integração HTTP)"   npm --prefix auth-service test --silent
  run "chat-service (unit + integração em memória)" npm --prefix chat-service test --silent
  run "front-end (jsdom)"                       npm --prefix frontend test --silent
fi

step "2/6  Subindo o ambiente"
if [ "$DOCKER" = 1 ]; then docker compose up -d --build && until curl -sf "$BASE_URL/health" >/dev/null; do sleep 2; done
else bash scripts/native.sh start || { echo "Falha ao subir o ambiente"; exit 1; }; fi

step "3/6  Integração: auth -> JWT -> WebSocket (réplicas distintas) -> grupo -> histórico"
run "integração back-end" node load-test/integration-test.js

step "4/6  Integração: front-end real (jsdom) <-> back-end via Nginx"
run "integração front-end" node load-test/frontend-integration-test.js

if [ "$SKIP_LOAD" = 0 ]; then
  step "5/6  Carga: 100 usuários / 20 grupos"
  run "carga com 2 réplicas" env LABEL=2-replicas node load-test/load-test.js
  if [ "$DOCKER" = 1 ]; then
    docker compose stop chat-service-2 auth-service-2 >/dev/null
  else
    bash scripts/native.sh kill-replica chat-2 >/dev/null; bash scripts/native.sh kill-replica auth-2 >/dev/null
  fi
  sleep 3
  run "carga com 1 réplica (comparativo)" env LABEL=1-replica node load-test/load-test.js
  if [ "$DOCKER" = 1 ]; then docker compose start chat-service-2 auth-service-2 >/dev/null
  else bash scripts/native.sh start-replica chat-2 >/dev/null; bash scripts/native.sh start-replica auth-2 >/dev/null; fi
  echo "   Resultados em load-test/results/*.json"
  sleep 12 # fail_timeout do Nginx: réplicas restauradas voltam a receber tráfego
fi

if [ "$SKIP_FAIL" = 0 ]; then
  step "6/6  Failover: derrubar uma réplica do chat-service e do auth-service"
  run "failover chat-service" bash load-test/failover-test.sh chat-service-1
  run "failover auth-service" bash load-test/failover-test.sh auth-service-1
fi

step "Resumo"
if [ ${#FAILED[@]} -eq 0 ]; then printf '\033[1;32mTudo passou.\033[0m  Interface: %s\n' "$BASE_URL"; exit 0
else printf '\033[1;31mFalharam:\033[0m\n'; printf '  - %s\n' "${FAILED[@]}"; exit 1; fi
