# Relatório Técnico — Distribuição, Escalabilidade e Tolerância a Falhas

## 1. Arquitetura
- **Nginx (load balancer):** `round-robin` para o auth-service e `least_conn` para o chat-service (REST + WebSocket com `Upgrade`), com failover passivo (`max_fails=2`, `fail_timeout=10s`, `proxy_next_upstream`). Também serve o front-end.
- **Redis Pub/Sub (`chat:events`):** cada mensagem/evento é publicado pela réplica que o processou e entregue aos WebSockets locais de todas as réplicas.
- **PostgreSQL:** servidor único com bancos `auth` (usuários) e `chat` (conversas, membros, mensagens com `instance_id`).

## 2. Metodologia
1. Ambiente: `docker compose up -d --build` (2× auth, 2× chat, Redis, PostgreSQL, Nginx).
2. Integração: `npm run test:integration` — valida JWT entre serviços, balanceamento (`X-Served-By`) e entrega entre réplicas.
3. Carga: `LABEL=2-replicas npm run test:load` (100 usuários, 20 grupos, 5 msgs/usuário). Baseline: `docker compose stop chat-service-2 auth-service-2` e `LABEL=1-replica npm run test:load`.
4. Failover: `bash load-test/failover-test.sh` (e `... auth-service-1`).

## 3. Resultados (preencher com a sua execução — `load-test/results/*.json`)

| Métrica | 1 réplica (baseline) | 2 réplicas |
| :--- | :---: | :---: |
| Usuários simultâneos | 100 | 100 |
| Grupos ativos | 20 | 20 |
| Taxa de entrega | — | — |
| Latência de ack média / P95 / P99 (ms) | — | — |
| Latência ponta a ponta média / P95 / P99 (ms) | — | — |
| Throughput (msg/s) | — | — |
| Mensagens perdidas no failover | N/A | — |

> Faça várias rodadas e descarte a primeira (JVM/JIT a frio, pool de conexões). Rode o gerador de carga em máquina separada, caso contrário ele compete por CPU com os serviços.

## 4. Evidências
- `docker logs chat-load-balancer`: campo `upstream=` alternando entre as réplicas.
- Saída do `failover-test.sh`.
- `SELECT instance_id, count(*) FROM messages GROUP BY 1;` no banco `chat`.

## 5. Validação preliminar do código (ambiente de desenvolvimento, sem Docker)
A mesma topologia foi levantada nativamente (PostgreSQL 16, Redis, Nginx com esta `nginx.conf`, 2× auth, 2× chat): integração aprovada com Alice e Bob em réplicas distintas; carga de 100 usuários/20 grupos com 500 mensagens, 2.000 entregas (100%) e 0 erros; com uma réplica de cada serviço derrubada, as requisições foram refeitas na réplica viva e, após o retorno, a entrega cross-replica voltou a funcionar. Essa máquina tinha 1 núcleo de CPU para todos os processos, então **as latências dela não devem ser usadas** no comparativo.
